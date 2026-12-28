/**
 * 配额上限覆盖（limits）。
 *
 * 当 Provider 返回的窗口 total 与实际订阅额度不一致时（例如 arkcli 仍返回
 * 小档位 total=2000，而实际套餐为 1w=10000），可用 env 或配置文件覆盖上限，
 * 并按 `used / 新 total` 重新计算 percent。
 *
 * env：QG_5H_TOTAL / QG_WEEKLY_TOTAL / QG_MONTHLY_TOTAL（别名 QG_*_LIMIT）
 * 配置：~/.config/quotaguard/config.json
 *   "limits": { "fiveHour": { "total": 10000 }, "weekly": 7000, "monthly": 20000 }
 *   （窗口键也接受 "5h" / "week" / "month" 别名；值可为数字或 { "total": n }）
 * 优先级：env > 配置文件 > Provider 返回值。
 */

import { WINDOWS } from "./policy.js";

const ENV_KEYS = {
  fiveHour: ["QG_5H_TOTAL", "QG_5H_LIMIT", "QG_FIVE_HOUR_TOTAL", "AFP_5H_TOTAL"],
  weekly: ["QG_WEEKLY_TOTAL", "QG_WEEKLY_LIMIT", "AFP_WEEKLY_TOTAL"],
  monthly: ["QG_MONTHLY_TOTAL", "QG_MONTHLY_LIMIT", "QG_MONTH_TOTAL", "AFP_MONTHLY_TOTAL"],
};

const CONFIG_ALIASES = {
  fiveHour: ["fiveHour", "5h", "five_hour"],
  weekly: ["weekly", "week"],
  monthly: ["monthly", "month"],
};

function positiveNum(v) {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

function readConfigLimit(configLimits, key) {
  if (!configLimits || typeof configLimits !== "object") return undefined;
  for (const name of CONFIG_ALIASES[key] ?? [key]) {
    const raw = configLimits[name];
    if (raw === undefined || raw === null) continue;
    const n = positiveNum(typeof raw === "object" ? raw.total ?? raw.limit ?? raw.value : raw);
    if (n !== undefined) return n;
  }
  return undefined;
}

/**
 * @param {Record<string,string|undefined>} [env]
 * @param {any} [configLimits]
 * @returns {{fiveHour: number|null, weekly: number|null, monthly: number|null}}
 */
export function resolveLimits(env = process.env, configLimits = null) {
  const out = { fiveHour: null, weekly: null, monthly: null };
  for (const w of WINDOWS) {
    const key = w.key;
    let val;
    for (const name of ENV_KEYS[key] ?? []) {
      if (env?.[name] === undefined || env[name] === "") continue;
      const n = positiveNum(env[name]);
      if (n !== undefined) {
        val = n;
        break;
      }
    }
    if (val === undefined) val = readConfigLimit(configLimits, key);
    out[key] = val ?? null;
  }
  return out;
}

/**
 * 应用 limits 覆盖到快照（返回新对象，不修改入参）。
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {{fiveHour: number|null, weekly: number|null, monthly: number|null}} limits
 * @returns {import("./schema.js").QuotaSnapshot}
 */
export function applyLimits(snapshot, limits) {
  if (!snapshot || !snapshot.periods || !limits) return snapshot;
  let changed = false;
  const periods = {};
  for (const key of ["fiveHour", "weekly", "monthly"]) {
    const p = snapshot.periods[key] ?? null;
    const limit = limits[key];
    if (!p || !limit || !(limit > 0)) {
      periods[key] = p;
      continue;
    }
    const next = { ...p, total: limit };
    if (typeof p.used === "number") {
      next.percent = (p.used / limit) * 100;
    } else if (typeof p.percent === "number") {
      // 无 used 时按旧百分比推算已用量，再按新 total 重算
      const oldTotal = typeof p.total === "number" && p.total > 0 ? p.total : limit;
      const used = (p.percent / 100) * oldTotal;
      next.used = used;
      next.percent = (used / limit) * 100;
    }
    periods[key] = next;
    changed = true;
  }
  return changed ? { ...snapshot, periods } : snapshot;
}
