/**
 * 上游返回结构归一化。
 *
 * NapCat 不同接口/版本把结果放在 data / result / data.result 里，
 * 业务层不该关心层级差异 —— 统一压平后再读字段。
 */

export function normalizeBridgeResult(value) {
  if (!value || typeof value !== "object") return {};
  if (value.data && typeof value.data === "object" && !Array.isArray(value.data)) {
    return { ...value, ...value.data };
  }
  return value;
}

export function normalizeWebUiResult(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const result = { ...value };
  const merge = (candidate) => {
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) Object.assign(result, candidate);
  };
  merge(value.data);
  merge(value.result);
  merge(value.data?.result);
  return result;
}

export function resultCandidates(value) {
  if (!value || typeof value !== "object") return [value];
  return [value, value.data, value.result, value.data?.result].filter(
    (candidate) => candidate && typeof candidate === "object"
  );
}

export function firstResultField(value, names) {
  for (const candidate of resultCandidates(value)) {
    for (const name of names) {
      if (candidate[name] !== undefined && candidate[name] !== null) return candidate[name];
    }
  }
  return undefined;
}

/** 任一字段为「真」即返回 true（兼容 true / 1 / "true"）。 */
export function truthyField(value, names) {
  for (const name of names) {
    const field = firstResultField(value, [name]);
    if (field === true || field === 1 || String(field || "").trim().toLowerCase() === "true") return true;
  }
  return false;
}

/** 三态布尔：明确真/假返回布尔，读不到返回 undefined。 */
export function booleanField(value, names) {
  const field = firstResultField(value, names);
  if (field === true || field === 1) return true;
  if (field === false || field === 0) return false;
  const text = String(field || "").trim().toLowerCase();
  if (["true", "yes", "on", "logged_in", "success"].includes(text)) return true;
  if (["false", "no", "off", "not_logged_in", "pending"].includes(text)) return false;
  return undefined;
}
