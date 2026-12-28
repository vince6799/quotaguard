/**
 * Policy 引擎：阈值判定、自适应护栏、退出码。
 *
 * 默认阈值：5h soft 75 / hard 85；weekly soft 88 / hard 95。
 * 环境变量覆盖：QG_SOFT / QG_HARD / QG_WEEKLY_SOFT / QG_WEEKLY_HARD / QG_BUFFER，
 * 兼容旧 AFP_* 变量名（QG_* 优先）。
 */

import { EXIT_CODE, LEVEL } from "./schema.js";

export const DEFAULTS = Object.freeze({
  soft: 75,
  hard: 85,
  weeklySoft: 88,
  weeklyHard: 95,
  buffer: 8,
});

const ENV_ALIASES = Object.freeze({
  soft: ["QG_SOFT", "AFP_SOFT"],
  hard: ["QG_HARD", "AFP_HARD"],
  weeklySoft: ["QG_WEEKLY_SOFT", "AFP_WEEKLY_SOFT"],
  weeklyHard: ["QG_WEEKLY_HARD", "AFP_WEEKLY_HARD"],
  buffer: ["QG_BUFFER", "AFP_BUFFER"],
});

function readNum(env, names, fallback) {
  for (const name of names) {
    const raw = env?.[name];
    if (raw === undefined || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return fallback;
}

/**
 * @param {Record<string,string|undefined>} [env]
 * @returns {import("./schema.js").Thresholds}
 */
export function resolveThresholds(env = process.env) {
  return {
    soft: readNum(env, ENV_ALIASES.soft, DEFAULTS.soft),
    hard: readNum(env, ENV_ALIASES.hard, DEFAULTS.hard),
    weeklySoft: readNum(env, ENV_ALIASES.weeklySoft, DEFAULTS.weeklySoft),
    weeklyHard: readNum(env, ENV_ALIASES.weeklyHard, DEFAULTS.weeklyHard),
    buffer: readNum(env, ENV_ALIASES.buffer, DEFAULTS.buffer),
  };
}

const EXIT_BY_LEVEL = Object.freeze({
  [LEVEL.OK]: EXIT_CODE.OK,
  [LEVEL.SOFT]: EXIT_CODE.SOFT,
  [LEVEL.HARD]: EXIT_CODE.HARD,
});

/**
 * 判定快照级别。
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {{env?: Record<string,string|undefined>, thresholds?: import("./schema.js").Thresholds}} [opts]
 * @returns {import("./schema.js").PolicyResult}
 */
export function evaluate(snapshot, opts = {}) {
  const thresholds = opts.thresholds ?? resolveThresholds(opts.env ?? process.env);
  const p5 = snapshot?.periods?.fiveHour ?? null;
  const wk = snapshot?.periods?.weekly ?? null;

  let level = LEVEL.OK;
  const reasons = [];

  const hard5 = p5 !== null && p5.percent >= thresholds.hard;
  const hardWk = wk !== null && wk.percent >= thresholds.weeklyHard;
  const soft5 = p5 !== null && p5.percent >= thresholds.soft;
  const softWk = wk !== null && wk.percent >= thresholds.weeklySoft;

  if (hard5 || hardWk) level = LEVEL.HARD;
  else if (soft5 || softWk) level = LEVEL.SOFT;

  if (hard5) reasons.push("5h>=hard");
  else if (soft5) reasons.push("5h>=soft");
  if (hardWk) reasons.push("weekly>=hard");
  else if (softWk) reasons.push("weekly>=soft");

  // 自适应护栏：ok 状态下，当前 5h + 缓冲 >= hard 时视为 soft，禁止开启新微任务。
  const projected5h = p5 ? p5.percent + thresholds.buffer : null;
  const wouldExceed = projected5h !== null && projected5h >= thresholds.hard;
  let guardrailApplied = false;
  if (level === LEVEL.OK && wouldExceed) {
    level = LEVEL.SOFT;
    guardrailApplied = true;
    reasons.push("5h+buffer>=hard");
  }

  return {
    level,
    reasons,
    thresholds,
    exitCode: EXIT_BY_LEVEL[level],
    guardrail: { applied: guardrailApplied, buffer: thresholds.buffer, projected5h },
  };
}

/**
 * 单行状态文本：`QG 5h 24% (494/2000) · wk 91% [soft]`
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {import("./schema.js").PolicyResult} policy
 */
export function formatLine(snapshot, policy) {
  const p5 = snapshot?.periods?.fiveHour ?? null;
  const wk = snapshot?.periods?.weekly ?? null;
  const pct = (p) => (p ? `${Math.floor(p.percent)}%` : "?");
  const used = p5 && p5.used !== undefined ? ` (${Math.round(p5.used)}/${p5.total ?? "?"})` : "";
  const tag = policy.level === LEVEL.OK ? "" : ` [${policy.level}]`;
  return `QG 5h ${pct(p5)}${used} · wk ${pct(wk)}${tag}`;
}

/**
 * 明细文本（用于 /qg 或 qg status 详细模式）。
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {import("./schema.js").PolicyResult} policy
 * @returns {string[]}
 */
export function formatDetails(snapshot, policy) {
  const p = snapshot.periods ?? {};
  const p5 = p.fiveHour ?? null;
  const wk = p.weekly ?? null;
  const mo = p.monthly ?? null;
  const pct = (x) => (x ? `${x.percent.toFixed(2)}%` : "n/a");
  const amt = (x) => (x ? `${x.used ?? "?"}/${x.total ?? "?"}${x.resetAt ? `, reset ${x.resetAt}` : ""}` : "n/a");
  return [
    `${snapshot.provider} ${snapshot.tier ?? "?"} — level ${policy.level}${policy.reasons.length ? ` (${policy.reasons.join(", ")})` : ""}`,
    `5h: ${pct(p5)} ${amt(p5)}`,
    `weekly: ${pct(wk)} ${amt(wk)}`,
    `monthly: ${pct(mo)} ${amt(mo)}`,
    `thresholds: 5h soft ${policy.thresholds.soft}% / hard ${policy.thresholds.hard}%; weekly soft ${policy.thresholds.weeklySoft}% / hard ${policy.thresholds.weeklyHard}%`,
    `guardrail: buffer ${policy.thresholds.buffer}%` +
      (policy.guardrail.projected5h !== null
        ? ` (5h ${policy.guardrail.projected5h.toFixed(2)}%${policy.guardrail.applied ? " => soft" : ""})`
        : ""),
  ];
}
