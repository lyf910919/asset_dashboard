const ASSET_CLASS_ALIASES = {
  stock: "stock",
  equity: "stock",
  股票: "stock",
  权益: "stock",
  股票类: "stock",
  权益类: "stock",
  bond: "bond",
  fixed: "bond",
  债券: "bond",
  固收: "bond",
  债券类: "bond",
  固定收益: "bond",
  gold: "gold",
  黄金: "gold",
  商品: "gold",
  cash: "cash",
  money: "cash",
  现金: "cash",
  货币: "cash",
  现金类: "cash",
  现金管理: "cash",
};

const FIELD_KEY_ALIASES = {
  code: "code",
  代码: "code",
  基金代码: "code",
  units: "units",
  shares: "units",
  份额: "units",
  持有份额: "units",
  数量: "units",
  cost: "cost",
  成本: "cost",
  成本单价: "cost",
  单价: "cost",
  target: "targetShare",
  targetshare: "targetShare",
  weight: "targetShare",
  目标: "targetShare",
  目标仓位: "targetShare",
  目标比例: "targetShare",
  比例: "targetShare",
  权重: "targetShare",
  class: "assetClass",
  assetclass: "assetClass",
  大类: "assetClass",
  资产大类: "assetClass",
  类别: "assetClass",
  group: "groupName",
  groupname: "groupName",
  分组: "groupName",
  name: "name",
  名称: "name",
  基金名称: "name",
  action: "action",
  操作: "action",
};

const ACTION_ALIASES = {
  archive: "archive",
  delete: "archive",
  remove: "archive",
  归档: "archive",
  删除: "archive",
  清仓归档: "archive",
};

const HEADER_TOKENS = new Set([
  "code",
  "代码",
  "基金代码",
  "units",
  "shares",
  "份额",
  "持有份额",
  "cost",
  "成本",
  "target",
  "目标",
  "目标仓位",
  "目标比例",
  "权重",
  "比例",
  "name",
  "名称",
  "基金名称",
  "class",
  "大类",
  "资产大类",
  "group",
  "分组",
]);

function normalizeLineText(line) {
  return String(line || "")
    .replace(/\uFEFF/g, "")
    .replace(/｜/g, "|")
    .replace(/＝/g, "=")
    .trim();
}

function splitBatchLine(line) {
  if (line.includes("|")) {
    return line.split("|").map((part) => part.trim());
  }
  if (line.includes("\t")) {
    return line.split("\t").map((part) => part.trim());
  }
  // Support CSV with optional full-width commas
  const normalized = line.replace(/，/g, ",");
  if (normalized.includes(",")) {
    return normalized.split(",").map((part) => part.trim());
  }
  return line.split(/\s+/).map((part) => part.trim()).filter(Boolean);
}

function parseCleanNumber(raw) {
  const text = String(raw ?? "")
    .trim()
    .replace(/,/g, "")
    .replace(/_/g, "");
  if (!text) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return NaN;
  const num = Number(text);
  return Number.isFinite(num) ? num : NaN;
}

function parseTargetShare(raw) {
  const text = String(raw ?? "").trim();
  if (!text || text === "-" || text === "清空" || text === "无" || text.toLowerCase() === "none") {
    return 0;
  }
  const hasPercent = text.endsWith("%");
  const num = parseCleanNumber(hasPercent ? text.slice(0, -1) : text);
  if (!Number.isFinite(num) || num < 0) return NaN;
  if (hasPercent) {
    if (num > 100) return NaN;
    return Math.round((num / 100) * 1e6) / 1e6;
  }
  if (num > 1 && num <= 100) {
    return Math.round((num / 100) * 1e6) / 1e6;
  }
  if (num > 100) return NaN;
  return Math.round(num * 1e6) / 1e6;
}

function parseAssetClassToken(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  if (!key) return null;
  return ASSET_CLASS_ALIASES[key] || null;
}

function isHeaderRow(tokens) {
  if (!tokens.length) return false;
  const first = tokens[0].toLowerCase();
  if (/^\d{6}$/.test(first)) return false;
  return tokens.every((token) => !token || HEADER_TOKENS.has(token.toLowerCase()));
}

function parseKeyValueToken(token) {
  const match = token.match(/^([^=:：]+)\s*[:=：]\s*(.*)$/);
  if (!match) return null;
  const rawKey = match[1].trim().toLowerCase();
  const field = FIELD_KEY_ALIASES[rawKey];
  if (!field) return null;
  return { field, value: match[2].trim() };
}

export function parseBatchImportText(rawText) {
  const lines = String(rawText || "").split(/\r?\n/);
  const entries = [];
  const errors = [];
  const seenCodes = new Map();

  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const line = normalizeLineText(rawLine);
    if (!line || line.startsWith("#") || line.startsWith("//")) return;

    const tokens = splitBatchLine(line);
    if (tokens.length === 0) return;
    if (entries.length === 0 && isHeaderRow(tokens)) return;

    const entry = {
      lineNumber,
      code: "",
      name: undefined,
      units: undefined,
      cost: undefined,
      clearCost: false,
      targetShare: undefined,
      assetClass: undefined,
      groupName: undefined,
      action: undefined,
    };

    const positional = [];
    let lineFailed = false;

    for (const token of tokens) {
      if (!token) {
        positional.push("");
        continue;
      }
      const kv = parseKeyValueToken(token);
      if (kv) {
        const { field, value } = kv;
        if (field === "code") {
          if (!/^\d{6}$/.test(value)) {
            errors.push({ lineNumber, message: `基金代码格式错误：「${value}」（需为 6 位数字）` });
            lineFailed = true;
            break;
          }
          entry.code = value;
        } else if (field === "units") {
          const num = parseCleanNumber(value);
          if (!Number.isFinite(num) || num < 0) {
            errors.push({ lineNumber, message: `份额格式错误：「${value}」（需为非负数字）` });
            lineFailed = true;
            break;
          }
          entry.units = num;
        } else if (field === "cost") {
          if (!value || value === "-" || value === "清空" || value.toLowerCase() === "none") {
            entry.cost = null;
            entry.clearCost = true;
          } else {
            const num = parseCleanNumber(value);
            if (!Number.isFinite(num) || num < 0) {
              errors.push({ lineNumber, message: `成本格式错误：「${value}」（需为非负数字或“清空”）` });
              lineFailed = true;
              break;
            }
            entry.cost = num;
          }
        } else if (field === "targetShare") {
          const share = parseTargetShare(value);
          if (!Number.isFinite(share)) {
            errors.push({ lineNumber, message: `目标仓位格式错误：「${value}」（例如 14% 或 0.14）` });
            lineFailed = true;
            break;
          }
          entry.targetShare = share;
        } else if (field === "assetClass") {
          const parsedClass = parseAssetClassToken(value);
          if (!parsedClass) {
            errors.push({ lineNumber, message: `资产大类不支持：「${value}」（仅支持 股票/债券/黄金/现金）` });
            lineFailed = true;
            break;
          }
          entry.assetClass = parsedClass;
        } else if (field === "groupName") {
          entry.groupName = value;
        } else if (field === "name") {
          entry.name = value;
        } else if (field === "action") {
          const act = ACTION_ALIASES[value.toLowerCase()];
          if (!act) {
            errors.push({ lineNumber, message: `操作类型不支持：「${value}」（支持 归档/删除）` });
            lineFailed = true;
            break;
          }
          entry.action = act;
        }
      } else {
        positional.push(token);
      }
    }

    if (lineFailed) return;

    // Parse remaining positional tokens
    let posIndex = 0;
    if (!entry.code && positional.length > 0) {
      const codeCandidate = positional[0];
      if (!/^\d{6}$/.test(codeCandidate)) {
        errors.push({ lineNumber, message: `第 1 列应为 6 位基金代码，实际为「${codeCandidate}」` });
        return;
      }
      entry.code = codeCandidate;
      posIndex = 1;
    }

    if (!entry.code) {
      errors.push({ lineNumber, message: "缺少 6 位基金代码" });
      return;
    }

    const rest = positional.slice(posIndex);
    // Smart positional parsing:
    // Case A: "003156 | 招商招悦纯债A | 12345.67" (name before units)
    if (
      rest.length >= 2 &&
      entry.units === undefined &&
      rest[0] &&
      !rest[0].endsWith("%") &&
      Number.isNaN(parseCleanNumber(rest[0])) &&
      Number.isFinite(parseCleanNumber(rest[1]))
    ) {
      if (entry.name === undefined) entry.name = rest[0];
      const unitsNum = parseCleanNumber(rest[1]);
      if (unitsNum < 0) {
        errors.push({ lineNumber, message: `份额不能为负数：「${rest[1]}」` });
        return;
      }
      entry.units = unitsNum;
      for (const extra of rest.slice(2)) {
        if (!extra) continue;
        if (extra.endsWith("%") && entry.targetShare === undefined) {
          const share = parseTargetShare(extra);
          if (!Number.isFinite(share)) {
            errors.push({ lineNumber, message: `目标仓位格式错误：「${extra}」` });
            return;
          }
          entry.targetShare = share;
        } else if (entry.assetClass === undefined && parseAssetClassToken(extra)) {
          entry.assetClass = parseAssetClassToken(extra);
        } else if (entry.groupName === undefined) {
          entry.groupName = extra;
        }
      }
    } else if (rest.length > 0) {
      // Standard positional: units | [cost or target%] | [target%] | [class] | [group] | [name]
      let cursor = 0;
      if (entry.units === undefined && cursor < rest.length) {
        const tok = rest[cursor];
        if (tok && tok.endsWith("%")) {
          const share = parseTargetShare(tok);
          if (!Number.isFinite(share)) {
            errors.push({ lineNumber, message: `目标仓位格式错误：「${tok}」` });
            return;
          }
          entry.targetShare = share;
          cursor += 1;
        } else if (tok !== "") {
          const unitsNum = parseCleanNumber(tok);
          if (!Number.isFinite(unitsNum) || unitsNum < 0) {
            errors.push({ lineNumber, message: `份额格式错误：「${tok}」（需为非负数字，或使用 份额=... 语法）` });
            return;
          }
          entry.units = unitsNum;
          cursor += 1;
        } else {
          cursor += 1;
        }
      }

      if (cursor < rest.length) {
        const tok = rest[cursor];
        if (tok && tok.endsWith("%") && entry.targetShare === undefined) {
          const share = parseTargetShare(tok);
          if (!Number.isFinite(share)) {
            errors.push({ lineNumber, message: `目标仓位格式错误：「${tok}」` });
            return;
          }
          entry.targetShare = share;
          cursor += 1;
        } else if (tok && entry.cost === undefined) {
          if (tok === "-" || tok === "清空") {
            entry.cost = null;
            entry.clearCost = true;
          } else {
            const costNum = parseCleanNumber(tok);
            if (!Number.isFinite(costNum) || costNum < 0) {
              // If it looks like a name (last token), tolerate as name
              if (cursor === rest.length - 1 && entry.name === undefined) {
                entry.name = tok;
              } else {
                errors.push({ lineNumber, message: `第 ${cursor + 2} 列「${tok}」无法识别为成本或目标比例` });
                return;
              }
            } else {
              entry.cost = costNum;
            }
          }
          cursor += 1;
        } else {
          cursor += 1;
        }
      }

      if (cursor < rest.length && entry.targetShare === undefined) {
        const tok = rest[cursor];
        if (tok) {
          const share = parseTargetShare(tok);
          if (!Number.isFinite(share)) {
            errors.push({ lineNumber, message: `目标仓位格式错误：「${tok}」` });
            return;
          }
          entry.targetShare = share;
        }
        cursor += 1;
      }

      if (cursor < rest.length && entry.assetClass === undefined) {
        const tok = rest[cursor];
        if (tok) {
          const parsedClass = parseAssetClassToken(tok);
          if (!parsedClass) {
            errors.push({ lineNumber, message: `资产大类不支持：「${tok}」（仅支持 股票/债券/黄金/现金）` });
            return;
          }
          entry.assetClass = parsedClass;
        }
        cursor += 1;
      }

      if (cursor < rest.length && entry.groupName === undefined) {
        if (rest[cursor]) entry.groupName = rest[cursor];
        cursor += 1;
      }

      if (cursor < rest.length && entry.name === undefined) {
        if (rest[cursor]) entry.name = rest[cursor];
        cursor += 1;
      }
    }

    const hasAnyMutation =
      entry.units !== undefined ||
      entry.cost !== undefined ||
      entry.clearCost ||
      entry.targetShare !== undefined ||
      entry.assetClass !== undefined ||
      entry.groupName !== undefined ||
      entry.action !== undefined;

    if (!hasAnyMutation) {
      errors.push({ lineNumber, message: `基金 ${entry.code} 缺少需要更新的字段（如 份额=... 或 目标=...）` });
      return;
    }

    if (seenCodes.has(entry.code)) {
      errors.push({
        lineNumber,
        message: `基金代码 ${entry.code} 与第 ${seenCodes.get(entry.code)} 行重复`,
      });
      return;
    }
    seenCodes.set(entry.code, lineNumber);
    entries.push(entry);
  });

  return { entries, errors };
}

function nearlyEqual(a, b, epsilon = 1e-6) {
  if (a === b) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= epsilon;
}

export function buildBatchImportPlan(account, entries, options = {}) {
  const archiveZeroUnits = Boolean(options.archiveZeroUnits);
  const activeHoldings = Array.isArray(account?.holdings)
    ? account.holdings.filter((item) => item && !item.deleted)
    : [];
  const fundTargets = account?.settings?.fundTargets && typeof account.settings.fundTargets === "object"
    ? account.settings.fundTargets
    : {};

  const byCode = new Map();
  activeHoldings.forEach((holding) => {
    const code = String(holding.code || "").trim();
    if (code && !byCode.has(code)) {
      byCode.set(code, holding);
    }
  });

  const operations = [];
  const warnings = [];

  for (const entry of entries) {
    const existing = byCode.get(entry.code) || null;

    if (!existing) {
      if (entry.action === "archive" || (archiveZeroUnits && entry.units === 0)) {
        warnings.push(`第 ${entry.lineNumber} 行：${entry.code} 当前账户中不存在，已跳过归档`);
        continue;
      }
      const nextUnits = entry.units ?? 0;
      const nextTarget = entry.targetShare !== undefined && entry.targetShare > 0 ? entry.targetShare : null;
      const nextClass = entry.assetClass || "stock";
      const nextGroup = entry.groupName || "未分组";
      const nextName = entry.name || "";

      const summaryParts = [`份额 ${nextUnits}`];
      if (entry.cost !== undefined && entry.cost !== null) summaryParts.push(`成本 ${entry.cost}`);
      if (nextTarget !== null) summaryParts.push(`目标 ${(nextTarget * 100).toFixed(2).replace(/\.?0+$/, "")}%`);
      summaryParts.push(`分类 ${nextClass}/${nextGroup}`);

      operations.push({
        kind: "add",
        lineNumber: entry.lineNumber,
        code: entry.code,
        displayName: nextName || entry.code,
        entry,
        changes: summaryParts,
      });
      continue;
    }

    const currentUnits = Number.isFinite(Number(existing.units)) ? Number(existing.units) : 0;
    const currentCost = existing.cost ?? null;
    const currentTarget = Number.isFinite(Number(fundTargets[existing.id])) ? Number(fundTargets[existing.id]) : null;
    const displayName = existing.name || entry.name || existing.code;

    const shouldArchive = entry.action === "archive" || (archiveZeroUnits && entry.units === 0);
    if (shouldArchive) {
      const changes = [`移入归档（原份额 ${currentUnits}）`];
      if (currentTarget !== null) {
        changes.push(`清除目标 ${(currentTarget * 100).toFixed(2).replace(/\.?0+$/, "")}%`);
      }
      operations.push({
        kind: "archive",
        lineNumber: entry.lineNumber,
        code: entry.code,
        holdingId: existing.id,
        displayName,
        entry,
        changes,
      });
      continue;
    }

    const changes = [];
    if (entry.units !== undefined && !nearlyEqual(currentUnits, entry.units)) {
      const delta = entry.units - currentUnits;
      const sign = delta > 0 ? "+" : "";
      changes.push(`份额 ${currentUnits} → ${entry.units} (${sign}${Number(delta.toFixed(4))})`);
    }
    if (entry.clearCost && currentCost !== null) {
      changes.push(`成本 ${currentCost} → 清空`);
    } else if (entry.cost !== undefined && entry.cost !== null && !nearlyEqual(currentCost, entry.cost)) {
      changes.push(`成本 ${currentCost ?? "--"} → ${entry.cost}`);
    }
    if (entry.targetShare !== undefined) {
      const normalizedNextTarget = entry.targetShare > 0 ? entry.targetShare : null;
      if (!nearlyEqual(currentTarget, normalizedNextTarget, 1e-5)) {
        const beforeStr = currentTarget !== null ? `${(currentTarget * 100).toFixed(2).replace(/\.?0+$/, "")}%` : "未设";
        const afterStr = normalizedNextTarget !== null ? `${(normalizedNextTarget * 100).toFixed(2).replace(/\.?0+$/, "")}%` : "清除";
        changes.push(`目标 ${beforeStr} → ${afterStr}`);
      }
    }
    if (entry.assetClass !== undefined && entry.assetClass !== existing.assetClass) {
      changes.push(`大类 ${existing.assetClass} → ${entry.assetClass}`);
    }
    if (entry.groupName !== undefined && entry.groupName && entry.groupName !== existing.groupName) {
      changes.push(`分组 ${existing.groupName} → ${entry.groupName}`);
    }
    if (entry.name && !existing.name) {
      changes.push(`补全名称 ${entry.name}`);
    }

    operations.push({
      kind: changes.length > 0 ? "update" : "noop",
      lineNumber: entry.lineNumber,
      code: entry.code,
      holdingId: existing.id,
      displayName,
      entry,
      changes: changes.length > 0 ? changes : ["与当前数据一致，无变化"],
    });
  }

  const stats = {
    add: operations.filter((op) => op.kind === "add").length,
    update: operations.filter((op) => op.kind === "update").length,
    archive: operations.filter((op) => op.kind === "archive").length,
    noop: operations.filter((op) => op.kind === "noop").length,
  };

  return { operations, warnings, stats };
}

export function formatAccountAsBatchText(account, quoteMap = null) {
  const activeHoldings = Array.isArray(account?.holdings)
    ? account.holdings.filter((item) => item && !item.deleted && /^\d{6}$/.test(String(item.code || "").trim()))
    : [];
  const fundTargets = account?.settings?.fundTargets && typeof account.settings.fundTargets === "object"
    ? account.settings.fundTargets
    : {};
  const classLabels = {
    stock: "股票",
    bond: "债券",
    gold: "黄金",
    cash: "现金",
  };

  const lines = [`# ${account?.name || "当前账户"} 批量更新模板（可直接修改份额或目标比例后导入）`];
  activeHoldings.forEach((holding) => {
    const code = String(holding.code).trim();
    const quoteName = quoteMap?.get?.(code)?.data?.name;
    const name = holding.name || quoteName || "";
    const parts = [code, `份额=${holding.units ?? 0}`];
    if (Number.isFinite(Number(holding.cost)) && holding.cost !== null) {
      parts.push(`成本=${holding.cost}`);
    }
    const target = fundTargets[holding.id];
    if (Number.isFinite(Number(target)) && target > 0) {
      const pct = Number((target * 100).toFixed(2));
      parts.push(`目标=${pct}%`);
    }
    parts.push(`大类=${classLabels[holding.assetClass] || holding.assetClass || "股票"}`);
    if (holding.groupName) {
      parts.push(`分组=${holding.groupName}`);
    }
    if (name) {
      parts.push(`名称=${name}`);
    }
    lines.push(parts.join(" | "));
  });
  return lines.join("\n");
}
