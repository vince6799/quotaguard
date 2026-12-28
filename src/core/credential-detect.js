/**
 * Detect the active subscription/provider from local credential and auth stores.
 *
 * Priority order (fail-closed when signals conflict):
 *   1. explicit provider id (env/config)
 *   2. active model context (provider/model/apiKey/baseUrl)
 *   3. local credential stores:
 *        - Volcengine Agent Plan: ~/.arkcli/config.yaml profiles (matched by API key)
 *        - Claude Code Pro/Max:   ~/.claude/.credentials.json, ~/.claude.json
 *        - OpenAI Codex:          ~/.codex/auth.json, ~/.codex/config.toml
 *        - Google AI / Gemini:    ~/.gemini/oauth_creds.json, ~/.gemini/settings.json, gcloud ADC
 *   4. baseUrl URL patterns (hostname + path prefix, never raw substring)
 *   5. API key / model id hints (hints only)
 *
 * Never returns secrets: only presence flags, tier/authMode, account suffix and source path.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadArkcliProfiles, matchProfileByApiKey } from "./model-context.js";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function homeOf(env) {
  return env.HOME || os.homedir();
}

export function credentialPaths(env = process.env) {
  const home = homeOf(env);
  const claudeDir = env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  const codexDir = env.CODEX_HOME || path.join(home, ".codex");
  const geminiDir = env.GEMINI_HOME || env.QG_GEMINI_DIR || path.join(home, ".gemini");
  return {
    arkcli: env.QG_ARKCLI_CONFIG || path.join(home, ".arkcli", "config.yaml"),
    claudeDir,
    claudeCredentials: env.QG_CLAUDE_CREDENTIALS || path.join(claudeDir, ".credentials.json"),
    claudeJson: env.QG_CLAUDE_JSON || path.join(home, ".claude.json"),
    claudeSettings: env.QG_CLAUDE_SETTINGS || path.join(claudeDir, "settings.json"),
    codexDir,
    codexAuth: env.QG_CODEX_AUTH || path.join(codexDir, "auth.json"),
    codexConfig: env.QG_CODEX_CONFIG || path.join(codexDir, "config.toml"),
    geminiDir,
    geminiCreds: env.QG_GEMINI_CREDS || path.join(geminiDir, "oauth_creds.json"),
    geminiSettings: env.QG_GEMINI_SETTINGS || path.join(geminiDir, "settings.json"),
    gcloudAdc:
      env.GOOGLE_APPLICATION_CREDENTIALS ||
      path.join(home, ".config", "gcloud", "application_default_credentials.json"),
  };
}

function suffix(v) {
  if (typeof v !== "string" || !v) return null;
  return v.length <= 8 ? v : v.slice(-8);
}

function firstString(...vals) {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function stripQuotes(v) {
  return String(v ?? "").trim().replace(/^["']|["']$/g, "");
}

/** Read a couple of top-level keys from a TOML file without a full parser. */
export function readTomlTopLevel(file) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(raw)) break; // stop before first section table
    const m = raw.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.+?)\s*$/);
    if (!m) continue;
    out[m[1]] = stripQuotes(m[2]);
  }
  return out;
}

export function readClaudeAuth(env = process.env) {
  const p = credentialPaths(env);
  const creds = readJson(p.claudeCredentials);
  const oauth = creds?.claudeAiOauth ?? creds?.oauth ?? creds?.claude_ai_oauth ?? {};
  const hasToken = Boolean(firstString(oauth.accessToken, oauth.access_token, oauth.refreshToken, oauth.refresh_token));
  const claudeJson = readJson(p.claudeJson);
  const account = claudeJson?.oauthAccount && typeof claudeJson.oauthAccount === "object" ? claudeJson.oauthAccount : null;
  const settings = readJson(p.claudeSettings);
  const tier = firstString(
    oauth.subscriptionType,
    oauth.subscription_type,
    oauth.rateLimitTier,
    oauth.plan,
    creds?.subscriptionType,
    account?.subscriptionType,
  );
  const accountId = firstString(account?.accountUuid, account?.accountId, account?.account_id, oauth.accountId);
  const apiKeyConfigured = Boolean(firstString(env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN));
  const configured = hasToken || Boolean(account) || apiKeyConfigured || Boolean(settings?.apiKeyHelper);
  const authMode = hasToken ? "oauth" : apiKeyConfigured ? "api-key" : null;
  let source = null;
  if (hasToken) source = p.claudeCredentials;
  else if (account) source = p.claudeJson;
  return {
    detected: configured,
    subscription: hasToken,
    authMode,
    tier,
    accountSuffix: suffix(accountId),
    model: firstString(env.ANTHROPIC_MODEL, settings?.model),
    source,
  };
}

export function readCodexAuth(env = process.env) {
  const p = credentialPaths(env);
  const auth = readJson(p.codexAuth);
  const tokens = auth?.tokens && typeof auth.tokens === "object" ? auth.tokens : {};
  const hasTokens = Boolean(firstString(tokens.access_token, tokens.refresh_token, tokens.id_token));
  const apiKey = firstString(auth?.OPENAI_API_KEY, auth?.api_key);
  const authMode = firstString(auth?.auth_mode, auth?.authMode) ?? (hasTokens ? "chatgpt" : apiKey ? "api_key" : null);
  const accountId = firstString(tokens.account_id, tokens.accountId, auth?.account_id, auth?.accountId);
  const toml = readTomlTopLevel(p.codexConfig);
  const configured = Boolean(hasTokens || apiKey);
  let source = null;
  if (hasTokens || apiKey) source = p.codexAuth;
  return {
    detected: configured,
    subscription: Boolean(hasTokens) && (authMode === "chatgpt" || authMode === "oauth" || !authMode),
    authMode,
    tier: firstString(auth?.plan_type, auth?.planType),
    accountSuffix: suffix(accountId),
    modelProvider: firstString(toml.model_provider, env.OPENAI_PROVIDER),
    model: firstString(toml.model, env.OPENAI_MODEL),
    source,
  };
}

export function readGeminiAuth(env = process.env) {
  const p = credentialPaths(env);
  const creds = readJson(p.geminiCreds);
  const hasOauth = Boolean(firstString(creds?.access_token, creds?.refresh_token, creds?.accessToken));
  const settings = readJson(p.geminiSettings);
  const adc = readJson(p.gcloudAdc);
  const adcType = firstString(adc?.type);
  const apiKey = firstString(env.GEMINI_API_KEY, env.GOOGLE_API_KEY, settings?.apiKey);
  const authType = firstString(settings?.selectedAuthType, settings?.authType);
  const authMode = hasOauth ? "oauth" : adcType ? `adc:${adcType}` : apiKey ? "api-key" : authType;
  const configured = Boolean(hasOauth || adcType || apiKey);
  let source = null;
  if (hasOauth) source = p.geminiCreds;
  else if (adcType) source = p.gcloudAdc;
  return {
    detected: configured,
    subscription: hasOauth,
    authMode,
    tier: firstString(settings?.subscription, settings?.plan, creds?.subscriptionType),
    accountSuffix: suffix(firstString(adc?.client_id, creds?.account_id)),
    project: firstString(adc?.quota_project_id, settings?.project),
    source,
  };
}

export function readArkcliAuth(env = process.env, apiKey) {
  const cfg = loadArkcliProfiles(env);
  const matched = apiKey ? matchProfileByApiKey(apiKey, env) : null;
  const resolved = matched ?? cfg.profiles.find((p) => p.name === cfg.defaultProfile) ?? null;
  const planProfiles = cfg.profiles.filter((p) => p.type === "agent-plan" || p.type === "coding-plan");
  return {
    detected: cfg.profiles.length > 0,
    subscription: Boolean(planProfiles.length > 0),
    matched: Boolean(matched),
    profile: matched?.name ?? resolved?.name ?? null,
    type: resolved?.type ?? null,
    tier: matched?.planTier ?? resolved?.planTier ?? null,
    source: matched || cfg.profiles.length ? credentialPaths(env).arkcli : null,
  };
}

/** Recognize a provider family from a base URL using hostname + path prefix. */
export function classifyBaseUrl(baseUrl) {
  if (!baseUrl || typeof baseUrl !== "string") return null;
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const p = u.pathname.toLowerCase();
  if (host === "volces.com" || host.endsWith(".volces.com")) {
    if (p.startsWith("/api/plan")) return { family: "volcengine", providerId: "volcengine-agent-plan", subscription: true };
    return { family: "volcengine", providerId: null, subscription: false, reason: "volcengine platform/API endpoint (no /api/plan prefix)" };
  }
  if (host === "anthropic.com" || host.endsWith(".anthropic.com")) {
    return { family: "anthropic", providerId: "claude-code-subscription", subscription: true };
  }
  if (host === "chatgpt.com" || host.endsWith(".chatgpt.com") || host === "api.openai.com") {
    return { family: "openai", providerId: "codex-subscription", subscription: true };
  }
  if (
    host === "generativelanguage.googleapis.com" ||
    host === "cloudcode-pa.googleapis.com" ||
    host === "aiplatform.googleapis.com"
  ) {
    return { family: "google", providerId: "google-ai-subscription", subscription: host !== "aiplatform.googleapis.com" };
  }
  return { family: null, providerId: null, subscription: false, reason: "unknown baseUrl (proxy or custom gateway?)" };
}

function familyFromModelProvider(name) {
  if (!name) return null;
  const n = String(name).toLowerCase();
  if (/(anthropic|claude)/.test(n)) return "anthropic";
  if (/(openai|codex|chatgpt)/.test(n)) return "openai";
  if (/(google|gemini|vertex)/.test(n)) return "google";
  if (/(volc|ark|agent-plan|coding-plan)/.test(n)) return "volcengine";
  return null;
}

function familyFromModelId(id) {
  if (!id) return null;
  const n = String(id).toLowerCase();
  if (n.startsWith("claude")) return "anthropic";
  if (/^(gpt|codex|o1|o3|o4)/.test(n)) return "openai";
  if (n.startsWith("gemini")) return "google";
  return null;
}

function familyFromKey(key) {
  if (!key) return null;
  if (key.startsWith("ark-")) return "volcengine";
  if (key.startsWith("sk-ant-")) return "anthropic";
  if (key.startsWith("sk-")) return "openai";
  if (key.startsWith("AIza")) return "google";
  return null;
}

/**
 * Detect the active provider/subscription using runtime model context + local auth stores.
 * @param {{env?: Record<string,string|undefined>, providerId?: string, modelProvider?: string, model?: string, apiKey?: string, baseUrl?: string}} opts
 */
export function detectProviderSubscription(opts = {}) {
  const env = opts.env ?? process.env;
  const modelProvider = opts.modelProvider ?? env.QG_MODEL_PROVIDER ?? env.PI_PROVIDER ?? null;
  const model = opts.model ?? env.QG_MODEL ?? env.PI_MODEL ?? null;
  const apiKey = opts.apiKey ?? env.QG_MODEL_API_KEY ?? "";
  const baseUrl = opts.baseUrl ?? env.QG_MODEL_BASE_URL ?? "";

  const urlClass = classifyBaseUrl(baseUrl);
  const famProvider = familyFromModelProvider(modelProvider);
  const famModel = familyFromModelId(model);
  const famKey = familyFromKey(apiKey);
  const explicit = opts.providerId ?? env.QG_PROVIDER ?? env.AFP_PROVIDER ?? null;
  const signals = [];
  if (explicit) signals.push(`explicit=${explicit}`);
  if (modelProvider) signals.push(`modelProvider=${modelProvider}`);
  if (model) signals.push(`model=${model}`);
  if (urlClass?.family) signals.push(`baseUrl=${urlClass.family}`);
  if (famKey) signals.push(`keyPrefix=${famKey}`);
  if (famProvider) signals.push(`modelProviderFamily=${famProvider}`);
  if (famModel) signals.push(`modelFamily=${famModel}`);

  const credentialStores = {
    volcengine: readArkcliAuth(env, apiKey),
    anthropic: readClaudeAuth(env),
    openai: readCodexAuth(env),
    google: readGeminiAuth(env),
  };

  const family = urlClass?.family ?? famProvider ?? famKey ?? famModel ?? null;
  let providerId = null;
  let confidence = "low";
  let reason = "";
  let auth = null;
  let subscription = false;

  if (!family) {
    reason = "no provider signal from model context/baseUrl/key; not guessing";
  } else if (family === "volcengine") {
    auth = credentialStores.volcengine;
    const matched = Boolean(apiKey) && auth.matched;
    const profileType = auth.type;
    if (matched && (profileType === "agent-plan" || profileType === null)) {
      providerId = "volcengine-agent-plan";
      subscription = true;
      confidence = "high";
      reason = `API key matches arkcli profile "${auth.profile}"${auth.tier ? ` (tier=${auth.tier})` : ""}`;
    } else if (profileType === "coding-plan") {
      providerId = "volcengine-coding-plan";
      subscription = true;
      confidence = "medium";
      reason = `arkcli profile "${auth.profile}" is coding-plan`;
    } else if (auth.matched === false && apiKey) {
      reason = "volcengine API key matches no arkcli profile";
    } else if (!apiKey && auth.profile) {
      reason = `no active API key; arkcli profile "${auth.profile}" available`;
    } else {
      reason = "volcengine baseUrl/provider without matching arkcli profile";
    }
    if (providerId && explicit && explicit !== providerId && explicit !== "volcengine") {
      confidence = "medium";
      reason += `; explicit provider "${explicit}" differs`;
    }
  } else if (family === "anthropic") {
    auth = credentialStores.anthropic;
    if (auth.subscription) {
      providerId = "claude-code-subscription";
      subscription = true;
      confidence = "high";
      reason = `Claude Code OAuth credentials found${auth.tier ? ` (tier=${auth.tier})` : ""}`;
    } else if (auth.authMode === "api-key") {
      reason = "Anthropic API key configured (not a Claude Pro/Max subscription)";
    } else if (apiKey.startsWith("sk-ant-")) {
      reason = "Anthropic API key (not a Claude Pro/Max subscription)";
    } else {
      reason = "no Claude Code credentials found";
    }
  } else if (family === "openai") {
    auth = credentialStores.openai;
    if (auth.subscription) {
      providerId = "codex-subscription";
      subscription = true;
      confidence = "high";
      reason = `Codex ChatGPT auth found (${auth.authMode ?? "chatgpt"})${auth.accountSuffix ? ` account=…${auth.accountSuffix}` : ""}`;
    } else if (auth.authMode === "api_key" || famKey === "openai") {
      reason = "OpenAI API key configured (not a ChatGPT/Codex subscription)";
    } else {
      reason = "no Codex ChatGPT credentials found";
    }
  } else if (family === "google") {
    auth = credentialStores.google;
    if (auth.subscription) {
      providerId = "google-ai-subscription";
      subscription = true;
      confidence = "high";
      reason = "Gemini OAuth credentials found";
    } else if (auth.authMode?.startsWith("adc:")) {
      reason = "Google Application Default Credentials (platform billing, not Google AI Pro/Ultra subscription)";
    } else if (auth.authMode === "api-key" || famKey === "google") {
      reason = "Google API key configured (not a Google AI Pro/Ultra subscription)";
    } else {
      reason = "no Gemini OAuth credentials found";
    }
  }

  return {
    providerId,
    family,
    modelProvider,
    model,
    subscription,
    confidence,
    reason,
    signals,
    auth: auth
      ? {
          authMode: auth.authMode ?? null,
          tier: auth.tier ?? null,
          tierLabel: auth.tier ?? null,
          accountSuffix: auth.accountSuffix ?? null,
          profile: auth.profile ?? null,
          source: auth.source ?? null,
        }
      : null,
    credentials: credentialStores,
  };
}

export function formatDetectedProvider(d) {
  if (!d) return "detectedProvider: (none)";
  const parts = [
    `provider=${d.providerId ?? "(none)"}`,
    `family=${d.family ?? "?"}`,
    `subscription=${d.subscription ? "yes" : "no"}`,
    `confidence=${d.confidence}`,
  ];
  if (d.auth?.authMode) parts.push(`auth=${d.auth.authMode}`);
  if (d.auth?.tier) parts.push(`tier=${d.auth.tier}`);
  if (d.auth?.profile) parts.push(`profile=${d.auth.profile}`);
  if (d.auth?.accountSuffix) parts.push(`account=…${d.auth.accountSuffix}`);
  if (d.auth?.source) parts.push(`source=${d.auth.source}`);
  const line = `detectedProvider: ${parts.join(" ")}`;
  return d.reason ? `${line} (${d.reason})` : line;
}
