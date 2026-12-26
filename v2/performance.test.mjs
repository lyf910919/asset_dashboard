import assert from "node:assert/strict";
import { computePerformanceReport } from "./lib/performance.js";

const accountId = "account-a";
const holding = {
  id: "holding-1",
  name: "Test Fund",
  code: "510310",
  units: 100,
  assetClass: "stock",
  groupName: "Test",
  sortOrder: 1,
};

const events = [
  {
    type: "FULL_SNAPSHOT",
    accountId,
    date: "2026-04-26",
    timestamp: "2026-04-26T00:00:00.000Z",
    payload: { holdings: [holding], settings: {} },
  },
  {
    type: "PRICE_SNAPSHOT",
    accountId,
    date: "2026-04-26",
    timestamp: "2026-04-26T01:00:00.000Z",
    payload: {
      prices: {
        "510310": { price: 1, navDate: "2026-04-26", currency: "CNY" },
      },
      fx: { USD: 1, CNY: 7 },
    },
  },
  {
    type: "FULL_SNAPSHOT",
    accountId,
    date: "2026-04-27",
    timestamp: "2026-04-27T00:00:00.000Z",
    payload: { holdings: [holding], settings: {} },
  },
  {
    type: "PRICE_SNAPSHOT",
    accountId,
    date: "2026-04-27",
    timestamp: "2026-04-27T01:00:00.000Z",
    payload: {
      prices: {
        "510310": { price: 1.1, navDate: "2026-04-27", currency: "CNY" },
      },
      fx: { USD: 1, CNY: 7 },
    },
  },
];

const report = computePerformanceReport({
  accountId,
  events,
  rangeStart: "2026-04-26",
  rangeEnd: "2026-04-27",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});

assert.equal(report.ok, true);
assert.equal(report.summary.pointCount, 2);
assert.deepEqual(
  report.points.map((point) => point.date),
  ["2026-04-26", "2026-04-27"],
);
assert.equal(report.points[0].dailyPnl, null);
assert.equal(report.points[0].cumulativePnl, 0);
assert.ok(Math.abs(report.points[1].dailyPnl - 10) < 1e-10);
assert.ok(Math.abs(report.points[1].cumulativePnl - 10) < 1e-10);
assert.ok(Math.abs(report.summary.totalPnl - 10) < 1e-10);

const backfillEvents = [
  {
    type: "ACCOUNT_VALUE_SNAPSHOT",
    accountId,
    date: "2024-12-29",
    timestamp: "2024-12-29T07:00:00.000Z",
    payload: { totalAsset: 1000, currency: "CNY", source: "youzhiyouxing-ledger" },
  },
  {
    type: "ACCOUNT_CASH_FLOW",
    accountId,
    date: "2025-01-05",
    timestamp: "2025-01-05T06:00:00.000Z",
    payload: { amount: 100, currency: "CNY", source: "youzhiyouxing-ledger" },
  },
  {
    type: "FULL_SNAPSHOT",
    accountId,
    date: "2025-01-05",
    timestamp: "2025-01-05T07:00:00.000Z",
    previewTag: "qdii-performance-preview-history-meta-v1",
    payload: {
      holdings: [{ ...holding, code: "", manualAmount: 999999, manualAmountCurrency: "CNY" }],
      settings: {},
    },
  },
  {
    type: "ACCOUNT_VALUE_SNAPSHOT",
    accountId,
    date: "2025-01-10",
    timestamp: "2025-01-10T07:00:00.000Z",
    payload: { totalAsset: 1210, currency: "CNY", source: "youzhiyouxing-ledger" },
  },
  {
    type: "FULL_SNAPSHOT",
    accountId,
    date: "2026-04-26",
    timestamp: "2026-04-26T00:00:00.000Z",
    payload: {
      holdings: [{ ...holding, code: "", manualAmount: 1331, manualAmountCurrency: "CNY" }],
      settings: {},
    },
  },
];

const backfillReport = computePerformanceReport({
  accountId,
  events: backfillEvents,
  rangeStart: "2024-12-29",
  rangeEnd: "2026-04-26",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});

assert.equal(backfillReport.ok, true);
assert.deepEqual(
  backfillReport.points.map((point) => point.date),
  ["2024-12-29", "2025-01-10", "2026-04-26"],
);
assert.equal(backfillReport.summary.accountValueSnapshotCount, 2);
assert.equal(backfillReport.summary.accountCashFlowCount, 1);
assert.ok(Math.abs(backfillReport.summary.totalReturn - 0.21) < 1e-10);
assert.ok(Math.abs(backfillReport.summary.totalPnl - 231) < 1e-10);
assert.equal(backfillReport.points[0].dailyPnl, null);
assert.equal(backfillReport.points[0].cumulativePnl, 0);
assert.ok(Math.abs(backfillReport.points[1].dailyPnl - 110) < 1e-10);
assert.ok(Math.abs(backfillReport.points[1].cumulativePnl - 110) < 1e-10);
assert.ok(Math.abs(backfillReport.points[2].dailyPnl - 121) < 1e-10);
assert.ok(Math.abs(backfillReport.points[2].cumulativePnl - 231) < 1e-10);

const slicedWithPreviousReport = computePerformanceReport({
  accountId,
  events: backfillEvents,
  rangeStart: "2025-01-05",
  rangeEnd: "2026-04-26",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(slicedWithPreviousReport.ok, true);
assert.equal(slicedWithPreviousReport.summary.startValue, 1000);
assert.equal(slicedWithPreviousReport.summary.endValue, 1331);
assert.equal(slicedWithPreviousReport.summary.netCashFlow, 100);
assert.ok(Math.abs(slicedWithPreviousReport.summary.totalPnl - 231) < 1e-10);
assert.ok(Math.abs(slicedWithPreviousReport.points[0].dailyPnl - 110) < 1e-10);
assert.ok(Math.abs(slicedWithPreviousReport.points[0].cumulativePnl - 110) < 1e-10);

const slicedOnSnapshotReport = computePerformanceReport({
  accountId,
  events: backfillEvents,
  rangeStart: "2025-01-10",
  rangeEnd: "2026-04-26",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(slicedOnSnapshotReport.ok, true);
assert.equal(slicedOnSnapshotReport.summary.startValue, 1210);
assert.equal(slicedOnSnapshotReport.summary.endValue, 1331);
assert.equal(slicedOnSnapshotReport.summary.netCashFlow, 0);
assert.ok(Math.abs(slicedOnSnapshotReport.summary.totalPnl - 121) < 1e-10);
assert.equal(slicedOnSnapshotReport.points[0].dailyPnl, null);
assert.equal(slicedOnSnapshotReport.points[0].cumulativePnl, 0);
assert.ok(Math.abs(slicedOnSnapshotReport.points[1].dailyPnl - 121) < 1e-10);
assert.ok(Math.abs(slicedOnSnapshotReport.points[1].cumulativePnl - 121) < 1e-10);

const singleDayWithPreviousReport = computePerformanceReport({
  accountId,
  events: backfillEvents,
  rangeStart: "2025-01-11",
  rangeEnd: "2026-04-26",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(singleDayWithPreviousReport.ok, true);
assert.equal(singleDayWithPreviousReport.summary.startValue, 1210);
assert.equal(singleDayWithPreviousReport.summary.endValue, 1331);
assert.equal(singleDayWithPreviousReport.summary.netCashFlow, 0);
assert.ok(Math.abs(singleDayWithPreviousReport.summary.totalPnl - 121) < 1e-10);
assert.ok(Math.abs(singleDayWithPreviousReport.points[0].dailyPnl - 121) < 1e-10);
assert.ok(Math.abs(singleDayWithPreviousReport.points[0].cumulativePnl - 121) < 1e-10);

const outflowLossEvents = [
  {
    type: "ACCOUNT_VALUE_SNAPSHOT",
    accountId,
    date: "2026-05-01",
    timestamp: "2026-05-01T07:00:00.000Z",
    payload: { totalAsset: 1000, currency: "CNY", source: "youzhiyouxing-ledger" },
  },
  {
    type: "ACCOUNT_CASH_FLOW",
    accountId,
    date: "2026-05-02",
    timestamp: "2026-05-02T06:00:00.000Z",
    payload: { amount: -200, currency: "CNY", source: "youzhiyouxing-ledger" },
  },
  {
    type: "ACCOUNT_VALUE_SNAPSHOT",
    accountId,
    date: "2026-05-02",
    timestamp: "2026-05-02T07:00:00.000Z",
    payload: { totalAsset: 750, currency: "CNY", source: "youzhiyouxing-ledger" },
  },
];
const outflowLossReport = computePerformanceReport({
  accountId,
  events: outflowLossEvents,
  rangeStart: "2026-05-01",
  rangeEnd: "2026-05-02",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(outflowLossReport.ok, true);
assert.equal(outflowLossReport.summary.netCashFlow, -200);
assert.ok(Math.abs(outflowLossReport.summary.totalPnl - -50) < 1e-10);
assert.ok(Math.abs(outflowLossReport.points[1].dailyPnl - -50) < 1e-10);
assert.ok(Math.abs(outflowLossReport.points[1].cumulativePnl - -50) < 1e-10);

const sameDayBaselineFlowEvents = [
  {
    type: "FULL_SNAPSHOT",
    accountId,
    date: "2026-06-01",
    timestamp: "2026-06-01T00:00:00.000Z",
    payload: { holdings: [holding], settings: {} },
  },
  {
    type: "PRICE_SNAPSHOT",
    accountId,
    date: "2026-06-01",
    timestamp: "2026-06-01T01:00:00.000Z",
    payload: { prices: { "510310": { price: 1, navDate: "2026-06-01", currency: "CNY" } }, fx: { USD: 1, CNY: 7 } },
  },
  {
    type: "HOLDINGS_CHANGE",
    accountId,
    date: "2026-06-01",
    timestamp: "2026-06-01T02:00:00.000Z",
    payload: {
      action: "UPDATE",
      holdingId: holding.id,
      before: { units: 100 },
      after: { units: 150 },
    },
  },
  {
    type: "PRICE_SNAPSHOT",
    accountId,
    date: "2026-06-02",
    timestamp: "2026-06-02T01:00:00.000Z",
    payload: { prices: { "510310": { price: 1.1, navDate: "2026-06-02", currency: "CNY" } }, fx: { USD: 1, CNY: 7 } },
  },
];
const sameDayBaselineFlowReport = computePerformanceReport({
  accountId,
  events: sameDayBaselineFlowEvents,
  rangeStart: "2026-06-01",
  rangeEnd: "2026-06-02",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(sameDayBaselineFlowReport.ok, true);
assert.equal(sameDayBaselineFlowReport.summary.startValue, 150);
assert.ok(Math.abs(sameDayBaselineFlowReport.summary.endValue - 165) < 1e-10);
assert.equal(sameDayBaselineFlowReport.summary.netCashFlow, 0);
assert.ok(Math.abs(sameDayBaselineFlowReport.summary.totalPnl - 15) < 1e-10);
assert.ok(Math.abs(sameDayBaselineFlowReport.points[1].dailyPnl - 15) < 1e-10);
assert.ok(Math.abs(sameDayBaselineFlowReport.points[1].cumulativePnl - 15) < 1e-10);

// Official historical NAV + weekend pure PRICE_SNAPSHOT suppression + ESTIMATE preference
const estimateAndWeekendEvents = [
  {
    type: "FULL_SNAPSHOT",
    accountId,
    date: "2026-12-17",
    timestamp: "2026-12-17T00:00:00.000Z",
    payload: { holdings: [holding], settings: {} },
  },
  {
    type: "PRICE_SNAPSHOT",
    accountId,
    date: "2026-12-18", // Friday intraday ESTIMATE (price=1.08, nav=1.00)
    timestamp: "2026-12-18T06:00:00.000Z",
    payload: {
      prices: {
        "510310": { price: 1.08, nav: 1.0, navDate: "2026-12-17", source: "ESTIMATE", currency: "CNY" },
      },
      fx: { USD: 1, CNY: 7 },
    },
  },
  {
    type: "PRICE_SNAPSHOT",
    accountId,
    date: "2026-12-19", // Saturday refresh with Friday official NAV (1.05)
    timestamp: "2026-12-19T06:00:00.000Z",
    payload: {
      prices: {
        "510310": { price: 1.05, nav: 1.05, navDate: "2026-12-18", source: "NAV", currency: "CNY" },
      },
      fx: { USD: 1, CNY: 7 },
    },
  },
];

// With historicalNav cache: Friday uses official 1.05, Saturday pure weekend refresh is filtered out!
const cleanReport = computePerformanceReport({
  accountId,
  events: estimateAndWeekendEvents,
  historicalNav: [
    { code: "510310", date: "2026-12-17", nav: 1.0, currency: "CNY", source: "HISTORICAL_EXCHANGE_CLOSE" },
    { code: "510310", date: "2026-12-18", nav: 1.05, currency: "CNY", source: "HISTORICAL_EXCHANGE_CLOSE" },
  ],
  todayDate: "2026-12-21",
  preferLiveToday: false,
  rangeStart: "2026-12-17",
  rangeEnd: "2026-12-19",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(cleanReport.ok, true);
assert.deepEqual(
  cleanReport.points.map((p) => p.date),
  ["2026-12-17", "2026-12-18"],
  "Weekend pure PRICE_SNAPSHOT should be suppressed when historicalNav exists",
);
assert.ok(Math.abs(cleanReport.summary.totalPnl - 5) < 1e-10);
assert.equal(cleanReport.summary.historicalNavPointCount, 2);

// Historical ESTIMATE day (without historicalNav) prefers saved nav (1.0) over intraday estimate (1.08)
const noEstimatePollution = computePerformanceReport({
  accountId,
  events: estimateAndWeekendEvents.slice(0, 2),
  todayDate: "2026-12-21",
  preferLiveToday: true,
  rangeStart: "2026-12-17",
  rangeEnd: "2026-12-18",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(noEstimatePollution.ok, true);
assert.equal(noEstimatePollution.points[0].marketValue, 100);

// Live today with preferLiveToday=true DOES allow estimate price on todayDate
const liveTodayEstimate = computePerformanceReport({
  accountId,
  events: estimateAndWeekendEvents.slice(0, 2),
  todayDate: "2026-12-18",
  preferLiveToday: true,
  rangeStart: "2026-12-17",
  rangeEnd: "2026-12-18",
  scope: { type: "portfolio" },
  displayCurrencyCode: "CNY",
});
assert.equal(liveTodayEstimate.ok, true);
assert.equal(liveTodayEstimate.points[0].marketValue, 108);

console.log("performance baseline regression: ok");
