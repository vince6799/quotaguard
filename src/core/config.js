/**
 * 本地配置：~/.config/quotaguard/config.json
 *
 * {
 *   "provider": "volcengine",      // Provider 注册名（默认 volcengine）
 *   "cacheTtlSeconds": 30,         // 上游查询缓存 TTL（0 关闭）
 *   "thresholds": {                // 可选：阈值（0 表示不限制）
 *     "fiveHour": { "soft": 75, "hard": 85 },
 *     "weekly": { "soft": 88, "hard": 95 },
 *     "monthly": { "soft": 0, "hard": 0 }
 *   },
 *   "limits": {                  // 可选：覆盖 Provider 返回的窗口总上限（按 used/total 重算 %）
 *     "fiveHour": { "total": 10000 }
 *   }
 * }
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadClaudeSettingsEnv } from "./claude-settings.js";

export const DEFAULT_CONFIG = Object.freeze({
  provider: null,
  cacheTtlSeconds: 30,
  thresholds: null,
  limits: null,
});

/**
 * @param {Record<string,string|undefined>} [env]
 * @returns {string}
 */
export function configPath(env = process.env) {
  if (env.QG_CONFIG) return path.resolve(env.QG_CONFIG);
  // Claude Code statusline/hook 子进程可能拿不到 settings.json 的 env；回退读取其中 QG_CONFIG
  const claudeEnv = loadClaudeSettingsEnv(env, env.PWD || null);
  if (claudeEnv.QG_CONFIG) return path.resolve(claudeEnv.QG_CONFIG);
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), ".config");
  return path.join(base, "quotaguard", "config.json");
}

/**
 * 读取配置；文件不存在或非法时返回默认值（不抛错）。
 * @param {Record<string,string|undefined>} [env]
 */
export function loadConfig(env = process.env) {
  const file = configPath(env);
  let doc = {};
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    doc = {};
  }
  const provider = typeof doc?.provider === "string" && doc.provider.trim() ? doc.provider.trim() : null;
  const ttlRaw = doc?.cacheTtlSeconds;
  const cacheTtlSeconds =
    typeof ttlRaw === "number" && Number.isFinite(ttlRaw) && ttlRaw >= 0 ? ttlRaw : DEFAULT_CONFIG.cacheTtlSeconds;
  const thresholds = doc?.thresholds && typeof doc.thresholds === "object" ? doc.thresholds : null;
  const limits = doc?.limits && typeof doc.limits === "object" ? doc.limits : null;
  return { provider, cacheTtlSeconds, thresholds, limits };
}

/**
 * 从环境变量 + 配置文件解析 Provider 名称（env 优先）。
 * @param {Record<string,string|undefined>} [env]
 */
export function resolveProviderId(env = process.env) {
  const envId = env.QG_PROVIDER ?? env.AFP_PROVIDER;
  if (envId) return envId;
  return loadConfig(env).provider ?? undefined;
}

/**
 * 解析缓存 TTL（毫秒）；QG_CACHE_TTL 为秒。
 * @param {Record<string,string|undefined>} [env]
 */
export function resolveCacheTtlMs(env = process.env) {
  if (env.QG_CACHE_TTL !== undefined && env.QG_CACHE_TTL !== "") {
    const n = Number(env.QG_CACHE_TTL);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n * 1000);
  }
  return Math.floor(loadConfig(env).cacheTtlSeconds * 1000);
}

/**
 * 读取配置文件原始 JSON（保留未知字段，便于写回时无损修改）。
 * @param {Record<string,string|undefined>} [env]
 */
export function readRawConfig(env = process.env) {
  try {
    const doc = JSON.parse(fs.readFileSync(configPath(env), "utf8"));
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

/**
 * 写回配置文件（目录不存在会自动创建）。
 * @param {Record<string,string|undefined>} [env]
 * @param {any} doc
 */
export function writeRawConfig(env, doc) {
  const file = configPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return file;
}

/**
 * 修改配置文件（无损保留 provider/cacheTtlSeconds/limits/models 等字段）。
 * @param {Record<string,string|undefined>} [env]
 * @param {(doc:any)=>void} mutator
 * @returns {string} 配置文件路径
 */
export function updateConfig(env, mutator) {
  const doc = readRawConfig(env);
  mutator(doc);
  return writeRawConfig(env, doc);
}
