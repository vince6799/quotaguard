/**
 * 统一配额数据结构定义（JSDoc typedef，零运行时依赖）。
 *
 * @typedef {Object} Period
 * @property {string} label          窗口标签，如 "5h" / "weekly" / "monthly"
 * @property {number} [used]         已用量
 * @property {number} [total]        总量
 * @property {number} percent        使用百分比 0-100
 * @property {string} [resetAt]      重置时间（ISO 字符串，Provider 原样透传）
 *
 * @typedef {Object} QuotaSnapshot
 * @property {string} provider       Provider 名称，如 "volcengine-agent-plan"
 * @property {string} tier           订阅档位，如 "small"
 * @property {Object} periods        窗口映射
 * @property {Period|null} periods.fiveHour
 * @property {Period|null} periods.weekly
 * @property {Period|null} periods.monthly
 * @property {number} fetchedAt      抓取时间（epoch ms）
 *
 * @typedef {Object} Thresholds
 * @property {number} soft
 * @property {number} hard
 * @property {number} weeklySoft
 * @property {number} weeklyHard
 * @property {number} buffer         自适应护栏缓冲（百分点）
 *
 * @typedef {Object} PolicyResult
 * @property {"ok"|"soft"|"hard"} level
 * @property {string[]} reasons
 * @property {Thresholds} thresholds
 * @property {0|2|3} exitCode
 * @property {{applied: boolean, buffer: number, projected5h: number|null}} guardrail
 */

export const LEVEL = Object.freeze({ OK: "ok", SOFT: "soft", HARD: "hard" });

export const EXIT_CODE = Object.freeze({ OK: 0, ERROR: 1, SOFT: 2, HARD: 3 });

export const PERIOD_KEYS = Object.freeze(["fiveHour", "weekly", "monthly"]);

/**
 * 把 Period 数组按 label 映射为标准 periods 对象。
 * @param {Array<{label?:string,used?:number,total?:number,percent?:number,reset_at?:string,resetAt?:string}>} list
 * @returns {{fiveHour: Period|null, weekly: Period|null, monthly: Period|null}}
 */
export function periodsFromList(list) {
  /** @type {{fiveHour: Period|null, weekly: Period|null, monthly: Period|null}} */
  const out = { fiveHour: null, weekly: null, monthly: null };
  for (const raw of Array.isArray(list) ? list : []) {
    const label = String(raw?.label ?? "");
    const key = label === "5h" ? "fiveHour" : label === "weekly" ? "weekly" : label === "monthly" ? "monthly" : null;
    if (!key) continue;
    out[key] = {
      label,
      used: typeof raw?.used === "number" ? raw.used : undefined,
      total: typeof raw?.total === "number" ? raw.total : undefined,
      percent: typeof raw?.percent === "number" ? raw.percent : 0,
      resetAt: typeof raw?.reset_at === "string" ? raw.reset_at : typeof raw?.resetAt === "string" ? raw.resetAt : undefined,
    };
  }
  return out;
}
