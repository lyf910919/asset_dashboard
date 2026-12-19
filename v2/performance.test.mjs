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

console.log("performance baseline regression: ok");
