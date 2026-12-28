/**
 * QuotaProvider 接口与注册表。
 * 新增订阅：实现 `{id, label, query(opts) -> Promise<QuotaSnapshot>}` 并在 PROVIDERS 注册。
 */

import { volcengineAgentPlan, PROVIDER_ID as VOLCENGINE_ID } from "./volcengine.js";

/**
 * @typedef {Object} QuotaProvider
 * @property {string} id
 * @property {string} label
 * @property {(opts?: any) => Promise<import("../core/schema.js").QuotaSnapshot>} query
 */

/** @type {Map<string, QuotaProvider>} */
const PROVIDERS = new Map();
PROVIDERS.set(VOLCENGINE_ID, volcengineAgentPlan);
PROVIDERS.set("volcengine", volcengineAgentPlan); // 别名

export const DEFAULT_PROVIDER = VOLCENGINE_ID;

/**
 * @param {string} [id]
 * @returns {QuotaProvider}
 */
export function getProvider(id) {
  const key = id || process.env.QG_PROVIDER || process.env.AFP_PROVIDER || DEFAULT_PROVIDER;
  const p = PROVIDERS.get(key);
  if (!p) {
    const known = [...PROVIDERS.keys()].join(", ");
    throw new Error(`unknown provider: ${key} (known: ${known})`);
  }
  return p;
}

export function listProviders() {
  return [...new Set(PROVIDERS.values())].map((p) => ({ id: p.id, label: p.label }));
}

export function registerProvider(provider) {
  if (!provider?.id || typeof provider.query !== "function") {
    throw new Error("invalid provider: id and query() are required");
  }
  PROVIDERS.set(provider.id, provider);
  return provider;
}
