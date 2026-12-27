import assert from "node:assert/strict";
import {
  collectAccountFundCodes,
  computeEditHoldingChangeBounds,
  mergeBackfillCoverageMeta,
  planDeleteCashDividendEvent,
  planEditHoldingChangeEvent,
  planHistoricalBackfill,
  planInsertHoldingChangeEvent,
  planUpsertCashDividendEvent,
} from "./lib/history-edit.js";
import { computePerformanceReport } from "./lib/performance.js";

const accountId = "acc-1";
const baseHolding = {
  id: "h-1",
  name: "沪深300ETF易方达",
  code: "510310",
  units: 1000,
  assetClass: "stock",
  groupName: "A股",
  sortOrder: 1,
};

// 1. Backfill planner: uncovered -> covered -> rolling window -> new fund -> force
{
  const plan1 = planHistoricalBackfill({
    codes: ["510310", "018738"],
    needsFx: true,
    rangeStart: "2026-01-01",
    rangeEnd: "2026-12-21",
    todayDate: "2026-12-21",
    coverageMeta: null,
  });
  assert.equal(plan1.fundTasks.length, 2);
  assert.equal(plan1.skippedCodes.length, 0);
  assert.ok(plan1.fxTask);
  assert.equal(plan1.totalTasks, 3);

  const meta1 = mergeBackfillCoverageMeta(null, {
    fundResults: [
      { ok: true, code: "510310", coveredStart: "2026-01-01", coveredEnd: "2026-12-21", latestNavDate: "2026-12-18", rowCount: 240 },
      { ok: true, code: "018738", coveredStart: "2026-01-01", coveredEnd: "2026-12-21", latestNavDate: "2026-12-18", rowCount: 240 },
    ],
    fxResult: { ok: true, coveredStart: "2026-01-01", coveredEnd: "2026-12-21", latestFxDate: "2026-12-18" },
    rangeStart: "2026-01-01",
    rangeEnd: "2026-12-21",
  });

  // Historical closed range (older than rolling window): 0 tasks!
  const planOldRange = planHistoricalBackfill({
    codes: ["510310", "018738"],
    needsFx: true,
    rangeStart: "2026-03-01",
    rangeEnd: "2026-09-30",
    todayDate: "2026-12-21",
    coverageMeta: meta1,
  });
  assert.equal(planOldRange.totalTasks, 0);
  assert.deepEqual(planOldRange.skippedCodes, ["510310", "018738"]);

  // Range reaching today: only rolling window (2026-12-14..2026-12-21) is refetched for QDII lag!
  const planRecent = planHistoricalBackfill({
    codes: ["510310", "018738", "005827"], // 005827 is newly added!
    needsFx: false,
    rangeStart: "2026-06-01",
    rangeEnd: "2026-12-21",
    todayDate: "2026-12-21",
    coverageMeta: meta1,
  });
  assert.equal(planRecent.fundTasks.length, 3);
  const existingTask = planRecent.fundTasks.find((t) => t.code === "510310");
  const newFundTask = planRecent.fundTasks.find((t) => t.code === "005827");
  assert.equal(existingTask.fetchStart, "2026-12-14");
  assert.equal(existingTask.fetchEnd, "2026-12-21");
  assert.equal(newFundTask.fetchStart, "2026-06-01");
  assert.equal(newFundTask.fetchEnd, "2026-12-21");

  // Force refetch on old range fetches full span
  const planForce = planHistoricalBackfill({
    codes: ["510310"],
    needsFx: false,
    rangeStart: "2026-03-01",
    rangeEnd: "2026-09-30",
    todayDate: "2026-12-21",
    coverageMeta: meta1,
    force: true,
  });
  assert.equal(planForce.fundTasks.length, 1);
  assert.equal(planForce.fundTasks[0].fetchStart, "2026-03-01");
  assert.equal(planForce.fundTasks[0].fetchEnd, "2026-09-30");
}

// 2. Edit holding change date crossing a 30-day FULL_SNAPSHOT + order validation
{
  const events = [
    {
      id: 1,
      type: "FULL_SNAPSHOT",
      accountId,
      date: "2026-11-01",
      timestamp: "2026-11-01T00:00:00.000Z",
      payload: { holdings: [{ ...baseHolding, units: 1000 }], settings: {} },
    },
    {
      id: 2,
      type: "FULL_SNAPSHOT",
      accountId,
      date: "2026-12-01",
      timestamp: "2026-12-01T00:00:00.000Z",
      payload: { holdings: [{ ...baseHolding, units: 1000 }], settings: {} },
    },
    {
      id: 3,
      type: "HOLDINGS_CHANGE",
      accountId,
      date: "2026-12-03",
      timestamp: "2026-12-03T07:00:00.000Z",
      payload: {
        action: "UPDATE",
        holdingId: "h-1",
        before: { units: 1000 },
        after: { units: 1200 },
      },
    },
    {
      id: 4,
      type: "HOLDINGS_CHANGE",
      accountId,
      date: "2026-12-10",
      timestamp: "2026-12-10T07:00:00.000Z",
      payload: {
        action: "UPDATE",
        holdingId: "h-1",
        before: { units: 1200 },
        after: { units: 1500 },
      },
    },
  ];

  // Bounds for event #3: cannot move earlier than 2026-11-01 or later than 2026-12-10
  const bounds = computeEditHoldingChangeBounds(events, accountId, 3, { todayDate: "2026-12-21" });
  assert.equal(bounds.ok, true);
  assert.equal(bounds.minDate, "2026-11-01");
  assert.equal(bounds.maxDate, "2026-12-10");

  // Out-of-order attempt should be rejected
  const badOrder = planEditHoldingChangeEvent(events, accountId, 3, {
    newDate: "2026-12-12",
    todayDate: "2026-12-21",
  });
  assert.equal(badOrder.ok, false);
  assert.ok(badOrder.reason.includes("2026-12-10"));

  // Move event #3 earlier to 2026-11-20 (crosses 2026-12-01 FULL_SNAPSHOT!)
  const movedEarlier = planEditHoldingChangeEvent(events, accountId, 3, {
    newDate: "2026-11-20",
    newCashFlowType: "dividend_reinvest",
    newNote: "季度分红再投",
    todayDate: "2026-12-21",
  });
  assert.equal(movedEarlier.ok, true);
  assert.equal(movedEarlier.patchedSnapshotCount, 1);

  const dec1Snap = movedEarlier.nextEvents.find((e) => e.id === 2);
  assert.equal(dec1Snap.payload.holdings[0].units, 1200, "12-01 FULL_SNAPSHOT must be updated to 1200");

  const updatedEv3 = movedEarlier.nextEvents.find((e) => e.id === 3);
  assert.equal(updatedEv3.date, "2026-11-20");
  assert.equal(updatedEv3.payload.cashFlowType, "dividend_reinvest");
  assert.equal(updatedEv3.payload.note, "季度分红再投");

  // Verify performance report treats 11-20 dividend_reinvest as 0 cash flow!
  const histNav = [
    { code: "510310", date: "2026-11-19", nav: 1.2 },
    { code: "510310", date: "2026-11-20", nav: 1.0 }, // ex-dividend drop from 1.2 to 1.0, units 1000->1200 => value stays 1200!
    { code: "510310", date: "2026-12-02", nav: 1.05 }, // value = 1200 * 1.05 = 1260 (because 12-01 snapshot was patched!)
  ];
  const perf = computePerformanceReport({
    accountId,
    events: movedEarlier.nextEvents,
    historicalNav: histNav,
    rangeStart: "2026-11-19",
    rangeEnd: "2026-12-02",
    scope: { type: "portfolio" },
    displayCurrencyCode: "CNY",
  });
  assert.equal(perf.ok, true);
  assert.equal(perf.summary.netCashFlow, 0);
  assert.ok(Math.abs(perf.summary.totalPnl - 60) < 1e-9, `Expected +60 PnL, got ${perf.summary.totalPnl}`);
  assert.ok(Math.abs(perf.summary.totalReturn - 0.05) < 1e-9, `Expected +5% return, got ${perf.summary.totalReturn}`);

  // Move event #3 back later to 2026-12-05 (crosses 12-01 snapshot forward -> reverts 12-01 snapshot back to 1000!)
  const movedLater = planEditHoldingChangeEvent(movedEarlier.nextEvents, accountId, 3, {
    newDate: "2026-12-05",
    todayDate: "2026-12-21",
  });
  assert.equal(movedLater.ok, true);
  assert.equal(movedLater.patchedSnapshotCount, 1);
  assert.equal(movedLater.nextEvents.find((e) => e.id === 2).payload.holdings[0].units, 1000);
}

// 3. Insert missed historical holding change + auto-patch later FULL_SNAPSHOT
{
  const account = {
    id: accountId,
    holdings: [{ ...baseHolding, units: 1000 }],
  };
  const events = [
    {
      id: 10,
      type: "FULL_SNAPSHOT",
      accountId,
      date: "2026-11-01",
      timestamp: "2026-11-01T00:00:00.000Z",
      payload: { holdings: [{ ...baseHolding, units: 1000 }], settings: {} },
    },
    {
      id: 11,
      type: "FULL_SNAPSHOT",
      accountId,
      date: "2026-12-01",
      timestamp: "2026-12-01T00:00:00.000Z",
      payload: { holdings: [{ ...baseHolding, units: 1000 }], settings: {} },
    },
  ];

  const inserted = planInsertHoldingChangeEvent(events, account, {
    date: "2026-11-15",
    holdingId: "h-1",
    afterUnits: 1050,
    cashFlowType: "dividend_reinvest",
    note: "补录分红再投",
    todayDate: "2026-12-21",
  });
  assert.equal(inserted.ok, true);
  assert.equal(inserted.beforeUnits, 1000);
  assert.equal(inserted.afterUnits, 1050);
  assert.equal(inserted.patchedSnapshotCount, 1);
  assert.equal(inserted.nextEvents.find((e) => e.id === 11).payload.holdings[0].units, 1050);
  assert.equal(inserted.createdEvent.payload.cashFlowType, "dividend_reinvest");

  const collected = collectAccountFundCodes(account, inserted.nextEvents);
  assert.deepEqual(collected.codes, ["510310"]);
  assert.equal(collected.needsFx, false);
}

// 4. Cash dividend (10-20 ex-div ¥3000) + 10-30 reinvest ¥3000 into Fund B -> netCashFlow=0, totalPnl=0, single-fund returns exact!
{
  const divEtf = {
    id: "h-div",
    name: "中证红利ETF",
    code: "515080",
    units: 100000,
    assetClass: "stock",
    groupName: "红利",
    sortOrder: 1,
  };
  const fundB = {
    id: "h-b",
    name: "沪深300ETF",
    code: "510310",
    units: 3000,
    assetClass: "stock",
    groupName: "宽基",
    sortOrder: 2,
  };
  const account = { id: accountId, holdings: [divEtf, fundB] };
  const baseEvents = [
    {
      id: 100,
      type: "FULL_SNAPSHOT",
      accountId,
      date: "2026-10-19",
      timestamp: "2026-10-19T00:00:00.000Z",
      payload: { holdings: [divEtf], settings: {} },
    },
    {
      id: 101,
      type: "HOLDINGS_CHANGE",
      accountId,
      date: "2026-10-30",
      timestamp: "2026-10-30T07:00:00.000Z",
      payload: { action: "ADD", holding: fundB },
    },
  ];
  const histNav = [
    { code: "515080", date: "2026-10-19", nav: 1.0, source: "HISTORICAL_EXCHANGE_CLOSE" },
    { code: "515080", date: "2026-10-20", nav: 0.97, source: "HISTORICAL_EXCHANGE_CLOSE" }, // ex-div drop of ¥3,000!
    { code: "515080", date: "2026-10-30", nav: 0.97, source: "HISTORICAL_EXCHANGE_CLOSE" },
    { code: "510310", date: "2026-10-30", nav: 1.0, source: "HISTORICAL_EXCHANGE_CLOSE" },
  ];

  // Insert CASH_DIVIDEND on 2026-10-20 (even though 10-30 already has a later HOLDINGS_CHANGE!)
  const added = planUpsertCashDividendEvent(baseEvents, account, {
    date: "2026-10-20",
    holdingId: "h-div",
    amount: 3000,
    currency: "CNY",
    note: "10月分红",
    todayDate: "2026-12-27",
  });
  assert.equal(added.ok, true);
  assert.equal(added.mode, "add");
  added.createdEvent.id = 102;

  // Portfolio scope: 10-20 (-3000) + 10-30 (+3000) cancel to 0 netCashFlow, 0 PnL, 0% return!
  const portPerf = computePerformanceReport({
    accountId,
    events: added.nextEvents,
    historicalNav: histNav,
    rangeStart: "2026-10-19",
    rangeEnd: "2026-10-30",
    scope: { type: "portfolio" },
    displayCurrencyCode: "CNY",
  });
  assert.equal(portPerf.ok, true);
  assert.equal(portPerf.summary.netCashFlow, 0);
  assert.equal(portPerf.summary.totalPnl, 0);
  assert.ok(Math.abs(portPerf.summary.totalReturn) < 1e-10);
  assert.equal(portPerf.summary.cashDividendCount, 1);

  // Single-holding scope (中证红利ETF): 97000 - 100000 - (-3000) = 0 PnL, 0% return!
  const divPerf = computePerformanceReport({
    accountId,
    events: added.nextEvents,
    historicalNav: histNav,
    rangeStart: "2026-10-19",
    rangeEnd: "2026-10-30",
    scope: { type: "holding", holdingId: "h-div" },
    displayCurrencyCode: "CNY",
  });
  assert.equal(divPerf.ok, true);
  assert.equal(divPerf.summary.netCashFlow, -3000);
  assert.equal(divPerf.summary.totalPnl, 0);
  assert.ok(Math.abs(divPerf.summary.totalReturn) < 1e-10);

  // Edit CASH_DIVIDEND amount & delete
  const edited = planUpsertCashDividendEvent(added.nextEvents, account, {
    eventId: 102,
    date: "2026-10-20",
    holdingId: "h-div",
    amount: 3200,
    currency: "CNY",
    note: "修正分红金额",
    todayDate: "2026-12-27",
  });
  assert.equal(edited.ok, true);
  assert.equal(edited.nextEvents.find((e) => e.id === 102).payload.amount, 3200);

  const deleted = planDeleteCashDividendEvent(edited.nextEvents, accountId, 102);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.nextEvents.some((e) => e.id === 102), false);
}

console.log("history-edit.test.mjs: all assertions passed");
