const ACCOUNT_VALUE_SNAPSHOT = "ACCOUNT_VALUE_SNAPSHOT";
const ACCOUNT_CASH_FLOW = "ACCOUNT_CASH_FLOW";

function parseNumberSafe(value) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function formatCompactNumber(value, maxDigits = 4) {
  if (!Number.isFinite(value)) return "--";
  return Number(value.toFixed(maxDigits)).toLocaleString("zh-CN", {
    maximumFractionDigits: maxDigits,
  });
}

function formatSignedNumber(value, maxDigits = 4) {
  if (!Number.isFinite(value)) return "--";
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${formatCompactNumber(Math.abs(value), maxDigits)}`;
}

function formatMoneySimple(value, currency = "CNY") {
  if (!Number.isFinite(value)) return "--";
  const symbol = currency === "USD" ? "$" : "¥";
  return `${symbol}${Math.abs(value).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatSignedMoneySimple(value, currency = "CNY") {
  if (!Number.isFinite(value)) return "--";
  if (Math.abs(value) < 0.005) return formatMoneySimple(0, currency);
  const sign = value > 0 ? "+" : "-";
  return `${sign}${formatMoneySimple(Math.abs(value), currency)}`;
}

function formatTimeHm(timestamp) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function toSortTime(item) {
  const ts = new Date(item?.timestamp || `${item?.date || ""}T00:00:00`).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

function isValidFundName(name, code = "") {
  const text = String(name || "").trim();
  const normalizedCode = String(code || "").trim();
  if (!text) return false;
  if (normalizedCode && text === normalizedCode) return false;
  return !/^[0-9]{6}$/.test(text);
}

export function buildHoldingNameIndex(account = null, events = [], fundNames = null) {
  const index = new Map();

  function upsert(raw) {
    if (!raw || typeof raw !== "object") return;
    const id = String(raw.id || "").trim();
    if (!id) return;
    const prev = index.get(id) || { name: "", code: "" };
    const code = String(raw.code || "").trim() || prev.code;
    const rawName = String(raw.name || "").trim();
    const cachedName = code && fundNames && typeof fundNames === "object" ? String(fundNames[code] || "").trim() : "";
    const name = isValidFundName(cachedName, code)
      ? cachedName
      : isValidFundName(rawName, code)
        ? rawName
        : isValidFundName(prev.name, code)
          ? prev.name
          : "";
    index.set(id, { name, code });
  }

  (Array.isArray(events) ? events : []).forEach((event) => {
    if (event?.type === "FULL_SNAPSHOT") {
      (Array.isArray(event?.payload?.holdings) ? event.payload.holdings : []).forEach(upsert);
      return;
    }
    if (event?.type !== "HOLDINGS_CHANGE") return;
    const action = String(event?.payload?.action || "").trim().toUpperCase();
    if (action === "ADD" || action === "DELETE" || action === "RESTORE") {
      upsert(event?.payload?.holding);
      return;
    }
    if (action === "UPDATE") {
      const id = String(event?.payload?.holdingId || "").trim();
      if (id) {
        upsert({ id, ...(event?.payload?.before || {}) });
        upsert({ id, ...(event?.payload?.after || {}) });
      }
    }
  });

  (Array.isArray(account?.holdings) ? account.holdings : []).forEach(upsert);
  return index;
}

function formatHoldingTitle(id, fallbackRaw, nameIndex, fundNames = null) {
  const indexed = id ? nameIndex.get(id) : null;
  const code = String(fallbackRaw?.code || indexed?.code || "").trim();
  const rawName = String(fallbackRaw?.name || "").trim();
  const indexedName = String(indexed?.name || "").trim();
  const cachedName = code && fundNames && typeof fundNames === "object" ? String(fundNames[code] || "").trim() : "";

  if (isValidFundName(cachedName, code)) return cachedName;
  if (isValidFundName(rawName, code)) return rawName;
  if (isValidFundName(indexedName, code)) return indexedName;
  return code || "未命名持仓";
}

export function extractHoldingChangesByDate(account = null, events = [], options = {}) {
  const fundNames = options?.fundNames || null;
  const accountId = account?.id || "";
  const nameIndex = buildHoldingNameIndex(account, events, fundNames);
  const byDate = new Map();

  function pushRecord(date, record) {
    if (!date) return;
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(record);
  }

  const relevant = (Array.isArray(events) ? events : [])
    .filter((event) => (!accountId || event?.accountId === accountId) && event?.date)
    .sort((left, right) => toSortTime(left) - toSortTime(right));

  relevant.forEach((event) => {
    if (event.type === ACCOUNT_CASH_FLOW) {
      const amount = parseNumberSafe(event?.payload?.amount);
      if (!Number.isFinite(amount) || Math.abs(amount) < 1e-8) return;
      const currency = String(event?.payload?.currency || "CNY").toUpperCase();
      pushRecord(event.date, {
        date: event.date,
        timestamp: event.timestamp || "",
        timeText: formatTimeHm(event.timestamp),
        action: "CASH_FLOW",
        label: event?.payload?.sourceLabel || "账户现金流",
        summary: `${amount > 0 ? "净转入" : "净转出"} ${formatSignedMoneySimple(amount, currency)}`,
        isShareOrFlow: true,
      });
      return;
    }

    if (event.type !== "HOLDINGS_CHANGE") return;
    const action = String(event?.payload?.action || "").trim().toUpperCase();
    const timeText = formatTimeHm(event.timestamp);

    if (action === "ADD" || action === "RESTORE") {
      const holding = event?.payload?.holding || {};
      const title = formatHoldingTitle(String(event?.payload?.holdingId || holding.id || ""), holding, nameIndex, fundNames);
      const manualAmt = parseNumberSafe(holding.manualAmount);
      const units = parseNumberSafe(holding.units);
      const detail = Number.isFinite(manualAmt)
        ? `手工金额 ${formatMoneySimple(manualAmt, holding.manualAmountCurrency || "CNY")}`
        : `份额 ${formatCompactNumber(units ?? 0)}`;
      pushRecord(event.date, {
        date: event.date,
        timestamp: event.timestamp || "",
        timeText,
        action,
        label: title,
        summary: `${action === "ADD" ? "新增持仓" : "恢复持仓"} · ${detail}`,
        isShareOrFlow: true,
      });
      return;
    }

    if (action === "DELETE") {
      const holding = event?.payload?.holding || {};
      const title = formatHoldingTitle(String(event?.payload?.holdingId || holding.id || ""), holding, nameIndex, fundNames);
      const manualAmt = parseNumberSafe(holding.manualAmount);
      const units = parseNumberSafe(holding.units);
      const detail = Number.isFinite(manualAmt)
        ? `原手工金额 ${formatMoneySimple(manualAmt, holding.manualAmountCurrency || "CNY")}`
        : `原份额 ${formatCompactNumber(units ?? 0)}`;
      pushRecord(event.date, {
        date: event.date,
        timestamp: event.timestamp || "",
        timeText,
        action: "DELETE",
        label: title,
        summary: `移入归档（${detail}）`,
        isShareOrFlow: true,
      });
      return;
    }

    if (action === "UPDATE") {
      const holdingId = String(event?.payload?.holdingId || "").trim();
      const before = event?.payload?.before || {};
      const after = event?.payload?.after || {};
      const title = formatHoldingTitle(holdingId, { ...before, ...after }, nameIndex, fundNames);
      const parts = [];
      let isShareOrFlow = false;

      if ("units" in before || "units" in after) {
        const u0 = parseNumberSafe(before.units) ?? 0;
        const u1 = parseNumberSafe(after.units) ?? 0;
        if (Math.abs(u1 - u0) > 1e-8) {
          parts.push(`份额 ${formatCompactNumber(u0)} → ${formatCompactNumber(u1)} (${formatSignedNumber(u1 - u0)})`);
          isShareOrFlow = true;
        }
      }

      if ("manualAmount" in before || "manualAmount" in after) {
        const a0 = parseNumberSafe(before.manualAmount);
        const a1 = parseNumberSafe(after.manualAmount);
        if (a0 !== a1) {
          const cur = after.manualAmountCurrency || before.manualAmountCurrency || "CNY";
          const beforeText = Number.isFinite(a0) ? formatMoneySimple(a0, cur) : "--";
          const afterText = Number.isFinite(a1) ? formatMoneySimple(a1, cur) : "清空";
          const deltaText =
            Number.isFinite(a0) && Number.isFinite(a1) ? ` (${formatSignedMoneySimple(a1 - a0, cur)})` : "";
          parts.push(`手工金额 ${beforeText} → ${afterText}${deltaText}`);
          isShareOrFlow = true;
        }
      }

      if ("cost" in before || "cost" in after) {
        const c0 = parseNumberSafe(before.cost);
        const c1 = parseNumberSafe(after.cost);
        if (c0 !== c1) {
          parts.push(`成本 ${Number.isFinite(c0) ? c0 : "--"} → ${Number.isFinite(c1) ? c1 : "清空"}`);
        }
      }

      if ("code" in before || "code" in after) {
        if (String(before.code || "") !== String(after.code || "")) {
          parts.push(`代码 ${before.code || "--"} → ${after.code || "--"}`);
          isShareOrFlow = true;
        }
      }

      if (parts.length > 0 && isShareOrFlow) {
        pushRecord(event.date, {
          date: event.date,
          timestamp: event.timestamp || "",
          timeText,
          action: "UPDATE",
          label: title,
          summary: parts.join(" · "),
          isShareOrFlow: true,
        });
      }
    }
  });

  return byDate;
}

export function buildHistoryTimelineRows({
  account = null,
  events = [],
  dailyNavRows = [],
  filter = "all",
  displayCurrency = "CNY",
  fundNames = null,
} = {}) {
  const accountId = account?.id || "";
  const changesByDate = extractHoldingChangesByDate(account, events, { fundNames });
  const snapshotsByDate = new Map();

  const relevantEvents = (Array.isArray(events) ? events : []).filter(
    (event) => (!accountId || event?.accountId === accountId) && event?.date && !event?.previewTag,
  );

  relevantEvents.forEach((event) => {
    if (event.type === "PRICE_SNAPSHOT") {
      const priceCount = Object.keys(event?.payload?.prices || {}).length;
      const existing = snapshotsByDate.get(event.date) || {};
      snapshotsByDate.set(event.date, {
        ...existing,
        date: event.date,
        priceCount,
        timestamp: event.timestamp || existing.timestamp || "",
        sourceKind: existing.sourceKind === "ledger" ? "mixed" : "price",
      });
      return;
    }

    if (event.type === ACCOUNT_VALUE_SNAPSHOT) {
      const totalAsset = parseNumberSafe(event?.payload?.totalAsset ?? event?.payload?.marketValue ?? event?.payload?.value);
      const existing = snapshotsByDate.get(event.date) || {};
      snapshotsByDate.set(event.date, {
        ...existing,
        date: event.date,
        totalAsset: Number.isFinite(totalAsset) ? totalAsset : existing.totalAsset,
        currency: String(event?.payload?.currency || existing.currency || displayCurrency).toUpperCase(),
        sourceLabel: event?.payload?.sourceLabel || existing.sourceLabel || "总账快照",
        timestamp: event.timestamp || existing.timestamp || "",
        sourceKind: existing.priceCount > 0 ? "mixed" : "ledger",
      });
    }
  });

  (Array.isArray(dailyNavRows) ? dailyNavRows : [])
    .filter((row) => (!accountId || row?.accountId === accountId) && row?.date && !row?.previewTag)
    .forEach((row) => {
      const existing = snapshotsByDate.get(row.date) || {};
      const totalAsset = parseNumberSafe(row.totalAsset);
      snapshotsByDate.set(row.date, {
        ...existing,
        date: row.date,
        totalAsset: Number.isFinite(totalAsset) ? totalAsset : existing.totalAsset,
        holdingCount: parseNumberSafe(row.holdingCount) ?? existing.holdingCount ?? null,
        currency: String(row.displayCurrency || existing.currency || displayCurrency).toUpperCase(),
        timestamp: row.timestamp || existing.timestamp || "",
        sourceKind: existing.sourceKind || "nav",
      });
    });

  const allDates = [...new Set([...changesByDate.keys(), ...snapshotsByDate.keys()])].sort((left, right) =>
    right.localeCompare(left),
  );

  const allRows = allDates.map((date) => {
    const changes = [...(changesByDate.get(date) || [])].sort((a, b) => toSortTime(b) - toSortTime(a));
    const snap = snapshotsByDate.get(date) || null;
    const hasChanges = changes.length > 0;
    const hasSnapshot = Boolean(snap);

    let snapshotSummary = "";
    if (snap) {
      const parts = [];
      if (snap.sourceKind === "ledger") {
        parts.push(snap.sourceLabel || "总账快照");
      } else {
        parts.push("净值快照");
      }
      if (Number.isFinite(snap.priceCount) && snap.priceCount > 0) {
        parts.push(`${snap.priceCount} 只基金报价`);
      } else if (Number.isFinite(snap.holdingCount) && snap.holdingCount > 0) {
        parts.push(`${snap.holdingCount} 只持仓`);
      }
      if (Number.isFinite(snap.totalAsset)) {
        parts.push(`总资产 ${formatMoneySimple(snap.totalAsset, snap.currency || displayCurrency)}`);
      }
      const timeText = formatTimeHm(snap.timestamp);
      if (timeText) {
        parts.push(`更新 ${timeText}`);
      }
      snapshotSummary = parts.join(" · ");
    }

    return {
      date,
      hasChanges,
      hasSnapshot,
      changes,
      snapshotSummary,
    };
  });

  const normalizedFilter = filter === "changes" || filter === "snapshots" ? filter : "all";
  const rows = allRows.filter((row) => {
    if (normalizedFilter === "changes") return row.hasChanges;
    if (normalizedFilter === "snapshots") return row.hasSnapshot;
    return true;
  });

  return {
    rows,
    counts: {
      all: allRows.length,
      changes: allRows.filter((row) => row.hasChanges).length,
      snapshots: allRows.filter((row) => row.hasSnapshot).length,
    },
  };
}
