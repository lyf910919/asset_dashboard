import assert from "node:assert/strict";
import { buildHistoryTimelineRows, extractHoldingChangesByDate, summarizeChangeRecords } from "./lib/history-log.js";

const account = {
  id: "acc-1",
  name: "海外长钱",
  holdings: [
    { id: "h1", code: "018738", name: "", units: 12000 },
    { id: "h2", code: "040046", name: "华安纳斯达克100ETF联接(QDII)A", units: 2000, deleted: true },
  ],
};

const fundNames = {
  "018738": "博时标普500ETF联接E(人民币)",
  "040046": "华安纳斯达克100ETF联接(QDII)A",
};

const events = [
  {
    type: "FULL_SNAPSHOT",
    accountId: "acc-1",
    date: "2026-11-01",
    timestamp: "2026-11-01T07:00:00.000Z",
    payload: {
      holdings: [{ id: "h1", code: "018738", name: "博时标普500ETF联接E", units: 10000 }],
    },
  },
  {
    type: "PRICE_SNAPSHOT",
    accountId: "acc-1",
    date: "2026-11-30",
    timestamp: "2026-11-30T08:30:00.000Z",
    payload: { prices: { "018738": { price: 5.3 } } },
  },
  {
    type: "HOLDINGS_CHANGE",
    accountId: "acc-1",
    date: "2026-12-03",
    timestamp: "2026-12-03T07:15:00.000Z",
    payload: {
      action: "UPDATE",
      holdingId: "h1",
      before: { units: 10000 },
      after: { units: 12000 },
    },
  },
  {
    // Cosmetic change only (sortOrder) should NOT show as a share/flow change
    type: "HOLDINGS_CHANGE",
    accountId: "acc-1",
    date: "2026-12-04",
    timestamp: "2026-12-04T07:00:00.000Z",
    payload: {
      action: "UPDATE",
      holdingId: "h1",
      before: { sortOrder: 1 },
      after: { sortOrder: 2 },
    },
  },
  {
    type: "HOLDINGS_CHANGE",
    accountId: "acc-1",
    date: "2026-12-05",
    timestamp: "2026-12-05T09:00:00.000Z",
    payload: {
      action: "DELETE",
      holdingId: "h2",
      holding: { id: "h2", code: "040046", name: "华安纳斯达克100ETF联接A", units: 2000 },
    },
  },
  {
    type: "ACCOUNT_CASH_FLOW",
    accountId: "acc-1",
    date: "2026-10-15",
    timestamp: "2026-10-15T07:00:00.000Z",
    payload: { amount: 10000, currency: "CNY", sourceLabel: "有知有行长钱总账" },
  },
  {
    type: "ACCOUNT_VALUE_SNAPSHOT",
    accountId: "acc-1",
    date: "2026-10-15",
    timestamp: "2026-10-15T07:01:00.000Z",
    payload: { totalAsset: 410000, currency: "CNY", sourceLabel: "有知有行长钱总账" },
  },
];

const dailyNavRows = [
  { accountId: "acc-1", date: "2026-11-30", totalAsset: 414122.43, holdingCount: 1, displayCurrency: "CNY", timestamp: "2026-11-30T08:30:00.000Z" },
];

// 1. extractHoldingChangesByDate (full fund name without fund code + structured units & amount)
const livePrices = {
  "018738": { price: 5.3, currency: "CNY" },
  "040046": { price: 7.5, currency: "CNY" },
};
const changesMap = extractHoldingChangesByDate(account, events, { fundNames, livePrices, displayCurrency: "CNY" });
assert.equal(changesMap.has("2026-12-04"), false, "cosmetic sortOrder update should be ignored");
assert.equal(changesMap.get("2026-12-03").length, 1);
const dec3 = changesMap.get("2026-12-03")[0];
assert.equal(dec3.label, "博时标普500ETF联接E(人民币)");
assert.doesNotMatch(dec3.label, /018738/);
assert.equal(dec3.beforeUnitsText, "10,000");
assert.equal(dec3.afterUnitsText, "12,000");
assert.equal(dec3.changeAmount, 10600);
assert.equal(dec3.changeAmountText, "+¥10,600.00");
assert.match(dec3.summary, /10,000 → 12,000 \(\+2,000\)/);

const dec5 = changesMap.get("2026-12-05")[0];
assert.equal(dec5.label, "华安纳斯达克100ETF联接(QDII)A");
assert.doesNotMatch(dec5.label, /040046/);
assert.equal(dec5.beforeUnitsText, "2,000");
assert.equal(dec5.afterUnitsText, "0");
assert.equal(dec5.changeAmount, -15000);
assert.equal(dec5.changeAmountText, "-¥15,000.00");
assert.match(dec5.summary, /移入归档/);
assert.match(changesMap.get("2026-10-15")[0].summary, /净转入 \+¥10,000\.00/);

// Summary helper across multiple rows
const summary = summarizeChangeRecords([dec3, dec5], "CNY");
assert.equal(summary.totalCount, 2);
assert.equal(summary.totalAmount, -4400);
assert.equal(summary.totalAmountText, "-¥4,400.00");

// 2. buildHistoryTimelineRows
const allTimeline = buildHistoryTimelineRows({ account, events, dailyNavRows, filter: "all", fundNames, livePrices });
assert.deepEqual(
  allTimeline.rows.map((r) => r.date),
  ["2026-12-05", "2026-12-03", "2026-11-30", "2026-10-15"],
);
assert.deepEqual(allTimeline.counts, { all: 4, changes: 3, snapshots: 2 });

const changesOnly = buildHistoryTimelineRows({ account, events, dailyNavRows, filter: "changes" });
assert.deepEqual(
  changesOnly.rows.map((r) => r.date),
  ["2026-12-05", "2026-12-03", "2026-10-15"],
);

const snapshotsOnly = buildHistoryTimelineRows({ account, events, dailyNavRows, filter: "snapshots" });
assert.deepEqual(
  snapshotsOnly.rows.map((r) => r.date),
  ["2026-11-30", "2026-10-15"],
);
assert.match(snapshotsOnly.rows[0].snapshotSummary, /414,122\.43/);

console.log("history-log.test.mjs: all assertions passed");
