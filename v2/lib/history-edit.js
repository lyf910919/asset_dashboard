const CASH_FLOW_TYPES = new Set(["external", "dividend_reinvest"]);

function cloneValue(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function isValidDateKey(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").trim());
}

function parseNumberSafe(value) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function normalizeCashFlowType(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return CASH_FLOW_TYPES.has(normalized) ? normalized : "external";
}

function shiftDateKeyDays(dateKey, deltaDays) {
  if (!isValidDateKey(dateKey)) return dateKey;
  const [y, m, d] = dateKey.split("-").map((part) => Number.parseInt(part, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function minDateKey(a, b) {
  if (!isValidDateKey(a)) return isValidDateKey(b) ? b : null;
  if (!isValidDateKey(b)) return a;
  return a <= b ? a : b;
}

function maxDateKey(a, b) {
  if (!isValidDateKey(a)) return isValidDateKey(b) ? b : null;
  if (!isValidDateKey(b)) return a;
  return a >= b ? a : b;
}

function compareTimeline(left, right) {
  const byDate = String(left?.date || "").localeCompare(String(right?.date || ""));
  if (byDate !== 0) return byDate;
  const lt = new Date(left?.timestamp || `${left?.date || ""}T00:00:00Z`).getTime();
  const rt = new Date(right?.timestamp || `${right?.date || ""}T00:00:00Z`).getTime();
  if (Number.isFinite(lt) && Number.isFinite(rt) && lt !== rt) return lt - rt;
  return Number(left?.id || 0) - Number(right?.id || 0);
}

function extractHoldingIdFromChange(event) {
  if (event?.type !== "HOLDINGS_CHANGE") return "";
  return String(event?.payload?.holdingId || event?.payload?.holding?.id || "").trim();
}

function isEditableHoldingChangeAction(action) {
  const upper = String(action || "").trim().toUpperCase();
  return upper === "UPDATE" || upper === "ADD" || upper === "DELETE" || upper === "RESTORE";
}

function buildTimestampForDate(dateKey, originalTimestamp = null, fallbackHour = 15, fallbackMinute = 0) {
  if (!isValidDateKey(dateKey)) return new Date().toISOString();
  let hours = fallbackHour;
  let minutes = fallbackMinute;
  let seconds = 0;
  if (originalTimestamp) {
    const parsed = new Date(originalTimestamp);
    if (!Number.isNaN(parsed.getTime())) {
      hours = parsed.getHours();
      minutes = parsed.getMinutes();
      seconds = parsed.getSeconds();
    }
  }
  const [y, m, d] = dateKey.split("-").map((part) => Number.parseInt(part, 10));
  const localDate = new Date(y, m - 1, d, hours, minutes, seconds, 0);
  if (Number.isNaN(localDate.getTime())) {
    return `${dateKey}T07:00:00.000Z`;
  }
  return localDate.toISOString();
}

function inferNonCnyFromHolding(holding) {
  if (!holding || typeof holding !== "object") return false;
  const manualCurrency = String(holding.manualAmountCurrency || "").trim().toUpperCase();
  if (manualCurrency && manualCurrency !== "CNY") return true;
  const name = String(holding.name || "");
  return /美元|USD|港币|港元|HKD|欧元|EUR|英镑|GBP|日元|JPY/i.test(name);
}

export function collectAccountFundCodes(account = null, events = [], { displayCurrencyCode = "CNY" } = {}) {
  const codeSet = new Set();
  let needsFx = String(displayCurrencyCode || "CNY").trim().toUpperCase() !== "CNY";

  function inspectHolding(holding) {
    if (!holding || typeof holding !== "object") return;
    const code = String(holding.code || "").trim();
    if (/^[0-9]{6}$/.test(code)) {
      codeSet.add(code);
    }
    if (inferNonCnyFromHolding(holding)) {
      needsFx = true;
    }
  }

  (Array.isArray(account?.holdings) ? account.holdings : []).forEach(inspectHolding);

  const accountId = account?.id || "";
  (Array.isArray(events) ? events : []).forEach((event) => {
    if (accountId && event?.accountId !== accountId) return;
    if (event?.previewTag) return;
    if (event?.type === "FULL_SNAPSHOT") {
      (Array.isArray(event?.payload?.holdings) ? event.payload.holdings : []).forEach(inspectHolding);
      return;
    }
    if (event?.type === "HOLDINGS_CHANGE") {
      inspectHolding(event?.payload?.holding);
      inspectHolding(event?.payload?.before);
      inspectHolding(event?.payload?.after);
      return;
    }
    if (event?.type === "PRICE_SNAPSHOT") {
      Object.entries(event?.payload?.prices || {}).forEach(([code, entry]) => {
        const cur = String(entry?.currency || "").trim().toUpperCase();
        if (cur && cur !== "CNY") needsFx = true;
        if (/^[0-9]{6}$/.test(code) && inferNonCnyFromHolding({ name: entry?.currencyLabel || "" })) {
          needsFx = true;
        }
      });
    }
  });

  return {
    codes: [...codeSet].sort(),
    needsFx,
  };
}

function planSingleCoverageTask(meta, { rangeStart, rangeEnd, todayDate, force, rollingDays }) {
  if (!isValidDateKey(rangeStart) || !isValidDateKey(rangeEnd) || rangeStart > rangeEnd) {
    return null;
  }
  if (force || !meta || !isValidDateKey(meta.coveredStart) || !isValidDateKey(meta.coveredEnd)) {
    return { fetchStart: rangeStart, fetchEnd: rangeEnd, reason: force ? "force" : "uncovered" };
  }

  const effectiveToday = isValidDateKey(todayDate) ? todayDate : rangeEnd;
  const rollingBoundary = shiftDateKeyDays(effectiveToday, -Math.max(1, Number(rollingDays) || 7));
  const stableCoveredEnd = minDateKey(meta.coveredEnd, rollingBoundary);

  const needEarlier = rangeStart < meta.coveredStart;
  const needLater = rangeEnd > stableCoveredEnd;

  if (!needEarlier && !needLater) {
    return null;
  }

  const fetchStart = needEarlier ? rangeStart : maxDateKey(rangeStart, stableCoveredEnd);
  const fetchEnd = needLater ? rangeEnd : minDateKey(rangeEnd, meta.coveredStart);

  return {
    fetchStart: minDateKey(fetchStart, fetchEnd) || rangeStart,
    fetchEnd: maxDateKey(fetchStart, fetchEnd) || rangeEnd,
    reason: needEarlier && needLater ? "gap+rolling" : needEarlier ? "earlier" : "rolling",
  };
}

export function planHistoricalBackfill({
  codes = [],
  needsFx = false,
  rangeStart,
  rangeEnd,
  todayDate = null,
  coverageMeta = null,
  force = false,
  rollingDays = 7,
} = {}) {
  const uniqueCodes = [...new Set((Array.isArray(codes) ? codes : []).map((c) => String(c || "").trim()))].filter((c) =>
    /^[0-9]{6}$/.test(c),
  );
  const fundsMeta = coverageMeta?.funds && typeof coverageMeta.funds === "object" ? coverageMeta.funds : {};
  const fxMeta = coverageMeta?.fx && typeof coverageMeta.fx === "object" ? coverageMeta.fx : null;

  const fundTasks = [];
  const skippedCodes = [];

  uniqueCodes.forEach((code) => {
    const task = planSingleCoverageTask(fundsMeta[code], {
      rangeStart,
      rangeEnd,
      todayDate,
      force,
      rollingDays,
    });
    if (task) {
      fundTasks.push({ code, ...task });
    } else {
      skippedCodes.push(code);
    }
  });

  const fxTask = needsFx
    ? planSingleCoverageTask(fxMeta, {
        rangeStart,
        rangeEnd,
        todayDate,
        force,
        rollingDays,
      })
    : null;

  return {
    fundTasks,
    skippedCodes,
    fxTask,
    totalTasks: fundTasks.length + (fxTask ? 1 : 0),
  };
}

export function mergeBackfillCoverageMeta(
  prevMeta = null,
  { fundResults = [], fxResult = null, rangeStart, rangeEnd, updatedAt = new Date().toISOString() } = {},
) {
  const next = {
    funds: cloneValue(prevMeta?.funds && typeof prevMeta.funds === "object" ? prevMeta.funds : {}),
    fx: prevMeta?.fx && typeof prevMeta.fx === "object" ? cloneValue(prevMeta.fx) : null,
  };

  (Array.isArray(fundResults) ? fundResults : []).forEach((result) => {
    if (!result?.ok || !/^[0-9]{6}$/.test(String(result.code || "").trim())) return;
    const code = String(result.code).trim();
    const prev = next.funds[code] || null;
    const covStart = result.coveredStart || rangeStart;
    const covEnd = result.coveredEnd || rangeEnd;
    next.funds[code] = {
      coveredStart: prev ? minDateKey(prev.coveredStart, covStart) : covStart,
      coveredEnd: prev ? maxDateKey(prev.coveredEnd, covEnd) : covEnd,
      latestNavDate: maxDateKey(prev?.latestNavDate, result.latestNavDate) || null,
      rowCount: Number(result.rowCount || 0) || prev?.rowCount || 0,
      updatedAt,
    };
  });

  if (fxResult?.ok) {
    const prev = next.fx;
    const covStart = fxResult.coveredStart || rangeStart;
    const covEnd = fxResult.coveredEnd || rangeEnd;
    next.fx = {
      coveredStart: prev ? minDateKey(prev.coveredStart, covStart) : covStart,
      coveredEnd: prev ? maxDateKey(prev.coveredEnd, covEnd) : covEnd,
      latestFxDate: maxDateKey(prev?.latestFxDate, fxResult.latestFxDate) || null,
      updatedAt,
    };
  }

  return next;
}

function patchHoldingInSnapshotHoldings(holdingsList, changeEvent, direction) {
  const list = Array.isArray(holdingsList) ? cloneValue(holdingsList) : [];
  const action = String(changeEvent?.payload?.action || "").trim().toUpperCase();
  const holdingId = extractHoldingIdFromChange(changeEvent);
  if (!holdingId) return list;

  // direction === "apply": snapshot now occurs AFTER changeEvent -> apply `after` state
  // direction === "revert": snapshot now occurs BEFORE changeEvent -> revert to `before` state
  const idx = list.findIndex((item) => String(item?.id || "").trim() === holdingId);

  if (action === "UPDATE") {
    const targetPatch = direction === "apply" ? changeEvent?.payload?.after || {} : changeEvent?.payload?.before || {};
    if (idx >= 0) {
      const nextItem = { ...list[idx] };
      Object.entries(targetPatch).forEach(([key, value]) => {
        nextItem[key] = cloneValue(value);
      });
      list[idx] = nextItem;
    }
    return list;
  }

  if (action === "ADD" || action === "RESTORE") {
    if (direction === "apply") {
      const added = cloneValue(changeEvent?.payload?.holding || {});
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...added, deleted: false, deletedAt: null };
      } else if (added?.id) {
        list.push({ ...added, deleted: false, deletedAt: null });
      }
    } else if (idx >= 0) {
      list.splice(idx, 1);
    }
    return list;
  }

  if (action === "DELETE") {
    if (direction === "apply") {
      if (idx >= 0) list.splice(idx, 1);
    } else {
      const restored = cloneValue(changeEvent?.payload?.holding || {});
      if (idx < 0 && restored?.id) {
        list.push({ ...restored, deleted: false, deletedAt: null });
      }
    }
    return list;
  }

  return list;
}

export function computeEditHoldingChangeBounds(events = [], accountId, eventId, { todayDate = null } = {}) {
  const accountEvents = (Array.isArray(events) ? events : [])
    .filter((item) => (!accountId || item?.accountId === accountId) && item?.date && !item?.previewTag)
    .sort(compareTimeline);

  const target = accountEvents.find((item) => item?.id === eventId) || null;
  if (!target || target.type !== "HOLDINGS_CHANGE" || !isEditableHoldingChangeAction(target?.payload?.action)) {
    return { ok: false, reason: "找不到可编辑的份额变动记录" };
  }

  const holdingId = extractHoldingIdFromChange(target);
  const fullSnapshots = accountEvents.filter((item) => item.type === "FULL_SNAPSHOT");
  const earliestSnapshotDate = fullSnapshots[0]?.date || null;

  const sameHoldingChanges = accountEvents.filter(
    (item) =>
      item.type === "HOLDINGS_CHANGE" &&
      isEditableHoldingChangeAction(item?.payload?.action) &&
      extractHoldingIdFromChange(item) === holdingId,
  );
  const pos = sameHoldingChanges.findIndex((item) => item.id === eventId);
  const prevChange = pos > 0 ? sameHoldingChanges[pos - 1] : null;
  const nextChange = pos >= 0 && pos < sameHoldingChanges.length - 1 ? sameHoldingChanges[pos + 1] : null;

  const minDate = maxDateKey(earliestSnapshotDate, prevChange?.date || null);
  const maxDate = minDateKey(nextChange?.date || null, isValidDateKey(todayDate) ? todayDate : null);

  return {
    ok: true,
    event: cloneValue(target),
    holdingId,
    minDate,
    maxDate,
    earliestSnapshotDate,
    prevChangeDate: prevChange?.date || null,
    nextChangeDate: nextChange?.date || null,
  };
}

export function planEditHoldingChangeEvent(
  events = [],
  accountId,
  eventId,
  { newDate, newCashFlowType = null, newNote = undefined, todayDate = null } = {},
) {
  const bounds = computeEditHoldingChangeBounds(events, accountId, eventId, { todayDate });
  if (!bounds.ok) return bounds;

  const normalizedDate = String(newDate || bounds.event.date || "").trim();
  if (!isValidDateKey(normalizedDate)) {
    return { ok: false, reason: "请输入有效的变动日期（YYYY-MM-DD）" };
  }
  if (bounds.minDate && normalizedDate < bounds.minDate) {
    const why =
      bounds.prevChangeDate && bounds.prevChangeDate >= (bounds.earliestSnapshotDate || "")
        ? `不能早于该基金上一笔变动日期（${bounds.prevChangeDate}）`
        : `不能早于账户最早基线快照日期（${bounds.earliestSnapshotDate}）`;
    return { ok: false, reason: why };
  }
  if (bounds.maxDate && normalizedDate > bounds.maxDate) {
    const why = bounds.nextChangeDate
      ? `不能晚于该基金下一笔变动日期（${bounds.nextChangeDate}）`
      : `不能晚于今天（${bounds.maxDate}）`;
    return { ok: false, reason: why };
  }

  const oldEvent = bounds.event;
  const oldDate = oldEvent.date;
  const oldTimestamp = oldEvent.timestamp;
  const dateChanged = normalizedDate !== oldDate;

  let nextTimestamp = oldTimestamp;
  if (dateChanged) {
    nextTimestamp = buildTimestampForDate(normalizedDate, oldTimestamp);
    // Keep same-day ordering valid relative to adjacent same-holding changes and same-day baseline snapshots
    const sameDayOtherEvents = (Array.isArray(events) ? events : []).filter(
      (item) =>
        (!accountId || item?.accountId === accountId) &&
        item?.id !== eventId &&
        item?.date === normalizedDate &&
        !item?.previewTag,
    );
    const sameDaySnapshots = sameDayOtherEvents.filter((item) => item.type === "FULL_SNAPSHOT");
    const sameDayPrevChanges = sameDayOtherEvents.filter(
      (item) =>
        item.type === "HOLDINGS_CHANGE" &&
        extractHoldingIdFromChange(item) === bounds.holdingId &&
        compareTimeline(item, oldEvent) < 0,
    );
    const sameDayNextChanges = sameDayOtherEvents.filter(
      (item) =>
        item.type === "HOLDINGS_CHANGE" &&
        extractHoldingIdFromChange(item) === bounds.holdingId &&
        compareTimeline(item, oldEvent) > 0,
    );

    const floorMs = Math.max(
      0,
      ...sameDaySnapshots.map((item) => new Date(item.timestamp || 0).getTime() + 1000),
      ...sameDayPrevChanges.map((item) => new Date(item.timestamp || 0).getTime() + 1000),
    );
    const ceilCandidates = sameDayNextChanges
      .map((item) => new Date(item.timestamp || 0).getTime() - 1000)
      .filter((ms) => Number.isFinite(ms) && ms > 0);
    const ceilMs = ceilCandidates.length > 0 ? Math.min(...ceilCandidates) : Number.POSITIVE_INFINITY;

    let chosenMs = new Date(nextTimestamp).getTime();
    if (floorMs > 0 && chosenMs < floorMs) chosenMs = floorMs;
    if (Number.isFinite(ceilMs) && chosenMs > ceilMs) {
      chosenMs = floorMs > 0 && floorMs <= ceilMs ? Math.floor((floorMs + ceilMs) / 2) : ceilMs;
    }
    nextTimestamp = new Date(chosenMs).toISOString();
  }

  const nextCashFlowType = normalizeCashFlowType(newCashFlowType ?? oldEvent?.payload?.cashFlowType);
  const nextNote = newNote === undefined ? oldEvent?.payload?.note || "" : String(newNote || "").trim();

  const oldTsMs = new Date(oldTimestamp || `${oldDate}T00:00:00Z`).getTime();
  const newTsMs = new Date(nextTimestamp || `${normalizedDate}T00:00:00Z`).getTime();
  let patchedSnapshotCount = 0;

  const nextEvents = (Array.isArray(events) ? events : []).map((rawItem) => {
    const item = cloneValue(rawItem);
    if (accountId && item?.accountId !== accountId) return item;

    if (item?.id === eventId) {
      item.date = normalizedDate;
      item.timestamp = nextTimestamp;
      item.payload = {
        ...(item.payload || {}),
        cashFlowType: nextCashFlowType,
        ...(nextNote ? { note: nextNote } : {}),
      };
      if (!nextNote && "note" in item.payload) {
        delete item.payload.note;
      }
      return item;
    }

    if (dateChanged && item?.type === "FULL_SNAPSHOT" && !item?.previewTag) {
      const snapMs = new Date(item.timestamp || `${item.date}T00:00:00Z`).getTime();
      if (newTsMs < oldTsMs && snapMs > newTsMs && snapMs <= oldTsMs) {
        // Event moved EARLIER past this snapshot -> snapshot now reflects AFTER state
        item.payload = {
          ...(item.payload || {}),
          holdings: patchHoldingInSnapshotHoldings(item?.payload?.holdings, oldEvent, "apply"),
        };
        patchedSnapshotCount += 1;
      } else if (newTsMs > oldTsMs && snapMs >= oldTsMs && snapMs < newTsMs) {
        // Event moved LATER past this snapshot -> snapshot now reflects BEFORE state
        item.payload = {
          ...(item.payload || {}),
          holdings: patchHoldingInSnapshotHoldings(item?.payload?.holdings, oldEvent, "revert"),
        };
        patchedSnapshotCount += 1;
      }
    }

    return item;
  });

  return {
    ok: true,
    nextEvents,
    patchedSnapshotCount,
    oldDate,
    newDate: normalizedDate,
    cashFlowType: nextCashFlowType,
  };
}

export function reconstructHoldingUnitsAtDate(events = [], account = null, holdingId = "", targetDate = "") {
  const accountId = account?.id || "";
  const id = String(holdingId || "").trim();
  const accountEvents = (Array.isArray(events) ? events : [])
    .filter((item) => (!accountId || item?.accountId === accountId) && item?.date && !item?.previewTag)
    .sort(compareTimeline);

  const liveHolding = (Array.isArray(account?.holdings) ? account.holdings : []).find((h) => h?.id === id) || null;
  const relevant = isValidDateKey(targetDate) ? accountEvents.filter((item) => item.date <= targetDate) : accountEvents;

  const baseline = [...relevant].reverse().find((item) => item.type === "FULL_SNAPSHOT") || null;
  if (!baseline) {
    return parseNumberSafe(liveHolding?.units) ?? 0;
  }

  const baseHolding = (Array.isArray(baseline?.payload?.holdings) ? baseline.payload.holdings : []).find((h) => h?.id === id) || null;
  let units = parseNumberSafe(baseHolding?.units) ?? 0;

  relevant
    .filter((item) => item.type === "HOLDINGS_CHANGE" && compareTimeline(item, baseline) > 0 && extractHoldingIdFromChange(item) === id)
    .forEach((event) => {
      const action = String(event?.payload?.action || "").trim().toUpperCase();
      if (action === "ADD" || action === "RESTORE") {
        units = parseNumberSafe(event?.payload?.holding?.units) ?? units;
      } else if (action === "DELETE") {
        units = 0;
      } else if (action === "UPDATE" && "units" in (event?.payload?.after || {})) {
        units = parseNumberSafe(event.payload.after.units) ?? units;
      }
    });

  return units;
}

export function planInsertHoldingChangeEvent(
  events = [],
  account = null,
  { date, holdingId, afterUnits, cashFlowType = "external", note = "", todayDate = null } = {},
) {
  const accountId = account?.id || "";
  const id = String(holdingId || "").trim();
  const normalizedDate = String(date || "").trim();
  const parsedAfter = parseNumberSafe(afterUnits);

  if (!accountId || !id) {
    return { ok: false, reason: "请选择要补录的持仓基金" };
  }
  if (!isValidDateKey(normalizedDate)) {
    return { ok: false, reason: "请选择有效的变动日期" };
  }
  if (isValidDateKey(todayDate) && normalizedDate > todayDate) {
    return { ok: false, reason: `变动日期不能晚于今天（${todayDate}）` };
  }
  if (!Number.isFinite(parsedAfter) || parsedAfter < 0) {
    return { ok: false, reason: "请输入有效的变动后份额（不小于 0）" };
  }

  const accountEvents = (Array.isArray(events) ? events : [])
    .filter((item) => item?.accountId === accountId && item?.date && !item?.previewTag)
    .sort(compareTimeline);

  const fullSnapshots = accountEvents.filter((item) => item.type === "FULL_SNAPSHOT");
  const earliestSnapshotDate = fullSnapshots[0]?.date || null;
  if (earliestSnapshotDate && normalizedDate < earliestSnapshotDate) {
    return { ok: false, reason: `补录日期不能早于账户最早基线快照日期（${earliestSnapshotDate}）` };
  }

  const sameHoldingChanges = accountEvents.filter(
    (item) =>
      item.type === "HOLDINGS_CHANGE" &&
      isEditableHoldingChangeAction(item?.payload?.action) &&
      extractHoldingIdFromChange(item) === id,
  );
  const latestChange = sameHoldingChanges[sameHoldingChanges.length - 1] || null;
  if (latestChange && normalizedDate < latestChange.date) {
    return {
      ok: false,
      reason: `该基金在 ${latestChange.date} 已有更新的变动记录，补录日期不能早于 ${latestChange.date}（如需调整旧记录请直接点击该条记录的“编辑”）`,
    };
  }

  const beforeUnits = reconstructHoldingUnitsAtDate(events, account, id, normalizedDate);
  if (Math.abs(parsedAfter - beforeUnits) <= 1e-8) {
    return { ok: false, reason: "变动后份额与变动前一致，无需补录" };
  }

  const sameDayFloor = Math.max(
    0,
    ...accountEvents
      .filter((item) => item.date === normalizedDate && (item.type === "FULL_SNAPSHOT" || extractHoldingIdFromChange(item) === id))
      .map((item) => new Date(item.timestamp || 0).getTime() + 1000),
  );
  let chosenMs = new Date(buildTimestampForDate(normalizedDate, null, 15, 0)).getTime();
  if (sameDayFloor > 0 && chosenMs < sameDayFloor) {
    chosenMs = sameDayFloor;
  }
  const timestamp = new Date(chosenMs).toISOString();
  const normalizedFlowType = normalizeCashFlowType(cashFlowType);
  const trimmedNote = String(note || "").trim();

  const createdEvent = {
    type: "HOLDINGS_CHANGE",
    accountId,
    date: normalizedDate,
    timestamp,
    payload: {
      action: "UPDATE",
      holdingId: id,
      before: { units: beforeUnits },
      after: { units: parsedAfter },
      cashFlowType: normalizedFlowType,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    },
  };

  let patchedSnapshotCount = 0;
  const nextEvents = (Array.isArray(events) ? events : []).map((rawItem) => {
    const item = cloneValue(rawItem);
    if (item?.accountId !== accountId || item?.type !== "FULL_SNAPSHOT" || item?.previewTag) return item;
    const snapMs = new Date(item.timestamp || `${item.date}T00:00:00Z`).getTime();
    if (snapMs > chosenMs) {
      item.payload = {
        ...(item.payload || {}),
        holdings: patchHoldingInSnapshotHoldings(item?.payload?.holdings, createdEvent, "apply"),
      };
      patchedSnapshotCount += 1;
    }
    return item;
  });
  nextEvents.push(createdEvent);

  return {
    ok: true,
    nextEvents,
    createdEvent,
    beforeUnits,
    afterUnits: parsedAfter,
    cashFlowType: normalizedFlowType,
    patchedSnapshotCount,
  };
}

export function planUpsertCashDividendEvent(
  events = [],
  account = null,
  { eventId = null, date, holdingId, amount, currency = "CNY", note = "", todayDate = null } = {},
) {
  const accountId = account?.id || "";
  const id = String(holdingId || "").trim();
  const normalizedDate = String(date || "").trim();
  const parsedAmount = parseNumberSafe(amount);
  const normalizedCurrency = String(currency || "CNY").trim().toUpperCase() || "CNY";
  const trimmedNote = String(note || "").trim();

  if (!accountId || !id) {
    return { ok: false, reason: "请选择分红对应的持仓基金" };
  }
  if (!isValidDateKey(normalizedDate)) {
    return { ok: false, reason: "请选择有效的除息日（YYYY-MM-DD）" };
  }
  if (isValidDateKey(todayDate) && normalizedDate > todayDate) {
    return { ok: false, reason: `除息日不能晚于今天（${todayDate}）` };
  }
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return { ok: false, reason: "请输入大于 0 的现金分红金额" };
  }

  const liveHolding = (Array.isArray(account?.holdings) ? account.holdings : []).find((h) => h?.id === id) || null;
  const timestamp = buildTimestampForDate(normalizedDate, null, 15, 0);

  if (eventId !== null && eventId !== undefined) {
    let found = false;
    const nextEvents = (Array.isArray(events) ? events : []).map((rawItem) => {
      const item = cloneValue(rawItem);
      if (item?.accountId !== accountId || item?.id !== eventId || item?.type !== "CASH_DIVIDEND") {
        return item;
      }
      found = true;
      item.date = normalizedDate;
      item.timestamp = timestamp;
      item.payload = {
        ...(item.payload || {}),
        holdingId: id,
        code: String(liveHolding?.code || item?.payload?.code || "").trim(),
        name: String(liveHolding?.name || item?.payload?.name || "").trim(),
        assetClass: String(liveHolding?.assetClass || item?.payload?.assetClass || "stock").trim(),
        groupName: String(liveHolding?.groupName || item?.payload?.groupName || "未分组").trim(),
        amount: parsedAmount,
        currency: normalizedCurrency,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };
      if (!trimmedNote && "note" in item.payload) {
        delete item.payload.note;
      }
      return item;
    });
    if (!found) {
      return { ok: false, reason: "找不到要编辑的现金分红记录" };
    }
    return {
      ok: true,
      mode: "edit",
      nextEvents,
      date: normalizedDate,
      amount: parsedAmount,
      currency: normalizedCurrency,
    };
  }

  const createdEvent = {
    type: "CASH_DIVIDEND",
    accountId,
    date: normalizedDate,
    timestamp,
    payload: {
      holdingId: id,
      code: String(liveHolding?.code || "").trim(),
      name: String(liveHolding?.name || "").trim(),
      assetClass: String(liveHolding?.assetClass || "stock").trim(),
      groupName: String(liveHolding?.groupName || "未分组").trim(),
      amount: parsedAmount,
      currency: normalizedCurrency,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    },
  };

  const nextEvents = (Array.isArray(events) ? events : []).map((item) => cloneValue(item));
  nextEvents.push(createdEvent);

  return {
    ok: true,
    mode: "add",
    nextEvents,
    createdEvent,
    date: normalizedDate,
    amount: parsedAmount,
    currency: normalizedCurrency,
  };
}

export function planDeleteCashDividendEvent(events = [], accountId = "", eventId = null) {
  const normalizedAccountId = String(accountId || "").trim();
  if (!normalizedAccountId || eventId === null || eventId === undefined) {
    return { ok: false, reason: "找不到要删除的现金分红记录" };
  }
  const list = Array.isArray(events) ? events : [];
  const target = list.find(
    (item) => item?.accountId === normalizedAccountId && item?.id === eventId && item?.type === "CASH_DIVIDEND",
  );
  if (!target) {
    return { ok: false, reason: "找不到要删除的现金分红记录" };
  }
  const nextEvents = list
    .filter((item) => !(item?.accountId === normalizedAccountId && item?.id === eventId && item?.type === "CASH_DIVIDEND"))
    .map((item) => cloneValue(item));
  return {
    ok: true,
    nextEvents,
    deletedEvent: cloneValue(target),
  };
}
