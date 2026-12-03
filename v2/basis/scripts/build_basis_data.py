#!/usr/bin/env python3
"""构建中证500(IC)与中证1000(IM)股指期货历史基差与年化贴水率静态数据。

数据源（纯 Python 标准库，无第三方依赖）：
1. 期货逐合约日行情：中金所每日 CSV (http://www.cffex.com.cn/fzjy/mrhq/...)
2. 现货指数收盘价：中证指数官网 (https://www.csindex.com.cn/csindex-home/perf/index-perf)

支持：
- 从已有 JSON 增量更新（日常 GitHub Actions 只需拉取最新几天，耗时数秒）
- 从本地历史 CSV 种子导入（加速首次 10 年全量初始化）
- --allow-stale-on-failure 容错（单次抓取失败时保留已有文件不中断部署）
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import math
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CST = dt.timezone(dt.timedelta(hours=8))

PRODUCTS = {
    "IC": {
        "symbol": "IC",
        "name": "中证500股指期货",
        "shortName": "中证500",
        "indexCode": "000905",
        "indexName": "中证500",
        "multiplier": 200,
        "defaultStart": dt.date(2016, 1, 1),
    },
    "IM": {
        "symbol": "IM",
        "name": "中证1000股指期货",
        "shortName": "中证1000",
        "indexCode": "000852",
        "indexName": "中证1000",
        "multiplier": 200,
        "defaultStart": dt.date(2022, 7, 22),
    },
}

SLOT_KEYS = ("near", "next", "q1", "q2")
SLOT_LABELS = {
    "near": "当月",
    "next": "下月",
    "q1": "当季",
    "q2": "下季",
}


def now_cst_iso() -> str:
    return dt.datetime.now(CST).replace(microsecond=0).isoformat()


def today_cst() -> dt.date:
    return dt.datetime.now(CST).date()


def contract_expiry(contract: str) -> dt.date:
    """中金所股指期货交割日：到期月份第三个周五。"""
    code = contract.strip().upper()
    yymm = code[2:6]
    year = 2000 + int(yymm[:2])
    month = int(yymm[2:4])
    first = dt.date(year, month, 1)
    # Friday is weekday() == 4
    offset = (4 - first.weekday()) % 7
    return first + dt.timedelta(days=offset + 14)


def get_bytes(url: str, retries: int = 3, timeout: int = 20, referer: str = "https://www.csindex.com.cn/") -> bytes:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            "Referer": referer,
        },
    )
    last_error = None
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as resp:
                return resp.read()
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = exc
            time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"请求失败: {url} -> {last_error}")


def as_float(value: object) -> float:
    text = str(value or "").strip()
    if not text or text.lower() == "null":
        return math.nan
    try:
        return float(text)
    except ValueError:
        return math.nan


def fetch_cffex_day(current: dt.date, prefixes: tuple[str, ...]) -> dict[str, list[dict]]:
    ymd = current.strftime("%Y%m%d")
    url = f"http://www.cffex.com.cn/fzjy/mrhq/{current:%Y%m}/{current:%d}/{ymd}_1.csv"
    try:
        raw = get_bytes(url, retries=2, timeout=15, referer="http://www.cffex.com.cn/")
        decoded = raw.decode("gb18030")
    except (RuntimeError, UnicodeDecodeError):
        return {}

    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in csv.reader(io.StringIO(decoded)):
        if not row or len(row) < 11:
            continue
        contract = row[0].strip().upper()
        matched_prefix = None
        for p in prefixes:
            if contract.startswith(p) and len(contract) == len(p) + 4 and contract[len(p):].isdigit():
                matched_prefix = p
                break
        if not matched_prefix:
            continue
        vol = as_float(row[4])
        oi = as_float(row[6])
        close = as_float(row[8])
        settlement = as_float(row[9])
        if math.isnan(close) or close <= 0:
            if not math.isnan(settlement) and settlement > 0:
                close = settlement
            else:
                continue
        grouped[matched_prefix].append(
            {
                "date": current.isoformat(),
                "contract": contract,
                "close": round(close, 2),
                "settlement": round(settlement, 2) if not math.isnan(settlement) else round(close, 2),
                "volume": int(vol) if not math.isnan(vol) else 0,
                "openInterest": int(oi) if not math.isnan(oi) else 0,
            }
        )
    return grouped


def fetch_cffex_range(start: dt.date, end: dt.date, prefixes: tuple[str, ...], workers: int = 10) -> dict[str, dict[str, list[dict]]]:
    weekdays: list[dt.date] = []
    cur = start
    while cur <= end:
        if cur.weekday() < 5:
            weekdays.append(cur)
        cur += dt.timedelta(days=1)

    result: dict[str, dict[str, list[dict]]] = {p: {} for p in prefixes}
    if not weekdays:
        return result

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(fetch_cffex_day, d, prefixes): d for d in weekdays}
        for future in as_completed(futures):
            day_data = future.result()
            for prefix, bars in day_data.items():
                if bars:
                    result[prefix][bars[0]["date"]] = bars
    return result


def normalize_trade_date(value: object) -> dt.date:
    text = str(value).strip()
    if "-" in text:
        return dt.date.fromisoformat(text[:10])
    return dt.datetime.strptime(text[:8], "%Y%m%d").date()


def fetch_csi_spot(index_code: str, start: dt.date, end: dt.date) -> dict[str, float]:
    """从中证指数官网按自然年拉取现货指数收盘价，备用东方财富K线。"""
    result: dict[str, float] = {}
    for year in range(start.year, end.year + 1):
        q_start = dt.date(year, 1, 1)
        q_end = dt.date(year + 1, 1, 1)
        url = (
            "https://www.csindex.com.cn/csindex-home/perf/index-perf"
            f"?indexCode={index_code}&startDate={q_start:%Y-%m-%d}&endDate={q_end:%Y-%m-%d}"
        )
        try:
            payload = json.loads(get_bytes(url, retries=3, timeout=20).decode("utf-8"))
            if str(payload.get("code")) == "200":
                for row in payload.get("data") or []:
                    d = normalize_trade_date(row["tradeDate"])
                    if start <= d <= end and row.get("close") is not None:
                        result[d.isoformat()] = round(float(row["close"]), 2)
        except Exception as exc:
            print(f"[warn] csindex {index_code} {year} 拉取失败: {exc}", file=sys.stderr)

    # 若中证指数接口缺失最近几天或完全失败，尝试东方财富日K兜底
    if not result or (end - dt.date.fromisoformat(max(result.keys()))).days > 5:
        try:
            em_secid = f"1.{index_code}"
            em_url = (
                "https://push2his.eastmoney.com/api/qt/stock/kline/get"
                f"?secid={em_secid}&klt=101&fqt=0&lmt=3000&end=20500101"
                "&fields1=f1,f2,f3&fields2=f51,f53"
            )
            payload = json.loads(
                get_bytes(em_url, retries=2, timeout=15, referer="https://quote.eastmoney.com/").decode("utf-8")
            )
            for line in ((payload.get("data") or {}).get("klines") or []):
                parts = line.split(",")
                if len(parts) >= 2:
                    d = dt.date.fromisoformat(parts[0])
                    if start <= d <= end:
                        result[d.isoformat()] = round(float(parts[1]), 2)
        except Exception as exc:
            print(f"[warn] eastmoney {index_code} 兜底拉取失败: {exc}", file=sys.stderr)

    return result


def load_seed_futures_csv(path: Path, prefix: str) -> dict[str, list[dict]]:
    grouped: dict[str, list[dict]] = defaultdict(list)
    if not path or not path.exists():
        return grouped
    with path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            contract = row["contract"].strip().upper()
            if not contract.startswith(prefix):
                continue
            d = row["date"].strip()[:10]
            close = as_float(row.get("close"))
            settlement = as_float(row.get("settlement"))
            if math.isnan(close) or close <= 0:
                continue
            grouped[d].append(
                {
                    "date": d,
                    "contract": contract,
                    "close": round(close, 2),
                    "settlement": round(settlement, 2) if not math.isnan(settlement) else round(close, 2),
                    "volume": int(float(row.get("volume") or 0)),
                    "openInterest": int(float(row.get("open_interest") or 0)),
                }
            )
    return grouped


def load_seed_spot_csv(path: Path) -> dict[str, float]:
    result: dict[str, float] = {}
    if not path or not path.exists():
        return result
    with path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            d = row["date"].strip()[:10]
            close = as_float(row.get("close") or row.get("000905_price_close") or row.get("000852_price_close"))
            if not math.isnan(close) and close > 0:
                result[d] = round(close, 2)
    return result


def load_existing_series(json_path: Path) -> dict[str, dict]:
    if not json_path.exists():
        return {}
    try:
        payload = json.loads(json_path.read_text(encoding="utf-8"))
        out: dict[str, dict] = {}
        for item in payload.get("series") or []:
            d = item.get("d")
            if d:
                out[d] = item
        return out
    except Exception:
        return {}


def build_day_record(date_str: str, spot: float, bars: list[dict]) -> tuple[dict, list[dict]] | None:
    if not bars or not spot or spot <= 0:
        return None
    trade_date = dt.date.fromisoformat(date_str)
    # 过滤掉已到期合约（但交割日当天仍可保留）
    valid_bars = []
    for b in bars:
        exp = contract_expiry(b["contract"])
        if exp >= trade_date:
            valid_bars.append((exp, b))
    if not valid_bars:
        return None
    valid_bars.sort(key=lambda item: item[0])

    c_map: dict[str, list] = {}
    detailed_contracts: list[dict] = []
    weighted_num = 0.0
    weighted_den = 0.0

    for idx, (exp, b) in enumerate(valid_bars[:4]):
        slot = SLOT_KEYS[idx]
        days_left = max(1, (exp - trade_date).days)
        close = float(b["close"])
        basis = round(close - spot, 2)
        discount_pct = (spot - close) / spot * 100.0
        ann_discount_pct = discount_pct * (365.0 / days_left)
        oi = int(b.get("openInterest") or 0)

        c_map[slot] = [
            b["contract"],
            round(close, 2),
            days_left,
            round(discount_pct, 3),
            round(ann_discount_pct, 2),
            oi,
        ]
        detailed_contracts.append(
            {
                "slot": slot,
                "slotLabel": SLOT_LABELS[slot],
                "contract": b["contract"],
                "expiry": exp.isoformat(),
                "daysLeft": days_left,
                "close": round(close, 2),
                "settlement": round(float(b.get("settlement") or close), 2),
                "spot": round(spot, 2),
                "basis": basis,
                "discountPct": round(discount_pct, 3),
                "annDiscountPct": round(ann_discount_pct, 2),
                "volume": int(b.get("volume") or 0),
                "openInterest": oi,
            }
        )
        # 持仓量加权均值：排除距离交割 <= 3 天的当月合约，防止分母过小扭曲年化
        if days_left > 3 and oi > 0:
            weighted_num += ann_discount_pct * oi
            weighted_den += oi

    weighted_ann = round(weighted_num / weighted_den, 2) if weighted_den > 0 else None

    spread_q = None
    if "q1" in c_map and "q2" in c_map:
        q1_close, q1_days = c_map["q1"][1], c_map["q1"][2]
        q2_close, q2_days = c_map["q2"][1], c_map["q2"][2]
        diff_days = q2_days - q1_days
        if q1_close > 0 and diff_days > 0:
            spread_q = round(((q1_close - q2_close) / q1_close) * 100.0 * (365.0 / diff_days), 2)

    record = {
        "d": date_str,
        "s": round(spot, 2),
        "c": c_map,
        "w": weighted_ann,
        "sq": spread_q,
    }
    return record, detailed_contracts


def write_outputs(json_path: Path, js_path: Path | None, payload: dict) -> None:
    json_path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    json_path.write_text(text + "\n", encoding="utf-8")
    if js_path:
        js_path.parent.mkdir(parents=True, exist_ok=True)
        var_name = f"__BASIS_DATA_{payload['symbol']}__"
        js_path.write_text(f"window.{var_name}={text};\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="构建 IC/IM 股指期货历史贴水率静态 JSON 数据")
    parser.add_argument("--symbols", default="IC,IM", help="要更新的品种，逗号分隔，默认 IC,IM")
    parser.add_argument("--output-dir", default=str(ROOT / "data" / "generated"))
    parser.add_argument("--end-date", default="", help="截止日期 YYYY-MM-DD，默认今天(CST)")
    parser.add_argument("--lookback-days", type=int, default=7, help="增量模式回看天数，防止补录遗漏")
    parser.add_argument("--full-rebuild", action="store_true", help="忽略已有 JSON 全量重建")
    parser.add_argument("--seed-ic-csv", default="", help="可选：IC 历史中金所 CSV 路径")
    parser.add_argument("--seed-csi500-csv", default="", help="可选：中证500 历史现货 CSV 路径")
    parser.add_argument("--workers", type=int, default=10, help="并发拉取线程数")
    parser.add_argument("--allow-stale-on-failure", action="store_true", help="拉取失败时若已有历史文件则保留并退出 0")
    args = parser.parse_args()

    out_dir = Path(args.output_dir)
    end_date = dt.date.fromisoformat(args.end_date) if args.end_date else today_cst()
    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip().upper() in PRODUCTS]
    if not symbols:
        print("未指定有效品种 (IC, IM)", file=sys.stderr)
        return 1

    existing_by_symbol: dict[str, dict[str, dict]] = {}
    fetch_start_by_symbol: dict[str, dt.date] = {}

    for sym in symbols:
        json_path = out_dir / f"basis-{sym.lower()}.json"
        existing = {} if args.full_rebuild else load_existing_series(json_path)
        existing_by_symbol[sym] = existing
        if existing:
            max_d = dt.date.fromisoformat(max(existing.keys()))
            fetch_start_by_symbol[sym] = max(PRODUCTS[sym]["defaultStart"], max_d - dt.timedelta(days=args.lookback_days))
        else:
            fetch_start_by_symbol[sym] = PRODUCTS[sym]["defaultStart"]

    # 如果提供了 IC 种子 CSV 且尚未有历史 JSON，先注入种子
    seed_ic_bars: dict[str, list[dict]] = {}
    seed_csi500: dict[str, float] = {}
    if "IC" in symbols and not existing_by_symbol["IC"]:
        if args.seed_ic_csv:
            seed_ic_bars = load_seed_futures_csv(Path(args.seed_ic_csv), "IC")
        if args.seed_csi500_csv:
            seed_csi500 = load_seed_spot_csv(Path(args.seed_csi500_csv))
        if seed_ic_bars:
            seed_max = dt.date.fromisoformat(max(seed_ic_bars.keys()))
            fetch_start_by_symbol["IC"] = max(PRODUCTS["IC"]["defaultStart"], seed_max + dt.timedelta(days=1))
            print(f"[seed] 已载入 IC 历史期货种子 {len(seed_ic_bars)} 天 (至 {seed_max})")

    # 按品种分别拉取所需日期区间（避免合并区间导致重复抓旧日期）
    # 找出公共最近区间一次抓取，其余按需抓取
    fetched_futures: dict[str, dict[str, list[dict]]] = {sym: {} for sym in symbols}
    if len(symbols) == 2 and fetch_start_by_symbol[symbols[0]] == fetch_start_by_symbol[symbols[1]]:
        f_start = fetch_start_by_symbol[symbols[0]]
        if f_start <= end_date:
            print(f"[fetch] 并行拉取 CFFEX {symbols} ({f_start} ~ {end_date})...")
            fetched_futures = fetch_cffex_range(f_start, end_date, tuple(symbols), workers=args.workers)
    else:
        for sym in symbols:
            f_start = fetch_start_by_symbol[sym]
            if f_start <= end_date:
                print(f"[fetch] 拉取 CFFEX {sym} ({f_start} ~ {end_date})...")
                res = fetch_cffex_range(f_start, end_date, (sym,), workers=args.workers)
                fetched_futures[sym] = res[sym]

    # 合并种子
    if seed_ic_bars:
        for d, bars in seed_ic_bars.items():
            fetched_futures["IC"].setdefault(d, bars)

    had_error = False
    for sym in symbols:
        cfg = PRODUCTS[sym]
        json_path = out_dir / f"basis-{sym.lower()}.json"
        js_path = out_dir / f"basis-{sym.lower()}.js"
        bars_by_date = fetched_futures[sym]

        if not bars_by_date and existing_by_symbol[sym]:
            print(f"[info] {sym} 无新增交易日，保留现有数据 ({len(existing_by_symbol[sym])} 天)")
            continue

        need_dates = sorted(bars_by_date.keys())
        spot_map: dict[str, float] = {}
        if sym == "IC" and seed_csi500:
            spot_map.update(seed_csi500)

        missing_spot_dates = [d for d in need_dates if d not in spot_map]
        if missing_spot_dates:
            s_start = dt.date.fromisoformat(missing_spot_dates[0])
            s_end = dt.date.fromisoformat(missing_spot_dates[-1])
            print(f"[fetch] 拉取现货指数 {cfg['indexCode']} ({s_start} ~ {s_end})...")
            fetched_spot = fetch_csi_spot(cfg["indexCode"], s_start, s_end)
            spot_map.update(fetched_spot)

        merged_series = dict(existing_by_symbol[sym])
        latest_detailed: list[dict] = []
        latest_detailed_date = ""

        for d in need_dates:
            spot = spot_map.get(d)
            if not spot:
                continue
            built = build_day_record(d, spot, bars_by_date[d])
            if built:
                rec, detailed = built
                merged_series[d] = rec
                if d >= latest_detailed_date:
                    latest_detailed_date = d
                    latest_detailed = detailed

        if not merged_series:
            msg = f"[error] {sym} 未能生成任何有效数据"
            print(msg, file=sys.stderr)
            had_error = True
            if args.allow_stale_on_failure and json_path.exists():
                continue
            return 1

        sorted_dates = sorted(merged_series.keys())
        series_list = [merged_series[d] for d in sorted_dates]
        last_rec = series_list[-1]

        # 若最新一天不是本次新构建的，从 last_rec 还原 latestContracts
        if latest_detailed_date != last_rec["d"] or not latest_detailed:
            last_trade = dt.date.fromisoformat(last_rec["d"])
            latest_detailed = []
            for slot in SLOT_KEYS:
                row = (last_rec.get("c") or {}).get(slot)
                if not row:
                    continue
                contract, close, days_left, disc, ann_disc, oi = row
                exp = contract_expiry(contract)
                latest_detailed.append(
                    {
                        "slot": slot,
                        "slotLabel": SLOT_LABELS[slot],
                        "contract": contract,
                        "expiry": exp.isoformat(),
                        "daysLeft": days_left,
                        "close": close,
                        "settlement": close,
                        "spot": last_rec["s"],
                        "basis": round(close - last_rec["s"], 2),
                        "discountPct": disc,
                        "annDiscountPct": ann_disc,
                        "volume": 0,
                        "openInterest": oi,
                    }
                )

        payload = {
            "symbol": cfg["symbol"],
            "name": cfg["name"],
            "shortName": cfg["shortName"],
            "indexCode": cfg["indexCode"],
            "indexName": cfg["indexName"],
            "multiplier": cfg["multiplier"],
            "updatedAt": now_cst_iso(),
            "startDate": sorted_dates[0],
            "latestDate": sorted_dates[-1],
            "days": len(series_list),
            "latestSpot": last_rec["s"],
            "latestWeightedAnn": last_rec.get("w"),
            "latestContracts": latest_detailed,
            "series": series_list,
        }

        write_outputs(json_path, js_path, payload)
        print(
            f"[ok] {sym} 已写入 {json_path} ({len(series_list)} 天, {sorted_dates[0]} ~ {sorted_dates[-1]}, "
            f"{json_path.stat().st_size / 1024:.1f} KB)"
        )

    return 1 if had_error and not args.allow_stale_on_failure else 0


if __name__ == "__main__":
    raise SystemExit(main())
