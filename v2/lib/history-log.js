const ACCOUNT_VALUE_SNAPSHOT = "ACCOUNT_VALUE_SNAPSHOT";
const ACCOUNT_CASH_FLOW = "ACCOUNT_CASH_FLOW";
const SUPPORTED_CURRENCIES = ["USD", "CNY", "HKD", "EUR", "GBP", "JPY", "AUD", "CAD", "SGD"];

function parseNumberSafe(value) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeCurrency(value) {
  const code = String(value || "").trim().toUpperCase();
  return SUPPORTED_CURRENCIES.includes(code) ? code : null;
}

function inferCurrencyFromName(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  if (/人民币|RMB|CNY/i.test(text)) return "CNY";
  if (/美元现汇|美元现钞|美元|USD/i.test(text)) return "USD";
  if (/港币|港元|HKD/i.test(text)) return "HKD";
  if (/欧元|EUR/i.test(text)) return "EUR";
  if (/英镑|GBP/i.test(text)) return "GBP";
  if (/日元|JPY/i.test(text)) return "JPY";
  return null;
}

function convertCurrencyAmount(value, fromCurrency, toCurrency, fxRates) {
  if (!Number.isFinite(value)) return null;
  const from = normalizeCurrency(fromCurrency) || "CNY";
  const to = normalizeCurrency(toCurrency) || "CNY";
  if (from === to) return value;

  const usdBase = { USD: 1, ...(fxRates && typeof fxRates === "object" ? fxRates : {}) };
  let inUsd = null;
  if (from === "USD") {
    inUsd = value;
  } else {
    const rate = Number(usdBase[from]);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    inUsd = value / rate;
  }
  if (to === "USD") return inUsd;
  const targetRate = Number(usdBase[to]);
  if (!Number.isFinite(targetRate) || targetRate <= 0) return null;
  return inUsd * targetRate;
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

export function formatSignedMoneySimple(value, currency = "CNY") {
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
    const prev = index.get(id) || { name: "", code: "", manualPrice: null, cost: null, manualAmountCurrency: "CNY" };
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
    const manualPrice = parseNumberSafe(raw.manualPrice) ?? prev.manualPrice;
    const cost = parseNumberSafe(raw.cost) ?? prev.cost;
    const manualAmountCurrency = normalizeCurrency(raw.manualAmountCurrency) || prev.manualAmountCurrency || "CNY";
    index.set(id, { name, code, manualPrice, cost, manualAmountCurrency });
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

function updatePriceBookFromPayload(priceBook, payload) {
  const prices = payload?.prices && typeof payload.prices === "object" ? payload.prices : {};
  Object.entries(prices).forEach(([code, value]) => {
    const normalizedCode = String(code || "").trim();
    if (!/^[0-9]{6}$/.test(normalizedCode) || !value || typeof value !== "object") return;
    priceBook[normalizedCode] = {
      ...(priceBook[normalizedCode] || {}),
      price: parseNumberSafe(value.price) ?? priceBook[normalizedCode]?.price ?? null,
      nav: parseNumberSafe(value.nav) ?? priceBook[normalizedCode]?.nav ?? null,
      currency: normalizeCurrency(value.currency) || priceBook[normalizedCode]?.currency || null,
      currencyLabel: value.currencyLabel || priceBook[normalizedCode]?.currencyLabel || null,
    };
  });
}

function resolveUnitDeltaAmount({
  deltaUnits,
  code,
  holdingMeta,
  label,
  datePriceBook,
  livePrices,
  fxRates,
  displayCurrency,
}) {
  if (!Number.isFinite(deltaUnits)) return null;
  if (Math.abs(deltaUnits) <= 1e-8) return 0;

  const entry = (code && datePriceBook?.[code]) || (code && livePrices?.[code]) || null;
  const marketPrice = parseNumberSafe(entry?.price) ?? parseNumberSafe(entry?.nav);
  const fallbackPrice = parseNumberSafe(holdingMeta?.manualPrice) ?? parseNumberSafe(holdingMeta?.cost);
  const unitPrice = Number.isFinite(marketPrice) ? marketPrice : fallbackPrice;
  if (!Number.isFinite(unitPrice)) return null;

  const fromCurrency =
    normalizeCurrency(entry?.currency) ||
    inferCurrencyFromName(entry?.currencyLabel) ||
    inferCurrencyFromName(label) ||
    "CNY";

  return convertCurrencyAmount(deltaUnits * unitPrice, fromCurrency, displayCurrency, fxRates);
}

export function summarizeChangeRecords(records = [], displayCurrency = "CNY") {
  const list = Array.isArray(records) ? records : [];
  let totalAmount = 0;
  let pricedCount = 0;
  let externalCount = 0;

  list.forEach((item) => {
    if (item?.cashFlowType === "dividend_reinvest") return;
    externalCount += 1;
    if (Number.isFinite(item?.changeAmount)) {
      totalAmount += item.changeAmount;
      pricedCount += 1;
    }
  });

  if (externalCount === 0 && list.length > 0) {
    return {
      totalAmount: 0,
      totalAmountText: "不计现金流",
      pricedCount: 0,
      totalCount: list.length,
      incomplete: false,
    };
  }

  const hasAnyPriced = pricedCount > 0;
  const incomplete = hasAnyPriced && pricedCount < externalCount;
  return {
    totalAmount: hasAnyPriced ? totalAmount : null,
    totalAmountText: hasAnyPriced
      ? `${formatSignedMoneySimple(totalAmount, displayCurrency)}${incomplete ? "*" : ""}`
      : "--",
    pricedCount,
    totalCount: list.length,
    incomplete,
  };
}

export function extractHoldingChangesByDate(account = null, events = [], options = {}) {
  const fundNames = options?.fundNames || null;
  const livePrices = options?.livePrices || null;
  const liveFx = options?.liveFx || null;
  const historicalNav = Array.isArray(options?.historicalNav) ? options.historicalNav : [];
  const historicalFx = Array.isArray(options?.historicalFx) ? options.historicalFx : [];
  const displayCurrency = normalizeCurrency(options?.displayCurrency) || "CNY";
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
    .sort((left, right) => {
      const byDateKey = String(left.date).localeCompare(String(right.date));
      if (byDateKey !== 0) return byDateKey;
      return toSortTime(left) - toSortTime(right);
    });

  // Group by date so PRICE_SNAPSHOT & historical NAV on the same date are applied before valuing that date's share changes
  const eventsByDate = new Map();
  relevant.forEach((event) => {
    if (!eventsByDate.has(event.date)) eventsByDate.set(event.date, []);
    eventsByDate.get(event.date).push(event);
  });

  const histNavByDate = new Map();
  historicalNav.forEach((row) => {
    const date = String(row?.date || "").trim();
    const code = String(row?.code || "").trim();
    const nav = parseNumberSafe(row?.nav);
    if (!date || !/^[0-9]{6}$/.test(code) || !Number.isFinite(nav) || nav <= 0) return;
    if (!histNavByDate.has(date)) histNavByDate.set(date, {});
    histNavByDate.get(date)[code] = { price: nav, nav, currency: row.currency || "CNY" };
  });

  const histFxByDate = new Map();
  historicalFx.forEach((row) => {
    const date = String(row?.date || "").trim();
    if (!date || !row?.rates || typeof row.rates !== "object") return;
    histFxByDate.set(date, row.rates);
  });

  const allDates = [...new Set([...eventsByDate.keys(), ...histNavByDate.keys(), ...histFxByDate.keys()])].sort();

  const runningPriceBook = {};
  let runningFx = liveFx ? { ...liveFx } : null;

  allDates.forEach((date) => {
    const dayEvents = eventsByDate.get(date) || [];
    dayEvents.forEach((event) => {
      if (event.type === "PRICE_SNAPSHOT") {
        updatePriceBookFromPayload(runningPriceBook, event.payload || {});
        if (event?.payload?.fx && typeof event.payload.fx === "object") {
          runningFx = { ...(runningFx || {}), ...event.payload.fx };
        }
      }
    });
    if (histNavByDate.has(date)) {
      updatePriceBookFromPayload(runningPriceBook, { prices: histNavByDate.get(date) });
    }
    if (histFxByDate.has(date)) {
      runningFx = { ...(runningFx || {}), ...histFxByDate.get(date) };
    }

    const effectiveFx = runningFx || liveFx || {};

    dayEvents.forEach((event) => {
      if (event.type === "CASH_DIVIDEND") {
        const rawAmount = parseNumberSafe(event?.payload?.amount);
        if (!Number.isFinite(rawAmount) || rawAmount <= 1e-8) return;
        const holdingId = String(event?.payload?.holdingId || "").trim();
        const title = formatHoldingTitle(holdingId, event?.payload || {}, nameIndex, fundNames);
        const fromCur = normalizeCurrency(event?.payload?.currency) || "CNY";
        const converted = convertCurrencyAmount(rawAmount, fromCur, displayCurrency, effectiveFx);
        const signedOutflow = Number.isFinite(converted) ? -converted : null;
        const note = String(event?.payload?.note || "").trim();
        const eventId = event?.id ?? null;
        pushRecord(date, {
          eventId,
          eventType: "CASH_DIVIDEND",
          holdingId,
          date,
          timestamp: event.timestamp || "",
          timeText: formatTimeHm(event.timestamp),
          action: "CASH_DIVIDEND",
          cashFlowType: "cash_dividend",
          note,
          dividendAmount: rawAmount,
          dividendCurrency: fromCur,
          isEditableChange: false,
          isEditableDividend: eventId !== null,
          label: title,
          beforeUnits: null,
          afterUnits: null,
          beforeUnitsText: "--",
          afterUnitsText: "--",
          changeAmount: signedOutflow,
          changeAmountText: formatSignedMoneySimple(signedOutflow, displayCurrency),
          displayCurrency,
          summary: `现金分红 ${formatMoneySimple(rawAmount, fromCur)}（除息派现）`,
          isShareOrFlow: true,
        });
        return;
      }

      if (event.type === ACCOUNT_CASH_FLOW) {
        const rawAmount = parseNumberSafe(event?.payload?.amount);
        if (!Number.isFinite(rawAmount) || Math.abs(rawAmount) < 1e-8) return;
        const fromCur = normalizeCurrency(event?.payload?.currency) || "CNY";
        const converted = convertCurrencyAmount(rawAmount, fromCur, displayCurrency, effectiveFx);
        pushRecord(date, {
          date,
          timestamp: event.timestamp || "",
          timeText: formatTimeHm(event.timestamp),
          action: "CASH_FLOW",
          label: event?.payload?.sourceLabel || "账户现金流",
          beforeUnits: null,
          afterUnits: null,
          beforeUnitsText: "--",
          afterUnitsText: "--",
          changeAmount: converted,
          changeAmountText: formatSignedMoneySimple(converted, displayCurrency),
          displayCurrency,
          summary: `${rawAmount > 0 ? "净转入" : "净转出"} ${formatSignedMoneySimple(converted ?? rawAmount, displayCurrency)}`,
          isShareOrFlow: true,
        });
        return;
      }

      if (event.type !== "HOLDINGS_CHANGE") return;
      const action = String(event?.payload?.action || "").trim().toUpperCase();
      const timeText = formatTimeHm(event.timestamp);
      const cashFlowType = event?.payload?.cashFlowType === "dividend_reinvest" ? "dividend_reinvest" : "external";
      const note = String(event?.payload?.note || "").trim();
      const eventId = event?.id ?? null;

      if (action === "ADD" || action === "RESTORE") {
        const holding = event?.payload?.holding || {};
        const holdingId = String(event?.payload?.holdingId || holding.id || "").trim();
        const meta = { ...(holdingId ? nameIndex.get(holdingId) : {}), ...holding };
        const code = String(meta.code || "").trim();
        const title = formatHoldingTitle(holdingId, holding, nameIndex, fundNames);
        const manualAmt = parseNumberSafe(holding.manualAmount);
        const units = parseNumberSafe(holding.units) ?? 0;

        let changeAmount = null;
        let beforeUnits = null;
        let afterUnits = null;
        let detail = "";

        if (Number.isFinite(manualAmt)) {
          changeAmount =
            cashFlowType === "dividend_reinvest"
              ? null
              : convertCurrencyAmount(
                  manualAmt,
                  holding.manualAmountCurrency || meta.manualAmountCurrency || "CNY",
                  displayCurrency,
                  effectiveFx,
                );
          detail = `手工金额 ${formatMoneySimple(manualAmt, holding.manualAmountCurrency || "CNY")}`;
        } else {
          beforeUnits = 0;
          afterUnits = units;
          changeAmount =
            cashFlowType === "dividend_reinvest"
              ? null
              : resolveUnitDeltaAmount({
                  deltaUnits: units,
                  code,
                  holdingMeta: meta,
                  label: title,
                  datePriceBook: runningPriceBook,
                  livePrices,
                  fxRates: effectiveFx,
                  displayCurrency,
                });
          detail = `份额 ${formatCompactNumber(units)}`;
        }

        pushRecord(date, {
          eventId,
          holdingId,
          date,
          timestamp: event.timestamp || "",
          timeText,
          action,
          cashFlowType,
          note,
          isEditableChange: eventId !== null,
          label: title,
          beforeUnits,
          afterUnits,
          beforeUnitsText: Number.isFinite(beforeUnits) ? formatCompactNumber(beforeUnits) : "--",
          afterUnitsText: Number.isFinite(afterUnits) ? formatCompactNumber(afterUnits) : "--",
          changeAmount,
          changeAmountText: cashFlowType === "dividend_reinvest" ? "不计现金流" : formatSignedMoneySimple(changeAmount, displayCurrency),
          displayCurrency,
          summary: `${action === "ADD" ? "新增持仓" : "恢复持仓"} · ${detail}`,
          isShareOrFlow: true,
        });
        return;
      }

      if (action === "DELETE") {
        const holding = event?.payload?.holding || {};
        const holdingId = String(event?.payload?.holdingId || holding.id || "").trim();
        const meta = { ...(holdingId ? nameIndex.get(holdingId) : {}), ...holding };
        const code = String(meta.code || "").trim();
        const title = formatHoldingTitle(holdingId, holding, nameIndex, fundNames);
        const manualAmt = parseNumberSafe(holding.manualAmount);
        const units = parseNumberSafe(holding.units) ?? 0;

        let changeAmount = null;
        let beforeUnits = null;
        let afterUnits = null;
        let detail = "";

        if (Number.isFinite(manualAmt)) {
          changeAmount =
            cashFlowType === "dividend_reinvest"
              ? null
              : convertCurrencyAmount(
                  -manualAmt,
                  holding.manualAmountCurrency || meta.manualAmountCurrency || "CNY",
                  displayCurrency,
                  effectiveFx,
                );
          detail = `原手工金额 ${formatMoneySimple(manualAmt, holding.manualAmountCurrency || "CNY")}`;
        } else {
          beforeUnits = units;
          afterUnits = 0;
          changeAmount =
            cashFlowType === "dividend_reinvest"
              ? null
              : resolveUnitDeltaAmount({
                  deltaUnits: -units,
                  code,
                  holdingMeta: meta,
                  label: title,
                  datePriceBook: runningPriceBook,
                  livePrices,
                  fxRates: effectiveFx,
                  displayCurrency,
                });
          detail = `原份额 ${formatCompactNumber(units)}`;
        }

        pushRecord(date, {
          eventId,
          holdingId,
          date,
          timestamp: event.timestamp || "",
          timeText,
          action: "DELETE",
          cashFlowType,
          note,
          isEditableChange: eventId !== null,
          label: title,
          beforeUnits,
          afterUnits,
          beforeUnitsText: Number.isFinite(beforeUnits) ? formatCompactNumber(beforeUnits) : "--",
          afterUnitsText: Number.isFinite(afterUnits) ? formatCompactNumber(afterUnits) : "--",
          changeAmount,
          changeAmountText: cashFlowType === "dividend_reinvest" ? "不计现金流" : formatSignedMoneySimple(changeAmount, displayCurrency),
          displayCurrency,
          summary: `移入归档（${detail}）`,
          isShareOrFlow: true,
        });
        return;
      }

      if (action === "UPDATE") {
        const holdingId = String(event?.payload?.holdingId || "").trim();
        const before = event?.payload?.before || {};
        const after = event?.payload?.after || {};
        const meta = { ...(holdingId ? nameIndex.get(holdingId) : {}), ...before, ...after };
        const code = String(meta.code || "").trim();
        const title = formatHoldingTitle(holdingId, { ...before, ...after }, nameIndex, fundNames);
        const parts = [];
        let isShareOrFlow = false;
        let beforeUnits = null;
        let afterUnits = null;
        let changeAmount = null;

        if ("units" in before || "units" in after) {
          const u0 = parseNumberSafe(before.units) ?? 0;
          const u1 = parseNumberSafe(after.units) ?? 0;
          if (Math.abs(u1 - u0) > 1e-8) {
            beforeUnits = u0;
            afterUnits = u1;
            changeAmount =
              cashFlowType === "dividend_reinvest"
                ? null
                : resolveUnitDeltaAmount({
                    deltaUnits: u1 - u0,
                    code,
                    holdingMeta: meta,
                    label: title,
                    datePriceBook: runningPriceBook,
                    livePrices,
                    fxRates: effectiveFx,
                    displayCurrency,
                  });
            parts.push(`份额 ${formatCompactNumber(u0)} → ${formatCompactNumber(u1)} (${formatSignedNumber(u1 - u0)})`);
            isShareOrFlow = true;
          }
        }

        if ("manualAmount" in before || "manualAmount" in after) {
          const a0 = parseNumberSafe(before.manualAmount);
          const a1 = parseNumberSafe(after.manualAmount);
          if (a0 !== a1) {
            const cur = after.manualAmountCurrency || before.manualAmountCurrency || meta.manualAmountCurrency || "CNY";
            const beforeText = Number.isFinite(a0) ? formatMoneySimple(a0, cur) : "--";
            const afterText = Number.isFinite(a1) ? formatMoneySimple(a1, cur) : "清空";
            const deltaRaw = (Number.isFinite(a1) ? a1 : 0) - (Number.isFinite(a0) ? a0 : 0);
            if (!Number.isFinite(changeAmount) && cashFlowType !== "dividend_reinvest") {
              changeAmount = convertCurrencyAmount(deltaRaw, cur, displayCurrency, effectiveFx);
            }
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
          pushRecord(date, {
            eventId,
            holdingId,
            date,
            timestamp: event.timestamp || "",
            timeText,
            action: "UPDATE",
            cashFlowType,
            note,
            isEditableChange: eventId !== null,
            label: title,
            beforeUnits,
            afterUnits,
            beforeUnitsText: Number.isFinite(beforeUnits) ? formatCompactNumber(beforeUnits) : "--",
            afterUnitsText: Number.isFinite(afterUnits) ? formatCompactNumber(afterUnits) : "--",
            changeAmount,
            changeAmountText: cashFlowType === "dividend_reinvest" ? "不计现金流" : formatSignedMoneySimple(changeAmount, displayCurrency),
            displayCurrency,
            summary: parts.join(" · "),
            isShareOrFlow: true,
          });
        }
      }
    });
  });

  return byDate;
}

export function buildHistoryTimelineRows({
  account = null,
  events = [],
  dailyNavRows = [],
  historicalNav = [],
  historicalFx = [],
  filter = "all",
  displayCurrency = "CNY",
  fundNames = null,
  livePrices = null,
  liveFx = null,
} = {}) {
  const accountId = account?.id || "";
  const changesByDate = extractHoldingChangesByDate(account, events, {
    fundNames,
    livePrices,
    liveFx,
    historicalNav,
    historicalFx,
    displayCurrency,
  });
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
