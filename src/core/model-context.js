/**
 * 根据「实际使用的模型 / Provider」解析配额查询上下文。
 *
 * 背景：同一台机器可能配置了多把 Agent Plan API Key（例如 Pi 的 models.json 里
 * 有 `agent-plan`（small, 5000/2000）与 `agent-plan-mid`（medium, 1w）两个 provider）。
 * arkcli 默认 profile 只对应其中一把 Key 的订阅，若固定查默认 profile，就会把
 * 别的订阅额度显示成当前模型的额度。
 *
 * 解析优先级（apiKey / model provider → 配额 profile）：
 * 1. CLI 显式 --model-provider / --model 或 env QG_MODEL_PROVIDER / QG_MODEL
 * 2. Pi 环境变量 PI_PROVIDER / PI_MODEL 或 $PI_MODELS（~/.pi/agent/models.json）
 * 3. 配置 ~/.config/quotaguard/config.json 的 models 映射（按 provider/model 或 provider 或 model）
 * 4. 用实际 provider 的 apiKey 去匹配 ~/.arkcli/config.yaml 里 profile 的
 *    `api_key` / `available_api_keys`；匹配到则查询该 profile
 * 5. 未匹配到 profile 时：若配置映射给了 profile 则用之；否则返回 unmatched
 *    （由上层决定是否报错/隐藏，避免展示错误订阅的额度）
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadClaudeSettingsEnv } from "./claude-settings.js";
import { execFileSync } from "node:child_process";

/**
 * 展开 Pi models.json 中的凭据值：支持 `!command`、`$NAME` / `${NAME}` 插值
 * （与 Pi 的 models.json 语法一致；`$$` → `$`，`$!` → `!`）。
 * @param {string} raw
 * @param {Record<string,string|undefined>} [env]
 */
export function expandPiValue(raw, env = process.env) {
  if (typeof raw !== "string" || raw === "") return "";
  if (raw.startsWith("!")) {
    try {
      const out = execFileSync("bash", ["-c", raw.slice(1)], {
        encoding: "utf8",
        env: { ...process.env, ...env },
        timeout: 5_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      return out.trim();
    } catch {
      return "";
    }
  }
  return raw.replace(/\$\$|\$!|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, braced, bare) => {
    if (m === "$$") return "$";
    if (m === "$!") return "!";
    const name = braced ?? bare;
    const v = env?.[name];
    return v === undefined ? "" : String(v);
  });
}

export function piModelsPath(env = process.env) {
  if (env.QG_PI_MODELS) return path.resolve(env.QG_PI_MODELS);
  const base = env.PI_AGENT_DIR || path.join(env.HOME || os.homedir(), ".pi", "agent");
  return path.join(base, "models.json");
}

export function arkcliConfigPath(env = process.env) {
  if (env.QG_ARKCLI_CONFIG) return path.resolve(env.QG_ARKCLI_CONFIG);
  return path.join(env.HOME || os.homedir(), ".arkcli", "config.yaml");
}

export function ompAgentDir(env = process.env) {
  if (env.QG_OMP_AGENT_DIR) return path.resolve(env.QG_OMP_AGENT_DIR);
  const home = env.HOME || os.homedir();
  const rootName = env.PI_CONFIG_DIR || ".omp";
  const root = path.isAbsolute(rootName) ? rootName : path.join(home, rootName);
  const profile = env.OMP_PROFILE ?? env.PI_PROFILE;
  if (profile && profile !== "default") return path.join(root, "profiles", String(profile), "agent");
  if (env.PI_CODING_AGENT_DIR) return path.resolve(env.PI_CODING_AGENT_DIR);
  return path.join(root, "agent");
}

export function ompModelsPath(env = process.env) {
  if (env.QG_OMP_MODELS) return path.resolve(env.QG_OMP_MODELS);
  const dir = ompAgentDir(env);
  for (const name of ["models.yml", "models.yaml", "models.json"]) {
    const p = path.join(dir, name);
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return path.join(dir, "models.yml");
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * 从 Pi models.json 取 provider 配置（apiKey / baseUrl / models）。
 */
export function loadPiProvider(providerName, env = process.env) {
  if (!providerName) return null;
  const doc = readJson(piModelsPath(env));
  const p = doc?.providers?.[providerName];
  if (!p) return null;
  return {
    name: providerName,
    apiKey: typeof p.apiKey === "string" ? expandPiValue(p.apiKey, env) : "",
    baseUrl: typeof p.baseUrl === "string" ? expandPiValue(p.baseUrl, env) : "",
    models: Array.isArray(p.models) ? p.models.map((m) => m?.id).filter(Boolean) : [],
  };
}

function stripYamlScalar(raw) {
  let v = String(raw ?? "").trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  } else {
    const hash = v.search(/\s#/);
    if (hash >= 0) v = v.slice(0, hash).trim();
  }
  return v;
}

/** Minimal parser for omp models.yml `providers.<id>.{baseUrl,apiKey}` fields. */
export function parseOmpProvidersYaml(text) {
  const lines = String(text || "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^providers:\s*(#.*)?$/.test(l));
  if (start < 0) return {};
  const providers = {};
  let cur = null;
  let providerIndent = null;
  let fieldIndent = null;
  for (let i = start + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    if (/^\S/.test(raw)) break; // dedent to another root key
    const indent = raw.match(/^\s*/)[0].length;
    const line = raw.trim();
    if (cur === null || indent <= providerIndent) {
      const m = /^([A-Za-z0-9_.-]+):\s*(#.*)?$/.exec(line);
      if (!m) {
        cur = null;
        continue;
      }
      cur = m[1];
      providerIndent = indent;
      fieldIndent = null;
      providers[cur] = {};
      continue;
    }
    if (fieldIndent === null) fieldIndent = indent;
    if (indent !== fieldIndent) continue;
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    providers[cur][m[1]] = stripYamlScalar(m[2]);
  }
  return providers;
}

function resolveOmpApiKey(raw, env) {
  const v = String(raw ?? "").trim();
  if (!v) return "";
  if (v.startsWith("!") || v.startsWith("$")) return expandPiValue(v, env);
  // omp models.yml stores the environment variable name (e.g. apiKey: MY_PROVIDER_API_KEY)
  if (/^[A-Z_][A-Z0-9_]*$/.test(v)) {
    const resolved = env?.[v];
    return resolved === undefined ? "" : String(resolved);
  }
  return v;
}

/** Read provider config from omp `models.yml`/`models.yaml`/`models.json`. */
export function loadOmpProvider(providerName, env = process.env) {
  if (!providerName) return null;
  const file = ompModelsPath(env);
  let doc = null;
  try {
    const text = fs.readFileSync(file, "utf8");
    if (/\.json$/i.test(file)) {
      const j = JSON.parse(text);
      doc = j?.providers && typeof j.providers === "object" ? j.providers : null;
    } else {
      doc = parseOmpProvidersYaml(text);
    }
  } catch {
    return null;
  }
  const p = doc?.[providerName];
  if (!p || typeof p !== "object") return null;
  return {
    name: providerName,
    apiKey: typeof p.apiKey === "string" ? resolveOmpApiKey(p.apiKey, env) : "",
    baseUrl: typeof p.baseUrl === "string" ? expandPiValue(p.baseUrl, env) : "",
    models: Array.isArray(p.models) ? p.models.map((m) => m?.id).filter(Boolean) : [],
  };
}

/**
 * 极简解析 ~/.arkcli/config.yaml 的 profiles（只读取 name/api_key/available_api_keys/plan_tier/type）。
 * @returns {{defaultProfile: string, profiles: Array<{name:string, apiKey:string, keys:string[], planTier:string|null, type:string|null}>}}
 */
export function loadArkcliProfiles(env = process.env) {
  const file = arkcliConfigPath(env);
  const out = { defaultProfile: "", profiles: [] };
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  const lines = text.split(/\r?\n/);
  let inProfiles = false;
  /** @type {any} */
  let cur = null;
  let listKey = null;
  for (const raw of lines) {
    if (/^\S/.test(raw)) {
      inProfiles = /^profiles:\s*$/.test(raw);
      listKey = null;
      const m = raw.match(/^default_profile:\s*(.+?)\s*$/);
      if (m) out.defaultProfile = stripQuote(m[1]);
      continue;
    }
    if (inProfiles && /^  ([A-Za-z0-9_.-]+):\s*$/.test(raw)) {
      const name = raw.trim().replace(/:$/, "");
      cur = { name, apiKey: "", keys: [], planTier: null, type: null };
      out.profiles.push(cur);
      listKey = null;
      continue;
    }
    if (!cur) continue;
    if (/^    available_api_keys:\s*$/.test(raw)) {
      listKey = "keys";
      continue;
    }
    if (/^    - /.test(raw) && listKey === "keys") {
      cur.keys.push(stripQuote(raw.replace(/^    - /, "").trim()));
      continue;
    }
    listKey = null;
    const kv = raw.match(/^    ([a-z_]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, valRaw] = kv;
    const val = stripQuote(valRaw.trim());
    if (key === "api_key") cur.apiKey = val;
    else if (key === "plan_tier") cur.planTier = val || null;
    else if (key === "type") cur.type = val || null;
  }
  return out;
}

function stripQuote(v) {
  return String(v).replace(/^["']|["']$/g, "");
}

/**
 * 用 apiKey 匹配 arkcli profile。
 */
export function matchProfileByApiKey(apiKey, env = process.env) {
  if (!apiKey) return null;
  const { profiles } = loadArkcliProfiles(env);
  for (const p of profiles) {
    if (p.apiKey === apiKey || p.keys.includes(apiKey)) return p;
  }
  return null;
}

/**
 * 按配置的 models 映射查找 provider/model 的覆盖项。
 * 支持键：`provider/model`、`provider`、`model`；值如 { profile, limits, provider }。
 */
export function findModelMapping(mapping, providerName, modelId) {
  if (!mapping || typeof mapping !== "object") return null;
  const keys = [];
  if (providerName && modelId) keys.push(`${providerName}/${modelId}`);
  if (providerName) keys.push(providerName);
  if (modelId) keys.push(modelId);
  for (const k of keys) {
    const m = mapping[k];
    if (m && typeof m === "object") return m;
  }
  return null;
}

/**
 * 解析当前实际使用的模型 / Provider 与配额 profile。
 * @param {{env?: Record<string,string|undefined>, config?: any, modelProvider?: string, model?: string}} [opts]
 */
export function resolveModelContext(opts = {}) {
  const env = opts.env ?? process.env;
  const cfg = opts.config ?? {};

  let providerName = opts.modelProvider || env.QG_MODEL_PROVIDER || env.PI_PROVIDER || null;
  let modelId = opts.model || env.QG_MODEL || env.PI_MODEL || null;
  let apiKey = env.QG_MODEL_API_KEY || "";
  let baseUrl = env.QG_MODEL_BASE_URL || "";
  let arkRelevant = true;

  // Claude Code（通过 settings.json env 指定 Ark / 第三方 Anthropic 兼容网关）
  // 进程 env 缺失时回退读取 Claude settings.json 的 env（statusline/hook 子进程可能不继承）
  if (!providerName && !apiKey && !env.PI_PROVIDER) {
    const cSettings = loadClaudeSettingsEnv(env, opts.cwd || env.PWD || null);
    const cBase = env.ANTHROPIC_BASE_URL || cSettings.ANTHROPIC_BASE_URL || "";
    const cKey =
      env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || cSettings.ANTHROPIC_AUTH_TOKEN || cSettings.ANTHROPIC_API_KEY || "";
    const cModel = env.ANTHROPIC_MODEL || cSettings.ANTHROPIC_MODEL || "";
    if (cBase || cKey || cModel) {
      const isArk = /volces\.com|volcengine\.com|\/api\/(plan|coding|v3)\b/i.test(cBase) || /^ark-/.test(cKey);
      arkRelevant = isArk;
      providerName = isArk ? "claude-code-ark" : "claude-code";
      modelId = modelId || cModel || null;
      apiKey = cKey;
      baseUrl = cBase;
    }
  }

  const mapping = findModelMapping(cfg.models, providerName, modelId);

  if (!apiKey) {
    const piProvider = loadPiProvider(providerName, env) ?? loadOmpProvider(providerName, env);
    apiKey = piProvider?.apiKey || "";
    baseUrl = baseUrl || piProvider?.baseUrl || "";
  }

  let profile = null;
  const matched = matchProfileByApiKey(apiKey, env);
  if (matched) profile = matched.name;
  if (!profile && mapping?.profile) profile = String(mapping.profile);

  // 非 Ark 的 provider / 网关（例如 Codex 配置了公司代理 baseUrl + JWT）：视为无配额上下文
  if (arkRelevant && providerName && (baseUrl || apiKey) && !(providerName === "claude-code-ark")) {
    const looksArk =
      /volces\.com|volcengine\.com|\/api\/(plan|coding|v3)\b/i.test(baseUrl || "") ||
      /^ark-/.test(apiKey || "") ||
      Boolean(matched);
    arkRelevant = looksArk;
  }

  const missingApiKey = Boolean(providerName && !apiKey && !profile);
  return {
    providerName,
    modelId,
    apiKey,
    baseUrl,
    mapping,
    profile,
    matchedProfile: matched ? { name: matched.name, planTier: matched.planTier, type: matched.type } : null,
    // 有 providerName 且属于 Ark 配额上下文，但既没解析到 profile（也没有通过配置映射指定
    // profile/allowDefault）时均视为未匹配，避免悄悄回退到 arkcli 默认 profile。
    unmatched: Boolean(arkRelevant && providerName && !profile),
    missingApiKey,
    unmatchedReason: !arkRelevant || !providerName || profile ? null : missingApiKey ? "no-key" : "no-profile",
    arkRelevant,
  };
}
