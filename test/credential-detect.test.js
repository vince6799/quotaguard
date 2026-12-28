import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { classifyBaseUrl, credentialPaths, detectProviderSubscription, formatDetectedProvider } from "../src/core/credential-detect.js";
import { main } from "../src/cli.js";

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "qg-detect-"));
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CODEX_HOME: path.join(home, ".codex"),
    GEMINI_HOME: path.join(home, ".gemini"),
  };
  return { home, env };
}

function capture() {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d.toString()));
  err.on("data", (d) => (stderr += d.toString()));
  return { stdout: out, stderr: err, text: () => ({ stdout, stderr }) };
}

test("credentialPaths 尊重各 agent 环境变量覆盖", () => {
  const { home, env } = sandbox();
  const p = credentialPaths(env);
  assert.equal(p.claudeCredentials, path.join(home, ".claude/.credentials.json"));
  assert.equal(p.codexAuth, path.join(home, ".codex/auth.json"));
  assert.equal(p.geminiCreds, path.join(home, ".gemini/oauth_creds.json"));
  assert.match(p.arkcli, /\.arkcli\/config\.yaml$/);
});

test("detect: Claude Code OAuth → claude-code-subscription", () => {
  const { home, env } = sandbox();
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".claude/.credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "tok", refreshToken: "ref", subscriptionType: "max" } }),
  );
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "acct-uuid-12345678" } }));
  const d = detectProviderSubscription({ env, modelProvider: "anthropic", model: "claude-sonnet-4", baseUrl: "https://api.anthropic.com" });
  assert.equal(d.providerId, "claude-code-subscription");
  assert.equal(d.family, "anthropic");
  assert.equal(d.subscription, true);
  assert.equal(d.confidence, "high");
  assert.equal(d.auth.authMode, "oauth");
  assert.equal(d.auth.tier, "max");
  assert.equal(d.auth.accountSuffix, "12345678");
  assert.equal(formatDetectedProvider(d).includes("claude-code-subscription"), true);
});

test("detect: Anthropic API key only is not a Claude subscription", () => {
  const { env } = sandbox();
  const d = detectProviderSubscription({
    env: { ...env, ANTHROPIC_API_KEY: "sk-ant-api" },
    modelProvider: "anthropic",
    baseUrl: "https://api.anthropic.com",
  });
  assert.equal(d.providerId, null);
  assert.equal(d.subscription, false);
  assert.match(d.reason, /API key/);
});

test("detect: Codex ChatGPT auth → codex-subscription; API key only is not subscription", () => {
  const { home, env } = sandbox();
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".codex/auth.json"),
    JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "tok", refresh_token: "ref", account_id: "acct-abcdef1234" } }),
  );
  fs.writeFileSync(path.join(home, ".codex/config.toml"), 'model_provider = "openai"\nmodel = "gpt-5-codex"\n');
  const d = detectProviderSubscription({ env, modelProvider: "openai", model: "gpt-5-codex", baseUrl: "https://chatgpt.com/backend-api" });
  assert.equal(d.providerId, "codex-subscription");
  assert.equal(d.family, "openai");
  assert.equal(d.subscription, true);
  assert.equal(d.confidence, "high");
  assert.equal(d.auth.authMode, "chatgpt");
  assert.equal(d.auth.accountSuffix, "cdef1234");

  const sb2 = sandbox();
  fs.mkdirSync(path.join(sb2.home, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(sb2.home, ".codex/auth.json"), JSON.stringify({ OPENAI_API_KEY: "sk-proj-xxx" }));
  const api = detectProviderSubscription({ env: sb2.env, modelProvider: "openai", baseUrl: "https://api.openai.com" });
  assert.equal(api.providerId, null);
  assert.equal(api.subscription, false);
  assert.match(api.reason, /API key/);
});

test("detect: Gemini OAuth → google-ai-subscription; ADC only is platform billing", () => {
  const { home, env } = sandbox();
  fs.mkdirSync(path.join(home, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(home, ".gemini/oauth_creds.json"), JSON.stringify({ access_token: "tok" }));
  const d = detectProviderSubscription({
    env,
    modelProvider: "google",
    model: "gemini-2.5-pro",
    baseUrl: "https://cloudcode-pa.googleapis.com",
  });
  assert.equal(d.providerId, "google-ai-subscription");
  assert.equal(d.family, "google");
  assert.equal(d.subscription, true);
  assert.equal(d.confidence, "high");

  const sb2 = sandbox();
  fs.mkdirSync(path.join(sb2.home, ".config/gcloud"), { recursive: true });
  fs.writeFileSync(path.join(sb2.home, ".config/gcloud/application_default_credentials.json"), JSON.stringify({ type: "service_account" }));
  const adc = detectProviderSubscription({ env: sb2.env, baseUrl: "https://aiplatform.googleapis.com" });
  assert.equal(adc.providerId, null);
  assert.equal(adc.subscription, false);
  assert.match(adc.reason, /ADC|Application Default/);
});

test("detect: Volcengine API key matches arkcli profile → volcengine-agent-plan", () => {
  const { home, env } = sandbox();
  const arkcli = path.join(home, "arkcli.yaml");
  fs.writeFileSync(
    arkcli,
    ["default_profile: p1", "profiles:", "  p1:", "    api_key: ark-key-1", "    available_api_keys:", "    - ark-key-1", "    plan_tier: medium", "    type: agent-plan", ""].join("\n"),
  );
  const d = detectProviderSubscription({
    env: { ...env, QG_ARKCLI_CONFIG: arkcli },
    modelProvider: "agent-plan-mid",
    apiKey: "ark-key-1",
    baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3",
  });
  assert.equal(d.providerId, "volcengine-agent-plan");
  assert.equal(d.family, "volcengine");
  assert.equal(d.subscription, true);
  assert.equal(d.auth.profile, "p1");
  assert.equal(d.auth.tier, "medium");
  assert.equal(d.confidence, "high");

  const unmatched = detectProviderSubscription({
    env: { ...env, QG_ARKCLI_CONFIG: arkcli },
    modelProvider: "agent-plan-med",
    apiKey: "ark-other-key",
    baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3",
  });
  assert.equal(unmatched.providerId, null);
  assert.match(unmatched.reason, /matches no arkcli profile/);
});

test("classifyBaseUrl: hostname + path prefix, rejects spoofed hosts and proxies", () => {
  assert.equal(classifyBaseUrl("https://ark.cn-beijing.volces.com/api/plan/v3").providerId, "volcengine-agent-plan");
  assert.equal(classifyBaseUrl("https://ark.cn-beijing.volces.com/api/v3").providerId, null);
  assert.equal(classifyBaseUrl("https://api.anthropic.com/v1").providerId, "claude-code-subscription");
  assert.equal(classifyBaseUrl("https://api.anthropic.com.evil.example/v1").family, null);
  assert.equal(classifyBaseUrl("https://chatgpt.com/backend-api").providerId, "codex-subscription");
  assert.equal(classifyBaseUrl("https://proxy.internal/v1").family, null);
  assert.equal(classifyBaseUrl("not a url"), null);
});

test("qg config 展示 detectedProvider 行与 JSON 字段", async () => {
  const { home, env } = sandbox();
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude/.credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "tok", subscriptionType: "pro" } }));
  const io = capture();
  const code = await main(["config"], {
    ...io,
    env: { ...env, QG_PROVIDER: "volcengine-agent-plan", QG_MODEL_PROVIDER: "anthropic", QG_MODEL: "claude-sonnet-4", QG_MODEL_BASE_URL: "https://api.anthropic.com/v1" },
  });
  assert.equal(code, 0);
  assert.match(io.text().stdout, /detectedProvider: provider=claude-code-subscription/);
  const io2 = capture();
  const code2 = await main(["config", "--format", "json"], {
    ...io2,
    env: { ...env, QG_MODEL_PROVIDER: "anthropic", QG_MODEL: "claude-sonnet-4" },
  });
  assert.equal(code2, 0);
  const doc = JSON.parse(io2.text().stdout);
  assert.equal(doc.detectedProvider.providerId, "claude-code-subscription");
  assert.equal(doc.detectedProvider.auth.tier, "pro");
});
