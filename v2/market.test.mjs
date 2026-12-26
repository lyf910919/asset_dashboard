import assert from "node:assert/strict";
import {
  chooseLatestNavSnapshot,
  formatTimestampShanghaiYmd,
  getQuoteSourceOrder,
  isLikelyExchangeFundCode,
  isPlaceholderFundName,
  normalizeFrankfurterHistoricalPayload,
  normalizeSinaEstimateResponse,
  parsePingzhongHistoricalSeries,
  parseTencentHistoricalKlinePayload,
} from "./lib/market.js";

assert.equal(isLikelyExchangeFundCode("510300"), true);
assert.equal(isLikelyExchangeFundCode("159919"), true);
assert.equal(isLikelyExchangeFundCode("018738"), false);

assert.deepEqual(getQuoteSourceOrder("NAV", "510300").slice(0, 2), ["EXCHANGE", "NAV"]);
assert.deepEqual(getQuoteSourceOrder("NAV", "018738").slice(0, 2), ["NAV", "OVERSEAS"]);
assert.deepEqual(getQuoteSourceOrder("ESTIMATE", "510300").slice(0, 2), ["EXCHANGE", "ESTIMATE"]);

assert.deepEqual(
  chooseLatestNavSnapshot(
    { nav: 1.01, navDate: "2026-05-10" },
    { nav: 1.02, navDate: "2026-05-11" },
  ),
  { nav: 1.02, navDate: "2026-05-11" },
);
assert.deepEqual(
  chooseLatestNavSnapshot(
    { nav: 1.03, navDate: "2026-05-11" },
    { nav: 1.02, navDate: "2026-05-10" },
  ),
  { nav: 1.03, navDate: "2026-05-11" },
);

assert.deepEqual(
  normalizeSinaEstimateResponse("005827", {
    result: {
      data: {
        worth: "1.5145",
        worth_date: "20260720",
        networth: [
          {
            symbol: "005827",
            pre_nav: "1.5483",
            growthrate: "0.022317596566524",
            pre_date: "2026-07-21",
            min_time: "16:04:00",
          },
        ],
      },
    },
  }),
  {
    name: "005827",
    gsz: 1.5483,
    gszzl: 2.2317596566524,
    dwjz: "1.5145",
    jzrq: "2026-07-20",
    gztime: "2026-07-21 16:04:00",
    sourceLabel: "新浪盘中估值",
  },
);
assert.equal(
  normalizeSinaEstimateResponse("000001", {
    result: { data: { networth: [{ symbol: "005827", pre_nav: "1.5483" }] } },
  }),
  null,
);

assert.equal(isPlaceholderFundName("", "005827"), true);
assert.equal(isPlaceholderFundName("005827", "005827"), true);
assert.equal(isPlaceholderFundName("110011", "005827"), true);
assert.equal(isPlaceholderFundName("易方达蓝筹精选混合", "005827"), false);

// Shanghai timezone conversion for Eastmoney pingzhongdata (2026-12-18 00:00:00 +08:00 === 2026-12-17T16:00:00.000Z)
assert.equal(formatTimestampShanghaiYmd(1797523200000), "2026-12-18");
const parsedSeries = parsePingzhongHistoricalSeries(
  "510310",
  [
    { x: 1797436800000, y: 3.9537 },
    { x: 1797523200000, y: 3.9546 },
  ],
  [[1797523200000, 4.12]],
  "沪深300ETF易方达",
);
assert.deepEqual(parsedSeries, [
  { code: "510310", date: "2026-12-17", nav: 3.9537, navAcc: null, currency: "CNY", source: "HISTORICAL_NAV" },
  { code: "510310", date: "2026-12-18", nav: 3.9546, navAcc: 4.12, currency: "CNY", source: "HISTORICAL_NAV" },
]);

const parsedFx = normalizeFrankfurterHistoricalPayload({
  amount: 1,
  base: "USD",
  start_date: "2026-12-17",
  end_date: "2026-12-18",
  rates: {
    "2026-12-18": { CNY: 6.7038, HKD: 7.8352 },
    "2026-12-17": { CNY: 6.7051, HKD: 7.8334 },
  },
});
assert.equal(parsedFx.latestFxDate, "2026-12-18");
assert.equal(parsedFx.rows.length, 2);
assert.equal(parsedFx.rows[0].date, "2026-12-17");
assert.equal(parsedFx.rows[0].rates.USD, 1);
assert.equal(parsedFx.rows[0].rates.CNY, 6.7051);

const parsedEtfClose = parseTencentHistoricalKlinePayload(
  "510310",
  "sh510310",
  {
    code: 0,
    data: {
      sh510310: {
        day: [
          ["2026-12-10", "3.957", "3.979", "4.020", "3.955", "2043443.000"],
          ["2026-12-11", "3.951", "3.951", "3.962", "3.913", "2311127.000"],
          ["2026-12-18", "3.968", "3.956", "3.981", "3.937", "2784779.000"],
        ],
      },
    },
  },
  { startDate: "2026-12-11", endDate: "2026-12-18", currency: "CNY" },
);
assert.deepEqual(parsedEtfClose, [
  { code: "510310", date: "2026-12-11", nav: 3.951, navAcc: null, currency: "CNY", source: "HISTORICAL_EXCHANGE_CLOSE" },
  { code: "510310", date: "2026-12-18", nav: 3.956, navAcc: null, currency: "CNY", source: "HISTORICAL_EXCHANGE_CLOSE" },
]);

// OTC 519xxx fund returns empty bars -> empty result so caller falls back to Eastmoney NAV
assert.deepEqual(
  parseTencentHistoricalKlinePayload("519674", "sh519674", { code: 0, data: { sh519674: { day: [] } } }),
  [],
);

console.log("market source order regression: ok");
