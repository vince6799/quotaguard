/**
 * Policy 引擎：阈值判定、自适应护栏、退出码。
 *
 * 只有「存在且配置了限制」的窗口才参与判定与展示：
 * - 每个窗口的 soft / hard 可独立配置；值为 0 表示不限制（该级别关闭；
 *   soft=0 且 hard=0 表示该窗口整体无限制 → 不参与展示与判定）。
 * - 默认：5h soft 75 / hard 85；weekly soft 88 / hard 95；monthly soft 98.5 / hard 99。
 *   （任一级别/窗口设为 0 即关闭该限制/窗口）
 *
 * 环境变量覆盖（兼容旧 AFP_* 变量名，QG_* 优先）：
 *   QG_SOFT / QG_HARD / QG_WEEKLY_SOFT / QG_WEEKLY_HARD /
 *   QG_MONTHLY_SOFT / QG_MONTHLY_HARD / QG_BUFFER
 * 也可写在 ~/.config/quotaguard/config.json 的 thresholds 字段（env 优先）。
 */

import { EXIT_CODE, LEVEL } from "./schema.js";

export const DEFAULTS = Object.freeze({
  fiveHour: { soft: 75, hard: 85 },
  weekly: { soft: 88, hard: 95 },
  monthly: { soft: 98.5, hard: 99 },
  buffer: 8,
});

/** 窗口定义（展示顺序、短标签、env 变量名） */
export const WINDOWS = Object.freeze([
  {
    key: "fiveHour",
    periodKey: "fiveHour",
    short: "5h",
    long: "5h",
    softEnv: ["QG_SOFT", "AFP_SOFT"],
    hardEnv: ["QG_HARD", "AFP_HARD"],
    reasonPrefix: "5h",
  },
  {
    key: "weekly",
    periodKey: "weekly",
    short: "wk",
    long: "weekly",
    softEnv: ["QG_WEEKLY_SOFT", "AFP_WEEKLY_SOFT"],
    hardEnv: ["QG_WEEKLY_HARD", "AFP_WEEKLY_HARD"],
    reasonPrefix: "weekly",
  },
  {
    key: "monthly",
    periodKey: "monthly",
    short: "mo",
    long: "monthly",
    softEnv: ["QG_MONTHLY_SOFT", "QG_MONTH_SOFT", "AFP_MONTHLY_SOFT", "AFP_MONTH_SOFT"],
    hardEnv: ["QG_MONTHLY_HARD", "QG_MONTH_HARD", "AFP_MONTHLY_HARD", "AFP_MONTH_HARD"],
    reasonPrefix: "monthly",
  },
]);

const BUFFER_ENV = ["QG_BUFFER", "AFP_BUFFER"];

function readNum(env, names, fallback) {
  for (const name of names) {
    const raw = env?.[name];
    if (raw === undefined || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return fallback;
}

function readConfigNum(config, key, level) {
  for (const name of key === "monthly" ? ["monthly", "month"] : [key]) {
    const v = config?.[name]?.[level];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
    if (typeof v === "string" && v !== "") {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return undefined;
}

/**
 * @param {Record<string,string|undefined>} [env]
 * @param {any} [configThresholds] 配置文件中的 thresholds 对象（可选）
 */
export function resolveThresholds(env = process.env, configThresholds = null) {
  const out = { buffer: readNum(env, BUFFER_ENV, DEFAULTS.buffer) };
  for (const w of WINDOWS) {
    const def = DEFAULTS[w.key];
    const cfgSoft = readConfigNum(configThresholds, w.key, "soft");
    const cfgHard = readConfigNum(configThresholds, w.key, "hard");
    out[w.key] = {
      soft: readNum(env, w.softEnv, cfgSoft ?? def.soft),
      hard: readNum(env, w.hardEnv, cfgHard ?? def.hard),
    };
  }
  return out;
}

/**
 * 判断某窗口是否有限制（soft 或 hard 任一 > 0）。
 * @param {{soft:number, hard:number}} t
 */
export function hasLimit(t) {
  return Boolean(t) && (t.soft > 0 || t.hard > 0);
}

/**
 * 返回快照中「存在且配置了限制」的窗口 key 列表（按 5h → weekly → monthly 顺序）。
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {import("./schema.js").Thresholds} thresholds
 */
export function activeWindows(snapshot, thresholds) {
  const periods = snapshot?.periods ?? {};
  return WINDOWS.filter((w) => periods[w.key] != null && hasLimit(thresholds?.[w.key])).map((w) => w.key);
}

const EXIT_BY_LEVEL = Object.freeze({
  [LEVEL.OK]: EXIT_CODE.OK,
  [LEVEL.SOFT]: EXIT_CODE.SOFT,
  [LEVEL.HARD]: EXIT_CODE.HARD,
});

/**
 * 判定快照级别。
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {{env?: Record<string,string|undefined>, thresholds?: any, config?: any}} [opts]
 * @returns {import("./schema.js").PolicyResult}
 */
export function evaluate(snapshot, opts = {}) {
  const thresholds = opts.thresholds ?? resolveThresholds(opts.env ?? process.env, opts.config?.thresholds ?? opts.config ?? null);
  const active = activeWindows(snapshot, thresholds);
  const activeSet = new Set(active);

  let level = LEVEL.OK;
  const reasons = [];

  for (const w of WINDOWS) {
    if (!activeSet.has(w.key)) continue;
    const p = snapshot.periods[w.key];
    const t = thresholds[w.key];
    const isHard = t.hard > 0 && p.percent >= t.hard;
    const isSoft = t.soft > 0 && p.percent >= t.soft;
    if (isHard) {
      level = LEVEL.HARD;
      reasons.push(`${w.reasonPrefix}>=hard`);
    } else if (isSoft) {
      if (level === LEVEL.OK) level = LEVEL.SOFT;
      reasons.push(`${w.reasonPrefix}>=soft`);
    }
  }

  // 自适应护栏：5h 窗口有限制且 hard > 0 时，当前 5h + 缓冲 >= hard 视为 soft。
  const p5 = activeSet.has("fiveHour") ? snapshot.periods.fiveHour : null;
  const hard5 = thresholds.fiveHour?.hard ?? 0;
  const projected5h = p5 && hard5 > 0 ? p5.percent + thresholds.buffer : null;
  const wouldExceed = projected5h !== null && projected5h >= hard5;
  let guardrailApplied = false;
  if (level === LEVEL.OK && wouldExceed && thresholds.buffer > 0) {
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
    activeWindows: active,
    unlimited: active.length === 0,
  };
}

/**
 * 单行状态文本：仅包含有限制的窗口，例如 `QG 5h 24% (494/2000) · wk 91% [soft]`。
 * 无任何限制（或快照无配额）时返回空字符串（调用方据此隐藏状态显示）。
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {import("./schema.js").PolicyResult} policy
 */
export function formatLine(snapshot, policy) {
  const activeSet = new Set(policy.activeWindows ?? []);
  if (activeSet.size === 0) return "";
  const parts = [];
  for (const w of WINDOWS) {
    if (!activeSet.has(w.key)) continue;
    const p = snapshot?.periods?.[w.key];
    if (!p) continue;
    const pct = `${Math.floor(p.percent)}%`;
    const used = w.key === "fiveHour" && p.used !== undefined ? ` (${Math.round(p.used)}/${p.total ?? "?"})` : "";
    parts.push(`${w.short} ${pct}${used}`);
  }
  if (parts.length === 0) return "";
  const tag = policy.level === LEVEL.OK ? "" : ` [${policy.level}]`;
  return `QG ${parts.join(" · ")}${tag}`;
}

function fmtThreshold(t) {
  if (!hasLimit(t)) return "off";
  const soft = t.soft > 0 ? `${t.soft}%` : "off";
  const hard = t.hard > 0 ? `${t.hard}%` : "off";
  return `soft ${soft} / hard ${hard}`;
}

/**
 * 明细文本（用于 /qg 或 qg status 详细模式）。只列出有限制的窗口。
 * @param {import("./schema.js").QuotaSnapshot} snapshot
 * @param {import("./schema.js").PolicyResult} policy
 * @returns {string[]}
 */
export function formatDetails(snapshot, policy) {
  const activeSet = new Set(policy.activeWindows ?? []);
  if (activeSet.size === 0) return [];
  const p = snapshot.periods ?? {};
  const out = [
    `${snapshot.provider} ${snapshot.tier ?? "?"} — level ${policy.level}${policy.reasons.length ? ` (${policy.reasons.join(", ")})` : ""}`,
  ];
  const pct = (x) => `${x.percent.toFixed(2)}%`;
  const amt = (x) => `${x.used ?? "?"}/${x.total ?? "?"}${x.resetAt ? `, reset ${x.resetAt}` : ""}`;
  for (const w of WINDOWS) {
    if (!activeSet.has(w.key)) continue;
    const x = p[w.key];
    if (!x) continue;
    out.push(`${w.long}: ${pct(x)} ${amt(x)}`);
  }
  const th = policy.thresholds;
  out.push(
    `thresholds: ` + WINDOWS.map((w) => `${w.long} ${fmtThreshold(th[w.key])}`).join("; ") + `; buffer ${th.buffer}%`,
  );
  if (activeSet.has("fiveHour") && policy.guardrail.projected5h !== null) {
    out.push(
      `guardrail: buffer ${th.buffer}% (5h ${Number(policy.guardrail.projected5h).toFixed(2)}%${policy.guardrail.applied ? " => soft" : ""})`,
    );
  }
  return out;
}
