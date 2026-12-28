/**
 * 上游配额查询的短缓存（默认 30s TTL），避免多个 Agent 窗口同时打开时
 * 重复请求上游接口 / 触发限流。
 *
 * 缓存位置：$QG_CACHE_DIR 或 ${XDG_CACHE_HOME:-~/.cache}/quotaguard/<provider>.json
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * @param {Record<string,string|undefined>} [env]
 */
export function cacheDir(env = process.env) {
  if (env.QG_CACHE_DIR) return path.resolve(env.QG_CACHE_DIR);
  const base = env.XDG_CACHE_HOME || path.join(env.HOME || os.homedir(), ".cache");
  return path.join(base, "quotaguard");
}

/**
 * @param {string} providerId
 * @param {Record<string,string|undefined>} [env]
 */
export function cacheFile(providerId, env = process.env) {
  const safe = String(providerId).replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(cacheDir(env), `${safe}.json`);
}

/**
 * 读取未过期缓存；过期 / 不存在 / 损坏返回 null。
 * @param {string} providerId
 * @param {{env?: Record<string,string|undefined>, now?: number, ttlMs?: number}} [opts]
 */
export function readFreshCache(providerId, opts = {}) {
  const env = opts.env ?? process.env;
  const ttlMs = opts.ttlMs;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return null;
  const now = opts.now ?? Date.now();
  try {
    const doc = JSON.parse(fs.readFileSync(cacheFile(providerId, env), "utf8"));
    if (!doc || typeof doc.cachedAt !== "number" || !doc.snapshot) return null;
    if (now - doc.cachedAt > ttlMs) return null;
    return doc.snapshot;
  } catch {
    return null;
  }
}

/**
 * @param {string} providerId
 * @param {any} snapshot
 * @param {{env?: Record<string,string|undefined>, now?: number}} [opts]
 */
export function writeCache(providerId, snapshot, opts = {}) {
  const env = opts.env ?? process.env;
  try {
    const file = cacheFile(providerId, env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ cachedAt: opts.now ?? Date.now(), snapshot }), "utf8");
  } catch {
    /* 缓存失败不影响主流程 */
  }
}

/**
 * 带缓存的查询包装：命中未过期缓存则不发上游请求。
 * @param {{id: string, query: (opts?: any) => Promise<any>}} provider
 * @param {{env?: Record<string,string|undefined>, now?: number, queryOpts?: any}} [opts]
 */
export async function cachedQuery(provider, opts = {}) {
  const env = opts.env ?? process.env;
  const ttlMs = opts.ttlMs ?? 30_000;
  const now = opts.now ?? Date.now();
  const cacheId = opts.cacheId ?? provider.id;
  if (ttlMs > 0) {
    const hit = readFreshCache(cacheId, { env, ttlMs, now });
    if (hit) return hit;
  }
  const snapshot = await provider.query(opts.queryOpts ?? { env });
  if (ttlMs > 0) writeCache(cacheId, snapshot, { env, now });
  return snapshot;
}
