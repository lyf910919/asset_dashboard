const JSONP_TIMEOUT_MS = 8000;
const SINA_ESTIMATE_URL = "https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/FdFundService.getEstimateNetworthPic";
const FX_TIMEOUT_MS = 5000;
const OVERSEAS_LIST_CACHE_TTL_MS = 5 * 60 * 1000;
const SUPPORTED_CURRENCY_CODES = ["USD", "CNY", "HKD", "EUR", "GBP", "JPY", "AUD", "CAD", "SGD"];

const pingzhongCache = new Map();
let overseasFundListCache = null;
let overseasFundListExpiresAt = 0;
let pingzhongChain = Promise.resolve();

function nowIso() {
  return new Date().toISOString();
}

function formatDateYmd(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatTimestampShanghaiYmd(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num)) return null;
  const shifted = new Date(num + 8 * 60 * 60 * 1000);
  if (Number.isNaN(shifted.getTime())) return null;
  return shifted.toISOString().slice(0, 10);
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error("已取消回补");
    err.name = "AbortError";
    throw err;
  }
}

function getOverseasFundDateRange() {
  const end = new Date();
  const start = new Date(end);
  start.setFullYear(start.getFullYear() - 1);
  return {
    startDate: formatDateYmd(start),
    endDate: formatDateYmd(end),
  };
}

function parseFloatSafe(value) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isFundCode(code) {
  return /^[0-9]{6}$/.test(String(code || "").trim());
}

export function isPlaceholderFundName(name, code = "") {
  const text = String(name || "").trim();
  const normalizedCode = String(code || "").trim();
  if (!text) return true;
  if (normalizedCode && text === normalizedCode) return true;
  return isFundCode(text);
}

function toDateRank(value) {
  const text = String(value || "").trim();
  if (!text) return 0;
  const match = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!match) return 0;
  const [, year, month, day] = match;
  return Number(`${year}${month.padStart(2, "0")}${day.padStart(2, "0")}`);
}

function normalizeCurrencyCode(value) {
  const code = String(value || "").trim().toUpperCase();
  return SUPPORTED_CURRENCY_CODES.includes(code) ? code : null;
}

function inferCurrencyCodeFromText(value) {
  const text = String(value || "").trim();
  if (!text) return null;

  if (/人民币|RMB|CNY/i.test(text)) return "CNY";
  if (/美元现汇|美元现钞|美元|USD/i.test(text)) return "USD";
  if (/港币|港元|HKD/i.test(text)) return "HKD";
  if (/欧元|EUR/i.test(text)) return "EUR";
  if (/英镑|GBP/i.test(text)) return "GBP";
  if (/日元|JPY/i.test(text)) return "JPY";
  if (/澳元|AUD/i.test(text)) return "AUD";
  if (/加元|CAD/i.test(text)) return "CAD";
  if (/新加坡元|SGD/i.test(text)) return "SGD";
  return null;
}

function cleanupGlobal(key) {
  try {
    delete window[key];
  } catch {
    window[key] = undefined;
  }
}

function loadScript(src, { timeoutMs = JSONP_TIMEOUT_MS, charset = null } = {}) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const timeoutId = setTimeout(() => {
      script.remove();
      reject(new Error("脚本加载超时"));
    }, timeoutMs);

    script.async = true;
    if (charset) {
      script.charset = charset;
    }
    script.src = src;
    script.onload = () => {
      clearTimeout(timeoutId);
      resolve();
      script.remove();
    };
    script.onerror = () => {
      clearTimeout(timeoutId);
      reject(new Error("脚本加载失败"));
      script.remove();
    };

    document.head.appendChild(script);
  });
}

function loadJsonp(url, callbackParam = "callback", { timeoutMs = JSONP_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const callbackName = `_qdii_jsonp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement("script");
    const timeoutId = setTimeout(() => {
      cleanupGlobal(callbackName);
      script.remove();
      reject(new Error("JSONP 请求超时"));
    }, timeoutMs);

    window[callbackName] = (payload) => {
      clearTimeout(timeoutId);
      cleanupGlobal(callbackName);
      script.remove();
      resolve(payload);
    };

    script.async = true;
    script.src = url.includes("?") ? `${url}&${callbackParam}=${callbackName}` : `${url}?${callbackParam}=${callbackName}`;
    script.onerror = () => {
      clearTimeout(timeoutId);
      cleanupGlobal(callbackName);
      script.remove();
      reject(new Error("JSONP 脚本加载失败"));
    };

    document.head.appendChild(script);
  });
}

function enqueuePingzhong(task) {
  const next = pingzhongChain.catch(() => {}).then(task);
  pingzhongChain = next.catch(() => {});
  return next;
}

export function normalizeSinaEstimateResponse(code, payload) {
  const expectedCode = String(code || "").trim();
  const data = payload?.result?.data;
  const points = Array.isArray(data?.networth) ? data.networth : [];
  const latest = points[points.length - 1];
  if (!isFundCode(expectedCode) || String(latest?.symbol || "").trim() !== expectedCode) return null;

  const estimate = parseFloatSafe(latest?.pre_nav);
  const growthRate = parseFloatSafe(latest?.growthrate);
  if (!Number.isFinite(estimate)) return null;

  const navDateText = String(data?.worth_date || "").trim();
  const navDate = /^(\d{4})(\d{2})(\d{2})$/.test(navDateText)
    ? `${navDateText.slice(0, 4)}-${navDateText.slice(4, 6)}-${navDateText.slice(6, 8)}`
    : navDateText || null;
  const estimateDate = String(latest?.pre_date || "").trim();
  const estimateTime = String(latest?.min_time || "").trim();

  return {
    name: expectedCode,
    gsz: estimate,
    gszzl: Number.isFinite(growthRate) ? growthRate * 100 : null,
    dwjz: data?.worth ?? null,
    jzrq: navDate,
    gztime: [estimateDate, estimateTime].filter(Boolean).join(" ") || null,
    sourceLabel: "新浪盘中估值",
  };
}

export function isLikelyExchangeFundCode(code) {
  return /^(5\d{5}|15\d{4}|18\d{4})$/.test(String(code || "").trim());
}

function isSupportedQuoteSource(value) {
  return ["ESTIMATE", "EXCHANGE", "NAV", "OVERSEAS"].includes(String(value || "").trim().toUpperCase());
}

export function getQuoteSourceOrder(preferredSource, code) {
  const source = String(preferredSource || "").trim().toUpperCase();
  const exchangeFund = isLikelyExchangeFundCode(code);

  switch (source) {
    case "NAV":
      return exchangeFund ? ["EXCHANGE", "NAV", "ESTIMATE", "OVERSEAS"] : ["NAV", "OVERSEAS", "ESTIMATE", "EXCHANGE"];
    case "OVERSEAS":
      return ["OVERSEAS", "NAV", "ESTIMATE", "EXCHANGE"];
    case "EXCHANGE":
      return ["EXCHANGE", "ESTIMATE", "NAV", "OVERSEAS"];
    case "ESTIMATE":
      return exchangeFund ? ["EXCHANGE", "ESTIMATE", "NAV", "OVERSEAS"] : ["ESTIMATE", "NAV", "OVERSEAS", "EXCHANGE"];
    default:
      return exchangeFund ? ["EXCHANGE", "ESTIMATE", "NAV", "OVERSEAS"] : ["ESTIMATE", "NAV", "OVERSEAS", "EXCHANGE"];
  }
}

export function chooseLatestNavSnapshot(primary, fallback) {
  const primaryNav = parseFloatSafe(primary?.nav);
  const fallbackNav = parseFloatSafe(fallback?.nav);
  const hasPrimary = Number.isFinite(primaryNav);
  const hasFallback = Number.isFinite(fallbackNav);
  if (!hasPrimary) return hasFallback ? fallback : primary;
  if (!hasFallback) return primary;
  return toDateRank(fallback?.navDate) > toDateRank(primary?.navDate) ? fallback : primary;
}

async function fetchEstimateJsonp(code) {
  const params = new URLSearchParams({ symbol: code });
  const payload = await loadJsonp(`${SINA_ESTIMATE_URL}?${params.toString()}`, "callback");
  return normalizeSinaEstimateResponse(code, payload);
}

async function fetchNavJsonp(code) {
  try {
    const payload = await fetchMobileNavJson(code);
    const item = Array.isArray(payload?.Datas) ? payload.Datas[0] : null;
    if (item) {
      return {
        nav: parseFloatSafe(item.DWJZ),
        navDate: item.FSRQ || null,
        navAcc: parseFloatSafe(item.LJJZ),
        navChangePct: parseFloatSafe(item.JZZZL),
      };
    }
  } catch {
  }

  const payload = await loadJsonp(
    `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${code}&pageIndex=1&pageSize=1&startDate=&endDate=`,
    "callback",
  );
  const item = payload?.Data?.LSJZList?.[0] || null;
  if (!item) return null;

  return {
    nav: parseFloatSafe(item.DWJZ),
    navDate: item.FSRQ || null,
    navAcc: parseFloatSafe(item.LJJZ),
    navChangePct: parseFloatSafe(item.JZZZL),
  };
}

async function fetchMobileNavJson(code, { pageIndex = 1, pageSize = 1, signal = null } = {}) {
  const params = new URLSearchParams({
    FCODE: code,
    pageIndex: String(pageIndex),
    pageSize: String(pageSize),
    deviceid: "qdii-dashboard",
    plat: "Iphone",
    product: "EFund",
    version: "6.5.8",
  });
  const response = await fetch(`https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList?${params.toString()}`, {
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error("移动端净值接口异常");
  const payload = await response.json();
  if (String(payload?.ErrCode ?? payload?.ErrorCode ?? "") !== "0" || !Array.isArray(payload?.Datas)) {
    throw new Error(String(payload?.ErrMsg || payload?.ErrorMessage || "移动端净值为空"));
  }
  return payload;
}

async function fetchOverseasFundListJsonp() {
  const now = Date.now();
  if (Array.isArray(overseasFundListCache) && now < overseasFundListExpiresAt) {
    return overseasFundListCache;
  }

  const { startDate, endDate } = getOverseasFundDateRange();
  const payload = await loadJsonp(
    `https://overseas.1234567.com.cn/overseasapi/OpenApiHander.ashx?api=HKFDApi&m=MethodFundList&action=1&pageindex=0&pagesize=5000&dy=1&date1=${encodeURIComponent(startDate)}&date2=${encodeURIComponent(endDate)}&sortfield=Y&sorttype=-1&isbuy=0`,
    "callback",
  );
  const items = Array.isArray(payload?.Data) ? payload.Data : [];
  if (String(payload?.Code || "") !== "1" && items.length === 0) {
    throw new Error(String(payload?.Message || "海外基金列表获取失败"));
  }

  overseasFundListCache = items;
  overseasFundListExpiresAt = now + OVERSEAS_LIST_CACHE_TTL_MS;
  return items;
}

async function fetchOverseasFundItem(code) {
  const items = await fetchOverseasFundListJsonp();
  return items.find((item) => String(item?.FCODE || "").trim() === code) || null;
}

function parseTencentExchangeQuote(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return null;

  const fields = text.split("~");
  if (fields.length < 33) return null;

  const name = String(fields[1] || "").trim() || null;
  const price = parseFloatSafe(fields[3]);
  const prevClose = parseFloatSafe(fields[4]);
  const quoteTimeRaw = String(fields[30] || "").trim();
  const changeAmount = parseFloatSafe(fields[31]);
  const changePct = parseFloatSafe(fields[32]);
  if (!Number.isFinite(price) || price <= 0) return null;

  const quoteTime =
    quoteTimeRaw && quoteTimeRaw.length >= 14
      ? `${quoteTimeRaw.slice(0, 4)}-${quoteTimeRaw.slice(4, 6)}-${quoteTimeRaw.slice(6, 8)} ${quoteTimeRaw.slice(8, 10)}:${quoteTimeRaw.slice(10, 12)}:${quoteTimeRaw.slice(12, 14)}`
      : null;

  return {
    name,
    price,
    prevClose: Number.isFinite(prevClose) ? prevClose : null,
    changeAmount: Number.isFinite(changeAmount) ? changeAmount : null,
    changePct: Number.isFinite(changePct) ? changePct : null,
    quoteTime,
  };
}

async function fetchExchangeQuote(code) {
  const markets = code.startsWith("5") ? ["sh", "sz"] : ["sz", "sh"];
  const errors = [];

  for (const market of markets) {
    try {
      const variableName = `v_${market}${code}`;
      cleanupGlobal(variableName);
      await loadScript(`https://qt.gtimg.cn/q=${market}${code}`, {
        charset: "gb18030",
        timeoutMs: JSONP_TIMEOUT_MS,
      });
      const parsed = parseTencentExchangeQuote(window[variableName]);
      cleanupGlobal(variableName);
      if (parsed) return parsed;
    } catch (error) {
      errors.push(`${market}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`场内行情接口异常: ${errors.join("；")}`);
  }
  return null;
}

function parsePingzhongTrend(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const latest = [...list]
    .reverse()
    .find((item) => Number.isFinite(parseFloatSafe(item?.y)) && Number.isFinite(Number(item?.x)));
  if (!latest) return null;

  return {
    nav: parseFloatSafe(latest.y),
    navDate: formatTimestampShanghaiYmd(latest.x),
    navChangePct: parseFloatSafe(latest.equityReturn),
  };
}

export function parsePingzhongHistoricalSeries(code, netWorthTrend = [], acWorthTrend = [], fundName = "") {
  const normalizedCode = String(code || "").trim();
  const acByDate = new Map();
  if (Array.isArray(acWorthTrend)) {
    acWorthTrend.forEach((item) => {
      if (!Array.isArray(item) || item.length < 2) return;
      const date = formatTimestampShanghaiYmd(item[0]);
      const navAcc = parseFloatSafe(item[1]);
      if (date && Number.isFinite(navAcc)) {
        acByDate.set(date, navAcc);
      }
    });
  }

  const currency = inferCurrencyCodeFromText(fundName) || "CNY";
  const byDate = new Map();
  if (Array.isArray(netWorthTrend)) {
    netWorthTrend.forEach((item) => {
      const date = formatTimestampShanghaiYmd(item?.x);
      const nav = parseFloatSafe(item?.y);
      if (!date || !Number.isFinite(nav) || nav <= 0) return;
      byDate.set(date, {
        code: normalizedCode,
        date,
        nav,
        navAcc: acByDate.get(date) ?? null,
        currency,
        source: "HISTORICAL_NAV",
      });
    });
  }

  return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
}

function parseAccumulatedWorth(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const latest = [...list].reverse().find((item) => Array.isArray(item) && Number.isFinite(parseFloatSafe(item[1])));
  return latest ? parseFloatSafe(latest[1]) : null;
}

function readPingzhongSnapshotFromWindow(code) {
  const name = typeof window.fS_name === "string" ? window.fS_name.trim() : "";
  const resolvedCode = typeof window.fS_code === "string" ? window.fS_code.trim() : "";
  const netWorth = parsePingzhongTrend(window.Data_netWorthTrend);
  const navAcc = parseAccumulatedWorth(window.Data_ACWorthTrend);

  if (resolvedCode && resolvedCode !== code) {
    throw new Error("基金脚本返回代码不匹配");
  }

  if (!name && !netWorth) {
    return null;
  }

  return {
    name: name || null,
    nav: netWorth?.nav ?? null,
    navDate: netWorth?.navDate ?? null,
    navAcc,
    navChangePct: netWorth?.navChangePct ?? null,
  };
}

async function fetchPingzhongSnapshot(code) {
  if (pingzhongCache.has(code)) {
    return pingzhongCache.get(code);
  }

  const snapshot = await enqueuePingzhong(async () => {
    await loadScript(`https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`);
    const parsed = readPingzhongSnapshotFromWindow(code);
    cleanupGlobal("fS_name");
    cleanupGlobal("fS_code");
    cleanupGlobal("Data_netWorthTrend");
    cleanupGlobal("Data_ACWorthTrend");
    return parsed;
  });

  pingzhongCache.set(code, snapshot);
  return snapshot;
}

function buildSnapshotFromEstimate(code, payload) {
  const price = parseFloatSafe(payload?.gsz);
  if (!Number.isFinite(price)) return null;

  const name = String(payload?.name || "").trim();
  const resolvedName = name || code;
  const currency = inferCurrencyCodeFromText(resolvedName) || "CNY";

  return {
    code,
    name: resolvedName,
    currency,
    currencyLabel: null,
    source: "ESTIMATE",
    sourceLabel: String(payload?.sourceLabel || "盘中估值").trim() || "盘中估值",
    price,
    estimateNav: price,
    estimateDate: String(payload?.gztime || "").trim() || null,
    estimateChangePct: parseFloatSafe(payload?.gszzl),
    nav: parseFloatSafe(payload?.dwjz),
    navDate: String(payload?.jzrq || "").trim() || null,
    navAcc: null,
    navChangePct: null,
    fetchedAt: nowIso(),
  };
}

function isMirrorEstimatePayload(payload, navSnapshot = null) {
  const estimate = parseFloatSafe(payload?.gsz);
  const estimateChangePct = parseFloatSafe(payload?.gszzl);
  const payloadNav = parseFloatSafe(payload?.dwjz);
  const resolvedNav = parseFloatSafe(navSnapshot?.nav) ?? payloadNav;

  if (!Number.isFinite(estimate) || !Number.isFinite(resolvedNav)) return false;
  if (Math.abs(estimate - resolvedNav) > 1e-8) return false;
  return !Number.isFinite(estimateChangePct) || Math.abs(estimateChangePct) < 1e-8;
}

function buildSnapshotFromNav(code, nav, name) {
  const price = parseFloatSafe(nav?.nav);
  if (!Number.isFinite(price)) return null;
  const resolvedName = String(name || code).trim() || code;
  const currency = inferCurrencyCodeFromText(resolvedName) || "CNY";

  return {
    code,
    name: resolvedName,
    currency,
    currencyLabel: null,
    source: "NAV",
    sourceLabel: "最新净值",
    price,
    estimateNav: null,
    estimateDate: null,
    estimateChangePct: null,
    nav: price,
    navDate: String(nav?.navDate || "").trim() || null,
    navAcc: parseFloatSafe(nav?.navAcc),
    navChangePct: parseFloatSafe(nav?.navChangePct),
    fetchedAt: nowIso(),
  };
}

function buildSnapshotFromExchange(code, exchange, { estimatePayload = null, nav = null, name = null } = {}) {
  const price = parseFloatSafe(exchange?.price);
  if (!Number.isFinite(price)) return null;

  const resolvedName = String(exchange?.name || name || code).trim() || code;
  const currency = inferCurrencyCodeFromText(resolvedName) || "CNY";

  return {
    code,
    name: resolvedName,
    currency,
    currencyLabel: null,
    source: "EXCHANGE",
    sourceLabel: "场内最新价",
    price,
    estimateNav: parseFloatSafe(estimatePayload?.gsz),
    estimateDate: String(estimatePayload?.gztime || exchange?.quoteTime || "").trim() || null,
    estimateChangePct: parseFloatSafe(estimatePayload?.gszzl) ?? parseFloatSafe(exchange?.changePct),
    nav: parseFloatSafe(nav?.nav) ?? parseFloatSafe(estimatePayload?.dwjz),
    navDate: String(nav?.navDate || estimatePayload?.jzrq || exchange?.quoteTime || "").trim() || null,
    navAcc: parseFloatSafe(nav?.navAcc),
    navChangePct: parseFloatSafe(nav?.navChangePct),
    fetchedAt: nowIso(),
  };
}

function buildSnapshotFromOverseas(code, item, fallbackName = null) {
  const price = parseFloatSafe(item?.NAV);
  if (!Number.isFinite(price)) return null;

  const resolvedName = String(item?.SHORTNAME || item?.FULLNAME || fallbackName || code).trim() || code;
  const currencyLabel = String(item?.CURRENCY || "").trim() || null;
  const currency = inferCurrencyCodeFromText(currencyLabel) || inferCurrencyCodeFromText(resolvedName) || "CNY";

  return {
    code,
    name: resolvedName,
    currency,
    currencyLabel,
    source: "OVERSEAS",
    sourceLabel: "海外基金净值",
    price,
    estimateNav: null,
    estimateDate: null,
    estimateChangePct: null,
    nav: price,
    navDate: String(item?.JZRQ || "").trim() || null,
    navAcc: null,
    navChangePct: parseFloatSafe(item?.NAVCHGRT),
    fetchedAt: nowIso(),
  };
}

async function fetchSingleFundSnapshot(code, { preferredSource = "ESTIMATE", knownName = null } = {}) {
  if (!isFundCode(code)) {
    throw new Error("基金代码必须是 6 位数字");
  }

  const sourceOrder = getQuoteSourceOrder(isSupportedQuoteSource(preferredSource) ? preferredSource : null, code);
  const rawKnownName = String(knownName || "").trim();
  const cachedName = !isPlaceholderFundName(rawKnownName, code) ? rawKnownName : null;
  const errors = [];
  let estimatePayload = null;
  let exchange = null;
  let nav = null;
  let pingzhong = null;
  let overseas = undefined;

  async function loadEstimate() {
    if (estimatePayload) {
      return buildSnapshotFromEstimate(code, estimatePayload);
    }
    try {
      estimatePayload = await fetchEstimateJsonp(code);
      if (isMirrorEstimatePayload(estimatePayload, nav)) {
        await loadNav();
        if (Number.isFinite(parseFloatSafe(nav?.nav))) {
          const estName = !isPlaceholderFundName(estimatePayload?.name, code) ? String(estimatePayload.name).trim() : null;
          const pzName = !isPlaceholderFundName(pingzhong?.name, code) ? String(pingzhong.name).trim() : null;
          const navSnapshot = buildSnapshotFromNav(
            code,
            nav,
            cachedName || pzName || estName || code,
          );
          if (navSnapshot) {
            return navSnapshot;
          }
        }
      }
      const estimateSnapshot = buildSnapshotFromEstimate(code, estimatePayload);
      if (estimateSnapshot) {
        if (cachedName) {
          estimateSnapshot.name = cachedName;
        } else if (isPlaceholderFundName(estimateSnapshot.name, code)) {
          if (!pingzhong) {
            try {
              pingzhong = await fetchPingzhongSnapshot(code);
            } catch (error) {
              errors.push(error instanceof Error ? error.message : String(error));
            }
          }
          if (!isPlaceholderFundName(pingzhong?.name, code)) {
            estimateSnapshot.name = String(pingzhong.name).trim();
          }
        }
        return estimateSnapshot;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    return null;
  }

  async function loadExchange() {
    if (!isLikelyExchangeFundCode(code)) return null;
    try {
      exchange = await fetchExchangeQuote(code);
      if (exchange) {
        return buildSnapshotFromExchange(code, exchange, {
          estimatePayload,
          nav,
          name: cachedName || exchange?.name || null,
        });
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    return null;
  }

  async function loadNav() {
    if (!nav) {
      try {
        nav = await fetchNavJsonp(code);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    const needsName = !cachedName;
    const needsPingzhongFallback = !Number.isFinite(parseFloatSafe(nav?.nav));
    const shouldCheckLatestNav = sourceOrder[0] === "NAV";
    if ((needsName || needsPingzhongFallback || shouldCheckLatestNav) && !pingzhong) {
      try {
        pingzhong = await fetchPingzhongSnapshot(code);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    const resolvedNav = chooseLatestNavSnapshot(nav, pingzhong);
    const resolvedName = cachedName || pingzhong?.name || code;
    return buildSnapshotFromNav(code, resolvedNav, resolvedName);
  }

  async function loadOverseas() {
    if (overseas === undefined) {
      try {
        overseas = await fetchOverseasFundItem(code);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        overseas = null;
      }
    }

    return buildSnapshotFromOverseas(code, overseas, cachedName);
  }

  for (const candidate of sourceOrder) {
    if (candidate === "EXCHANGE") {
      const exchangeSnapshot = await loadExchange();
      if (exchangeSnapshot) return exchangeSnapshot;
      continue;
    }

    if (candidate === "ESTIMATE") {
      const estimateSnapshot = await loadEstimate();
      if (estimateSnapshot) return estimateSnapshot;
      continue;
    }

    if (candidate === "NAV") {
      const navSnapshot = await loadNav();
      if (navSnapshot) return navSnapshot;
      continue;
    }

    if (candidate === "OVERSEAS") {
      const overseasSnapshot = await loadOverseas();
      if (overseasSnapshot) return overseasSnapshot;
    }
  }

  throw new Error(errors.filter(Boolean).join("；") || "未获取到有效基金数据");
}

export async function fetchFundSnapshots(codes, { preferredSources = {}, knownNames = {} } = {}) {
  const uniqueCodes = [...new Set((Array.isArray(codes) ? codes : []).map((item) => String(item || "").trim()))].filter(Boolean);

  const results = await Promise.allSettled(
    uniqueCodes.map((code) =>
      fetchSingleFundSnapshot(code, {
        preferredSource: preferredSources?.[code],
        knownName: knownNames?.[code],
      }),
    ),
  );

  return results.map((result, index) => {
    if (result.status === "fulfilled") {
      return {
        code: uniqueCodes[index],
        ok: true,
        data: result.value,
      };
    }

    return {
      code: uniqueCodes[index],
      ok: false,
      error: result.reason instanceof Error ? result.reason.message : String(result.reason),
    };
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FX_TIMEOUT_MS) {
  const controller = new AbortController();
  const callerSignal = options?.signal || null;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      cache: "no-store",
      ...options,
      signal: controller.signal,
    });
  } catch (error) {
    if (callerSignal?.aborted) {
      const abortErr = new Error("已取消回补");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (callerSignal) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}

function normalizeFrankfurterPayload(payload) {
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new Error("汇率接口返回为空");
  }

  const rates = { USD: 1 };
  let latestDate = null;

  payload.forEach((item) => {
    const quote = normalizeCurrencyCode(item?.quote);
    const rate = parseFloatSafe(item?.rate);
    if (!quote || !Number.isFinite(rate) || rate <= 0) return;
    rates[quote] = rate;
    if (item?.date && (!latestDate || String(item.date) > latestDate)) {
      latestDate = String(item.date);
    }
  });

  if (!Number.isFinite(rates.CNY) || rates.CNY <= 0) {
    throw new Error("缺少 USD/CNY 汇率");
  }

  return {
    base: "USD",
    provider: "ECB",
    date: latestDate,
    fetchedAt: nowIso(),
    stale: false,
    rates,
  };
}

function normalizeErApiPayload(payload) {
  const rates = { USD: 1 };
  Object.entries(payload?.rates || {}).forEach(([currency, rate]) => {
    const normalizedCurrency = normalizeCurrencyCode(currency);
    const normalizedRate = parseFloatSafe(rate);
    if (!normalizedCurrency || !Number.isFinite(normalizedRate) || normalizedRate <= 0) return;
    rates[normalizedCurrency] = normalizedRate;
  });

  if (!Number.isFinite(rates.CNY) || rates.CNY <= 0) {
    throw new Error("缺少 USD/CNY 汇率");
  }

  return {
    base: "USD",
    provider: "open.er-api.com",
    date: String(payload?.time_last_update_utc || "").trim() || null,
    fetchedAt: nowIso(),
    stale: false,
    rates,
  };
}

function normalizeJsdelivrPayload(payload) {
  const usdRates = payload?.usd || payload?.rates || {};
  const rates = { USD: 1 };

  Object.entries(usdRates || {}).forEach(([currency, rate]) => {
    const normalizedCurrency = normalizeCurrencyCode(currency);
    const normalizedRate = parseFloatSafe(rate);
    if (!normalizedCurrency || !Number.isFinite(normalizedRate) || normalizedRate <= 0) return;
    rates[normalizedCurrency] = normalizedRate;
  });

  if (!Number.isFinite(rates.CNY) || rates.CNY <= 0) {
    throw new Error("缺少 USD/CNY 汇率");
  }

  return {
    base: "USD",
    provider: "jsdelivr",
    date: null,
    fetchedAt: nowIso(),
    stale: false,
    rates,
  };
}

async function fetchPingzhongFullData(code, { signal = null } = {}) {
  throwIfAborted(signal);
  return enqueuePingzhong(async () => {
    throwIfAborted(signal);
    await loadScript(`https://fund.eastmoney.com/pingzhongdata/${code}.js?v=${Date.now()}`);
    throwIfAborted(signal);
    const name = typeof window.fS_name === "string" ? window.fS_name.trim() : "";
    const resolvedCode = typeof window.fS_code === "string" ? window.fS_code.trim() : "";
    const rawTrend = Array.isArray(window.Data_netWorthTrend) ? window.Data_netWorthTrend : [];
    const rawAcTrend = Array.isArray(window.Data_ACWorthTrend) ? window.Data_ACWorthTrend : [];
    cleanupGlobal("fS_name");
    cleanupGlobal("fS_code");
    cleanupGlobal("Data_netWorthTrend");
    cleanupGlobal("Data_ACWorthTrend");

    if (resolvedCode && resolvedCode !== code) {
      throw new Error("基金脚本返回代码不匹配");
    }

    const rows = parsePingzhongHistoricalSeries(code, rawTrend, rawAcTrend, name);
    return {
      code,
      name: name || null,
      currency: inferCurrencyCodeFromText(name) || "CNY",
      rows,
    };
  });
}

async function fetchLsjzHistoryFallback(code, { startDate, endDate, signal = null } = {}) {
  const byDate = new Map();
  let pageIndex = 1;
  const pageSize = 20;
  const maxPages = 25;

  while (pageIndex <= maxPages) {
    throwIfAborted(signal);
    const payload = await loadJsonp(
      `https://api.fund.eastmoney.com/f10/lsjz?fundCode=${encodeURIComponent(code)}&pageIndex=${pageIndex}&pageSize=${pageSize}&startDate=${encodeURIComponent(startDate || "")}&endDate=${encodeURIComponent(endDate || "")}`,
      "callback",
    );
    const list = Array.isArray(payload?.Data?.LSJZList) ? payload.Data.LSJZList : [];
    if (list.length === 0) break;

    list.forEach((item) => {
      const date = String(item?.FSRQ || "").trim();
      const nav = parseFloatSafe(item?.DWJZ);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(nav) || nav <= 0) return;
      if (startDate && date < startDate) return;
      if (endDate && date > endDate) return;
      byDate.set(date, {
        code,
        date,
        nav,
        navAcc: parseFloatSafe(item?.LJJZ),
        currency: "CNY",
        source: "HISTORICAL_NAV",
      });
    });

    const totalCount = Number(payload?.TotalCount || 0);
    if (list.length < pageSize || (totalCount > 0 && pageIndex * pageSize >= totalCount)) {
      break;
    }
    pageIndex += 1;
  }

  return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
}

function diffCalendarDays(startDate, endDate) {
  const s = new Date(`${startDate}T00:00:00`).getTime();
  const e = new Date(`${endDate}T00:00:00`).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 999;
  return Math.max(0, Math.round((e - s) / (24 * 60 * 60 * 1000)));
}

function buildYearlyDateChunks(startDate, endDate) {
  const effectiveEnd = /^\d{4}-\d{2}-\d{2}$/.test(String(endDate || "")) ? String(endDate) : formatDateYmd(new Date());
  let effectiveStart = /^\d{4}-\d{2}-\d{2}$/.test(String(startDate || "")) ? String(startDate) : "";
  if (!effectiveStart) {
    const fallback = new Date(`${effectiveEnd}T00:00:00`);
    fallback.setFullYear(fallback.getFullYear() - 5);
    effectiveStart = formatDateYmd(fallback);
  }
  if (effectiveStart > effectiveEnd) return [];

  const chunks = [];
  let cursor = new Date(`${effectiveStart}T00:00:00Z`);
  const endObj = new Date(`${effectiveEnd}T00:00:00Z`);
  while (cursor <= endObj) {
    const chunkStart = cursor.toISOString().slice(0, 10);
    const next = new Date(cursor.getTime());
    next.setUTCDate(next.getUTCDate() + 360);
    const chunkEnd = next < endObj ? next.toISOString().slice(0, 10) : effectiveEnd;
    chunks.push({ startDate: chunkStart, endDate: chunkEnd });
    cursor = new Date(next.getTime());
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return chunks;
}

export function parseTencentHistoricalKlinePayload(
  code,
  marketKey,
  payload,
  { startDate = null, endDate = null, currency = "CNY" } = {},
) {
  const normalizedCode = String(code || "").trim();
  const bars = payload?.data?.[marketKey]?.day;
  if (!Array.isArray(bars) || bars.length === 0) return [];

  const byDate = new Map();
  bars.forEach((bar) => {
    if (!Array.isArray(bar) || bar.length < 3) return;
    const date = String(bar[0] || "").trim();
    const close = parseFloatSafe(bar[2]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(close) || close <= 0) return;
    if (startDate && date < startDate) return;
    if (endDate && date > endDate) return;
    byDate.set(date, {
      code: normalizedCode,
      date,
      nav: close,
      navAcc: null,
      currency: normalizeCurrencyCode(currency) || "CNY",
      source: "HISTORICAL_EXCHANGE_CLOSE",
    });
  });

  return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
}

async function fetchTencentExchangeCloseHistory(code, { startDate = null, endDate = null, currency = "CNY", signal = null } = {}) {
  const normalizedCode = String(code || "").trim();
  const markets = normalizedCode.startsWith("5") ? ["sh", "sz"] : ["sz", "sh"];
  const chunks = buildYearlyDateChunks(startDate, endDate);
  if (chunks.length === 0) return [];

  for (const market of markets) {
    const marketKey = `${market}${normalizedCode}`;
    const byDate = new Map();
    let marketMatched = false;

    for (const chunk of chunks) {
      throwIfAborted(signal);
      const param = `${marketKey},day,${chunk.startDate},${chunk.endDate},400,`;
      const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(param)}`;
      try {
        const response = await fetchWithTimeout(url, signal ? { signal } : {}, 8000);
        if (!response.ok) continue;
        const payload = await response.json();
        const rows = parseTencentHistoricalKlinePayload(normalizedCode, marketKey, payload, {
          startDate,
          endDate,
          currency,
        });
        if (rows.length > 0) {
          marketMatched = true;
          rows.forEach((row) => byDate.set(row.date, row));
        }
      } catch (error) {
        if (error?.name === "AbortError") throw error;
      }
    }

    if (marketMatched && byDate.size > 0) {
      return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
    }
  }

  return [];
}

export async function fetchHistoricalNavSeries(code, { startDate = null, endDate = null, knownName = "", signal = null } = {}) {
  const normalizedCode = String(code || "").trim();
  if (!isFundCode(normalizedCode)) {
    throw new Error("基金代码必须是 6 位数字");
  }
  throwIfAborted(signal);

  const byDate = new Map();
  let resolvedName = String(knownName || "").trim() || null;
  let resolvedCurrency = inferCurrencyCodeFromText(resolvedName || "") || "CNY";

  // For exchange-traded ETFs/LOFs, prefer unadjusted exchange closing prices to match live exchange valuation & actual trades.
  // OTC funds starting with 5 (e.g. 519xxx) return empty bars from Tencent K-line and cleanly fall back to Eastmoney NAV.
  if (isLikelyExchangeFundCode(normalizedCode)) {
    try {
      const exchangeRows = await fetchTencentExchangeCloseHistory(normalizedCode, {
        startDate,
        endDate,
        currency: resolvedCurrency,
        signal,
      });
      if (exchangeRows.length > 0) {
        return {
          code: normalizedCode,
          name: resolvedName,
          currency: resolvedCurrency,
          rows: exchangeRows,
          latestNavDate: exchangeRows[exchangeRows.length - 1]?.date || null,
          priceSource: "HISTORICAL_EXCHANGE_CLOSE",
        };
      }
    } catch (error) {
      if (error?.name === "AbortError") throw error;
    }
  }

  const spanDays = startDate && endDate ? diffCalendarDays(startDate, endDate) : 999;

  // For short incremental spans (<= 14 calendar days), try fast mobile history API first
  if (spanDays <= 14) {
    try {
      const mobilePayload = await fetchMobileNavJson(normalizedCode, { pageIndex: 1, pageSize: 20, signal });
      const list = Array.isArray(mobilePayload?.Datas) ? mobilePayload.Datas : [];
      list.forEach((item) => {
        const date = String(item?.FSRQ || "").trim();
        const nav = parseFloatSafe(item?.DWJZ);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(nav) || nav <= 0) return;
        if (startDate && date < startDate) return;
        if (endDate && date > endDate) return;
        byDate.set(date, {
          code: normalizedCode,
          date,
          nav,
          navAcc: parseFloatSafe(item?.LJJZ),
          currency: resolvedCurrency,
          source: "HISTORICAL_NAV",
        });
      });
      if (byDate.size > 0) {
        const rows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
        return {
          code: normalizedCode,
          name: resolvedName,
          currency: resolvedCurrency,
          rows,
          latestNavDate: rows[rows.length - 1]?.date || null,
        };
      }
    } catch (error) {
      if (error?.name === "AbortError") throw error;
    }
  }

  let pingzhongLoaded = false;
  try {
    const full = await fetchPingzhongFullData(normalizedCode, { signal });
    if (full?.name) {
      resolvedName = full.name;
      resolvedCurrency = full.currency || resolvedCurrency;
    }
    (full?.rows || []).forEach((row) => {
      if (startDate && row.date < startDate) return;
      if (endDate && row.date > endDate) return;
      byDate.set(row.date, row);
    });
    pingzhongLoaded = (full?.rows || []).length > 0;
  } catch (error) {
    if (error?.name === "AbortError") throw error;
  }

  // Merge latest 10 trading days from mobile NAV API when range reaches near today (pingzhongdata can lag by hours)
  const todayYmd = formatDateYmd(new Date());
  if (!endDate || diffCalendarDays(endDate, todayYmd) <= 10) {
    try {
      const recentPayload = await fetchMobileNavJson(normalizedCode, { pageIndex: 1, pageSize: 10, signal });
      (Array.isArray(recentPayload?.Datas) ? recentPayload.Datas : []).forEach((item) => {
        const date = String(item?.FSRQ || "").trim();
        const nav = parseFloatSafe(item?.DWJZ);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(nav) || nav <= 0) return;
        if (startDate && date < startDate) return;
        if (endDate && date > endDate) return;
        byDate.set(date, {
          code: normalizedCode,
          date,
          nav,
          navAcc: parseFloatSafe(item?.LJJZ),
          currency: resolvedCurrency,
          source: "HISTORICAL_NAV",
        });
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
    }
  }

  if (!pingzhongLoaded && byDate.size === 0) {
    const lsjzRows = await fetchLsjzHistoryFallback(normalizedCode, { startDate, endDate, signal });
    lsjzRows.forEach((row) => {
      byDate.set(row.date, { ...row, currency: resolvedCurrency });
    });
  }

  const rows = [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
  return {
    code: normalizedCode,
    name: resolvedName,
    currency: resolvedCurrency,
    rows,
    latestNavDate: rows[rows.length - 1]?.date || null,
  };
}

export function normalizeFrankfurterHistoricalPayload(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("历史汇率接口返回为空");
  }

  const rows = [];
  if (payload?.rates && typeof payload.rates === "object") {
    if (payload.date && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date)) && !payload.start_date) {
      const rates = { USD: 1 };
      Object.entries(payload.rates).forEach(([currency, rate]) => {
        const normalized = normalizeCurrencyCode(currency);
        const value = parseFloatSafe(rate);
        if (normalized && Number.isFinite(value) && value > 0) {
          rates[normalized] = value;
        }
      });
      if (Number.isFinite(rates.CNY) && rates.CNY > 0) {
        rows.push({ date: String(payload.date), rates, provider: "ECB" });
      }
    } else {
      Object.entries(payload.rates).forEach(([dateKey, dayRates]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey)) || !dayRates || typeof dayRates !== "object") return;
        const rates = { USD: 1 };
        Object.entries(dayRates).forEach(([currency, rate]) => {
          const normalized = normalizeCurrencyCode(currency);
          const value = parseFloatSafe(rate);
          if (normalized && Number.isFinite(value) && value > 0) {
            rates[normalized] = value;
          }
        });
        if (Number.isFinite(rates.CNY) && rates.CNY > 0) {
          rows.push({ date: String(dateKey), rates, provider: "ECB" });
        }
      });
    }
  }

  rows.sort((left, right) => left.date.localeCompare(right.date));
  return {
    provider: "ECB",
    rows,
    latestFxDate: rows[rows.length - 1]?.date || null,
  };
}

export async function fetchHistoricalFxSeries({ startDate, endDate, signal = null } = {}) {
  if (!startDate || !endDate || startDate > endDate) {
    return { provider: "ECB", rows: [], latestFxDate: null };
  }
  throwIfAborted(signal);
  const path = startDate === endDate ? startDate : `${startDate}..${endDate}`;
  const url = `https://api.frankfurter.dev/v1/${encodeURIComponent(path)}?base=USD&symbols=AUD,CAD,CNY,EUR,GBP,HKD,JPY,SGD`;
  const response = await fetchWithTimeout(
    url,
    signal ? { signal } : {},
    10000,
  );
  if (!response.ok) {
    throw new Error(`历史汇率接口 HTTP ${response.status}`);
  }
  const payload = await response.json();
  return normalizeFrankfurterHistoricalPayload(payload);
}

export async function fetchDirectFxSnapshot() {
  const providers = [
    async () => {
      const response = await fetchWithTimeout(
        "https://api.frankfurter.dev/v2/rates?base=USD&quotes=AUD,CAD,CNY,EUR,GBP,HKD,JPY,SGD&providers=ECB",
      );
      if (!response.ok) throw new Error(`汇率接口 HTTP ${response.status}`);
      return normalizeFrankfurterPayload(await response.json());
    },
    async () => {
      const response = await fetchWithTimeout("https://open.er-api.com/v6/latest/USD");
      if (!response.ok) throw new Error(`备用汇率接口 HTTP ${response.status}`);
      return normalizeErApiPayload(await response.json());
    },
    async () => {
      const response = await fetchWithTimeout(
        "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json",
      );
      if (!response.ok) throw new Error(`CDN 汇率接口 HTTP ${response.status}`);
      return normalizeJsdelivrPayload(await response.json());
    },
  ];

  let lastError = null;
  for (const provider of providers) {
    try {
      return await provider();
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("汇率获取失败");
}
