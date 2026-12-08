import assert from "node:assert/strict";
import {
  buildBatchImportPlan,
  formatAccountAsBatchText,
  parseBatchImportText,
} from "./lib/batch-import.js";

// 1. Parse key-value pipe format, comments, headers, thousands separators
{
  const text = `
# 稳钱账户调仓更新 2026-12-08
代码 | 份额 | 目标 | 名称
003156 | 份额=123,456.78 | 名称=招商招悦纯债A
007169 | 份额=88888.88 | 目标=13% | 成本=1.0823
011649 | 份额=0 | 目标=0% | 操作=归档
018999 | 份额=50000 | 成本=1.2345 | 目标=3% | 大类=股票 | 分组=权益增强 | 名称=博道远航混合A
009510 | 目标=12.5%
  `;
  const { entries, errors } = parseBatchImportText(text);
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].code, "003156");
  assert.equal(entries[0].units, 123456.78);
  assert.equal(entries[0].name, "招商招悦纯债A");
  assert.equal(entries[1].targetShare, 0.13);
  assert.equal(entries[1].cost, 1.0823);
  assert.equal(entries[2].action, "archive");
  assert.equal(entries[2].units, 0);
  assert.equal(entries[2].targetShare, 0);
  assert.equal(entries[3].assetClass, "stock");
  assert.equal(entries[3].groupName, "权益增强");
  assert.equal(entries[4].units, undefined);
  assert.equal(entries[4].targetShare, 0.125);
}

// 2. Parse shorthand positional formats (pipe, name-before-units, CSV, TSV)
{
  const text = [
    "003156 | 15000.5",
    "007169 | 易方达1-3国开A | 20000 | 14%",
    "009510, 30000, 1.05, 13%",
    "003949\t40000\t10%",
  ].join("\n");
  const { entries, errors } = parseBatchImportText(text);
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].units, 15000.5);
  assert.equal(entries[1].name, "易方达1-3国开A");
  assert.equal(entries[1].units, 20000);
  assert.equal(entries[1].targetShare, 0.14);
  assert.equal(entries[2].units, 30000);
  assert.equal(entries[2].cost, 1.05);
  assert.equal(entries[2].targetShare, 0.13);
  assert.equal(entries[3].units, 40000);
  assert.equal(entries[3].targetShare, 0.1);
}

// 3. Error detection (bad code, negative units, duplicate code, missing mutation)
{
  const text = [
    "12345 | 100",
    "003156 | 份额=-5",
    "007169 | 份额=100",
    "007169 | 份额=200",
    "009510 | 名称=只有名称没有变更",
  ].join("\n");
  const { errors } = parseBatchImportText(text);
  assert.equal(errors.length, 4);
}

// 4. Plan diff generation & round-trip formatting
{
  const account = {
    name: "IC准备金",
    holdings: [
      { id: "h1", code: "003156", name: "招商招悦纯债A", units: 10000, cost: 1.1, assetClass: "bond", groupName: "固定收益", deleted: false },
      { id: "h2", code: "011649", name: "易方达逆向投资A", units: 5000, cost: 1.5, assetClass: "stock", groupName: "权益增强", deleted: false },
      { id: "h3", code: "007169", name: "易方达中债1-3年国开行A", units: 20000, cost: null, assetClass: "bond", groupName: "固定收益", deleted: false },
    ],
    settings: {
      fundTargets: {
        h1: 0.14,
        h2: 0.03,
        h3: 0.13,
      },
    },
  };

  const exported = formatAccountAsBatchText(account);
  const roundTrip = parseBatchImportText(exported);
  assert.deepEqual(roundTrip.errors, []);
  const noopPlan = buildBatchImportPlan(account, roundTrip.entries);
  assert.equal(noopPlan.stats.noop, 3);
  assert.equal(noopPlan.stats.update, 0);

  const patch = parseBatchImportText([
    "003156 | 份额=12500.5 | 目标=15%",
    "011649 | 份额=0",
    "007169 | 份额=20000",
    "018999 | 份额=6000 | 目标=3% | 大类=股票 | 分组=权益增强 | 名称=博道远航混合A",
  ].join("\n"));
  assert.deepEqual(patch.errors, []);

  // Without archiveZeroUnits: 011649 is update (units -> 0)
  const planKeepZero = buildBatchImportPlan(account, patch.entries, { archiveZeroUnits: false });
  assert.equal(planKeepZero.stats.update, 2);
  assert.equal(planKeepZero.stats.add, 1);
  assert.equal(planKeepZero.stats.archive, 0);
  assert.equal(planKeepZero.stats.noop, 1);

  // With archiveZeroUnits: 011649 becomes archive
  const planArchiveZero = buildBatchImportPlan(account, patch.entries, { archiveZeroUnits: true });
  assert.equal(planArchiveZero.stats.update, 1);
  assert.equal(planArchiveZero.stats.add, 1);
  assert.equal(planArchiveZero.stats.archive, 1);
  assert.equal(planArchiveZero.stats.noop, 1);
}

console.log("batch-import.test.mjs: all assertions passed");
