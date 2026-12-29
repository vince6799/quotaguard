import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  arkcliConfigPath,
  expandPiValue,
  findModelMapping,
  loadArkcliProfiles,
  loadPiProvider,
  matchProfileByApiKey,
  ompAgentDir,
  ompModelsPath,
  parseOmpProvidersYaml,
  loadOmpProvider,
  piModelsPath,
  resolveModelContext,
} from "../src/core/model-context.js";
import { applyLimits, resolveLimits } from "../src/core/limits.js";
import { evaluate, formatLine } from "../src/core/policy.js";
import { query, parseUsageJson, ARKCLI_ARGS } from "../src/providers/volcengine.js";
import { registerProvider } from "../src/providers/interface.js";
import { main } from "../src/cli.js";

const readFixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const snap = (name) => parseUsageJson(readFixture(name), 1_700_000_000_000);

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEnv() {
  const dir = tmpDir("qg-model-");
  const arkcliCfg = path.join(dir, "arkcli-config.yaml");
  fs.writeFileSync(
    arkcliCfg,
    [
      "lang: zh_cn",
      "default_profile: agent-plan-small",
      "profiles:",
      "  agent-plan-small:",
      "    tenant: volc",
      "    api_key: ark-small-key",
      "    available_api_keys:",
      "    - ark-small-key",
      "    plan_tier: small",
      "    type: agent-plan",
      "  agent-plan-medium:",
      "    tenant: volc",
      "    api_key: ark-medium-key",
      "    available_api_keys:",
      "    - ark-medium-key",
      "    - ark-medium-extra",
      "    plan_tier: medium",
      "    type: agent-plan",
      "  platform_cn:",
      "    type: platform",
      "",
    ].join("\n"),
  );
  const piModels = path.join(dir, "models.json");
  fs.writeFileSync(
    piModels,
    JSON.stringify({
      providers: {
        "agent-plan": {
          apiKey: "ark-small-key",
          baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3",
          models: [{ id: "doubao-seed-2.2-turbo" }],
        },
        "agent-plan-mid": {
          apiKey: "ark-medium-key",
          baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3",
          models: [{ id: "deepseek-v4.1-flash-economy" }],
        },
      },
    }),
  );
  const constCfg = path.join(dir, "qg-config.json");
  return { dir, arkcliCfg, piModels, constCfg, env: { QG_ARKCLI_CONFIG: arkcliCfg, QG_PI_MODELS: piModels, HOME: dir } };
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

test("arkcli config 解析与默认路径", () => {
  const { env } = makeEnv();
  assert.equal(piModelsPath(env), env.QG_PI_MODELS);
  assert.equal(arkcliConfigPath(env), env.QG_ARKCLI_CONFIG);
  assert.match(arkcliConfigPath({ HOME: "/h" }), /\.arkcli\/config\.yaml$/);
  assert.match(piModelsPath({ HOME: "/h" }), /\.pi\/agent\/models\.json$/);

  const cfg = loadArkcliProfiles(env);
  assert.equal(cfg.defaultProfile, "agent-plan-small");
  assert.equal(cfg.profiles.length, 3);
  assert.deepEqual(
    cfg.profiles.map((p) => [p.name, p.planTier, p.type]),
    [
      ["agent-plan-small", "small", "agent-plan"],
      ["agent-plan-medium", "medium", "agent-plan"],
      ["platform_cn", null, "platform"],
    ],
  );
  assert.deepEqual(cfg.profiles[1].keys, ["ark-medium-key", "ark-medium-extra"]);

  assert.equal(matchProfileByApiKey("ark-medium-extra", env)?.name, "agent-plan-medium");
  assert.equal(matchProfileByApiKey("ark-unknown", env), null);
});

test("resolveModelContext：Pi 实际模型 Provider 的 Key 匹配到对应 profile", () => {
  const { env } = makeEnv();
  const ctx = resolveModelContext({ env: { ...env, PI_PROVIDER: "agent-plan-mid", PI_MODEL: "deepseek-v4.1-flash-economy" } });
  assert.equal(ctx.providerName, "agent-plan-mid");
  assert.equal(ctx.modelId, "deepseek-v4.1-flash-economy");
  assert.equal(ctx.profile, "agent-plan-medium");
  assert.equal(ctx.matchedProfile.planTier, "medium");
  assert.equal(ctx.unmatched, false);
  assert.equal(ctx.apiKey, "ark-medium-key");

  // 小档位 provider → small profile
  const small = resolveModelContext({ env: { ...env, PI_PROVIDER: "agent-plan", PI_MODEL: "doubao-seed-2.2-turbo" } });
  assert.equal(small.profile, "agent-plan-small");
  assert.equal(small.matchedProfile.planTier, "small");
});

test("resolveModelContext：未匹配到 profile 时标记 unmatched，配置映射可指定 profile/limits", () => {
  const { env } = makeEnv();
  const unknownEnv = { ...env, QG_MODEL_PROVIDER: "agent-plan-mid", QG_MODEL_API_KEY: "ark-nobody-key" };
  const ctx = resolveModelContext({ env: unknownEnv });
  assert.equal(ctx.unmatched, true);
  assert.equal(ctx.profile, null);

  const mapped = resolveModelContext({
    env: unknownEnv,
    config: {
      models: {
        "agent-plan-mid/deepseek-v4.1-flash-economy": {
          profile: "agent-plan-medium",
          limits: { fiveHour: { total: 10000 } },
        },
      },
    },
    model: "deepseek-v4.1-flash-economy",
  });
  assert.equal(mapped.profile, "agent-plan-medium");
  assert.equal(mapped.unmatched, false);
  assert.deepEqual(mapped.mapping.limits, { fiveHour: { total: 10000 } });

  assert.deepEqual(findModelMapping({ "provider/model": { a: 1 } }, "provider", "model"), { a: 1 });
  assert.deepEqual(findModelMapping({ provider: { b: 2 } }, "provider", "model"), { b: 2 });
  assert.equal(findModelMapping(null, "p", "m"), null);
});

test("expandPiValue：支持 $NAME / ${NAME} / $$ / $! 与 !command 插值", () => {
  const env = { ARK_TEST_KEY: "ark-expanded-key", EMPTY_KEY: "" };
  assert.equal(expandPiValue("ark-literal", env), "ark-literal");
  assert.equal(expandPiValue("$ARK_TEST_KEY", env), "ark-expanded-key");
  assert.equal(expandPiValue("pre-${ARK_TEST_KEY}-post", env), "pre-ark-expanded-key-post");
  assert.equal(expandPiValue("$EMPTY_KEY", env), "");
  assert.equal(expandPiValue("$MISSING_VAR", env), "");
  assert.equal(expandPiValue("$$NOT_A_VAR $!", env), "$NOT_A_VAR !");
  assert.equal(expandPiValue("!printf 'ark-cmd-key\\n'", env), "ark-cmd-key");
});

test("resolveModelContext：models.json 中 $ENV / !command 形式的 apiKey 能解析并匹配 profile", () => {
  const { dir, arkcliCfg } = makeEnv();
  const piModels = path.join(dir, "models-interp.json");
  fs.writeFileSync(
    piModels,
    JSON.stringify({
      providers: {
        "agent-plan-mid": { apiKey: "$ARK_MID_KEY", baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3", models: [{ id: "m" }] },
        "agent-plan-cmd": { apiKey: "!printf 'ark-medium-extra'", baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3", models: [{ id: "m" }] },
      },
    }),
  );
  const env = { QG_ARKCLI_CONFIG: arkcliCfg, QG_PI_MODELS: piModels, HOME: dir, ARK_MID_KEY: "ark-medium-key" };

  const byEnv = resolveModelContext({ env: { ...env, PI_PROVIDER: "agent-plan-mid", PI_MODEL: "m" } });
  assert.equal(byEnv.apiKey, "ark-medium-key");
  assert.equal(byEnv.profile, "agent-plan-medium");
  assert.equal(byEnv.unmatched, false);

  const byCmd = resolveModelContext({ env: { ...env, PI_PROVIDER: "agent-plan-cmd", PI_MODEL: "m" } });
  assert.equal(byCmd.apiKey, "ark-medium-extra");
  assert.equal(byCmd.profile, "agent-plan-medium");
});

test("resolveModelContext：有 providerName 但解析不到 API Key → unmatched（不回退默认 profile）", () => {
  const { env } = makeEnv();
  const ctx = resolveModelContext({ env: { ...env, PI_PROVIDER: "provider-not-in-models", QG_MODEL_API_KEY: "" } });
  assert.equal(ctx.apiKey, "");
  assert.equal(ctx.unmatched, true);
  assert.equal(ctx.missingApiKey, true);
  assert.equal(ctx.unmatchedReason, "no-key");
});

test("cli: 无法解析实际模型 API Key → 报错退出 1（不回退默认 profile 额度）", async () => {
  const { dir, env } = makeEnv();
  const emptyModels = path.join(dir, "models-empty.json");
  fs.writeFileSync(emptyModels, JSON.stringify({ providers: { "agent-plan": { models: [{ id: "m" }] } } }));
  const io = capture();
  const code = await main(["check"], {
    ...io,
    env: { ...env, QG_PI_MODELS: emptyModels, PI_PROVIDER: "agent-plan", PI_MODEL: "m", QG_CONFIG: path.join(dir, "none.json") },
  });
  assert.equal(code, 1);
  assert.match(io.text().stderr, /cannot resolve API key for active model provider "agent-plan"/);

  // models.json 有该 provider 但没有 apiKey → 同样不能回退默认 profile
  const noKeyModels = path.join(dir, "models-no-key.json");
  fs.writeFileSync(noKeyModels, JSON.stringify({ providers: { "agent-plan": { models: [{ id: "m" }] } } }));
  const io2 = capture();
  const code2 = await main(["check"], {
    ...io2,
    env: { ...env, QG_PI_MODELS: noKeyModels, PI_PROVIDER: "agent-plan", PI_MODEL: "m", QG_CONFIG: path.join(dir, "none2.json") },
  });
  assert.equal(code2, 1);
  assert.match(io2.text().stderr, /cannot resolve API key for active model provider/);
});

test("limits：env 优先于配置，别名与非法值", () => {
  assert.deepEqual(resolveLimits({ QG_5H_TOTAL: "10000", QG_WEEKLY_TOTAL: "35000" }), {
    fiveHour: 10000,
    weekly: 35000,
    monthly: null,
  });
  assert.deepEqual(resolveLimits({ QG_MONTH_TOTAL: "100000" }), { fiveHour: null, weekly: null, monthly: 100000 });
  assert.deepEqual(
    resolveLimits({ QG_5H_TOTAL: "bad" }, { fiveHour: { total: 10000 }, weekly: 35000, month: 100000 }),
    { fiveHour: 10000, weekly: 35000, monthly: 100000 },
  );
  assert.deepEqual(resolveLimits({ QG_5H_LIMIT: "9000" }, { fiveHour: 10000 }), { fiveHour: 9000, weekly: null, monthly: null });
  assert.deepEqual(resolveLimits({ QG_5H_TOTAL: "0" }, { fiveHour: 10000 }), { fiveHour: 10000, weekly: null, monthly: null });
});

test("limits：applyLimits 按新 total 重算 percent（1w 限制场景）", () => {
  const raw = snap("hard.json"); // 5h 1740/2000 = 87%
  const limited = applyLimits(raw, { fiveHour: 10000, weekly: null, monthly: null });
  assert.equal(limited.periods.fiveHour.total, 10000);
  assert.equal(limited.periods.fiveHour.used, 1740);
  assert.equal(limited.periods.fiveHour.percent, 17.4);
  assert.equal(raw.periods.fiveHour.total, 2000, "不得修改原始快照");

  const policy = evaluate(limited, { env: {} });
  assert.equal(policy.level, "ok");
  assert.equal(policy.exitCode, 0);
  assert.equal(formatLine(limited, policy), "QG 5h 17% (1740/10000) · wk 60%");

  // 无 used 时按旧百分比推算
  const pctOnly = {
    provider: "p",
    tier: "?",
    periods: { fiveHour: { label: "5h", total: 2000, percent: 50 }, weekly: null, monthly: null },
    fetchedAt: 0,
  };
  const rec = applyLimits(pctOnly, { fiveHour: 10000, weekly: null, monthly: null });
  assert.equal(rec.periods.fiveHour.used, 1000);
  assert.equal(rec.periods.fiveHour.percent, 10);
});

test("volcengine query: 指定 profile 时传入 --profile", async () => {
  let captured;
  const exec = async (bin, args, opts) => {
    captured = { bin, args, opts };
    return { stdout: readFixture("ok.json"), stderr: "" };
  };
  await query({ env: {}, exec, bin: "arkcli", profile: "agent-plan-medium" });
  assert.deepEqual(captured.args, [...ARKCLI_ARGS, "--profile", "agent-plan-medium"]);
});

test("cli: 实际模型 Key 未匹配 profile → 报错退出 1（不展示错误订阅额度）", async () => {
  const { env } = makeEnv();
  const io = capture();
  const code = await main(["check"], {
    ...io,
    env: { ...env, QG_MODEL_PROVIDER: "agent-plan-mid", QG_MODEL_API_KEY: "ark-unknown-key" },
  });
  assert.equal(code, 1);
  assert.match(io.text().stderr, /does not match any arkcli profile/);
  assert.match(io.text().stderr, /agent-plan-mid/);
});

test("cli: 通过 provider + limits 覆盖按 1w 重算（模拟 medium 订阅额度）", async () => {
  registerProvider({
    id: "test-limits-provider",
    label: "Test limits",
    query: async () => snap("hard.json"),
  });
  const io = capture();
  const code = await main(["check", "--format", "line"], {
    ...io,
    env: { QG_PROVIDER: "test-limits-provider", QG_5H_TOTAL: "10000", QG_CACHE_TTL: "0" },
  });
  assert.equal(code, 0);
  assert.equal(io.text().stdout.trim(), "QG 5h 17% (1740/10000) · wk 60%");

  const io2 = capture();
  const code2 = await main(["config", "--format", "json"], {
    ...io2,
    env: { QG_PROVIDER: "test-limits-provider", QG_5H_TOTAL: "10000" },
  });
  assert.equal(code2, 0);
  const doc = JSON.parse(io2.text().stdout);
  assert.equal(doc.limits.fiveHour, 10000);
});


test("omp 模型配置：agent 目录解析与 models.yml provider 解析", () => {
  const { dir, arkcliCfg } = makeEnv();
  // ompAgentDir 优先级
  assert.equal(ompAgentDir({ HOME: "/h" }), "/h/.omp/agent");
  assert.equal(ompAgentDir({ HOME: "/h", PI_CONFIG_DIR: ".omp-alt" }), "/h/.omp-alt/agent");
  assert.equal(ompAgentDir({ HOME: "/h", OMP_PROFILE: "work" }), "/h/.omp/profiles/work/agent");
  assert.equal(ompAgentDir({ HOME: "/h", PI_CODING_AGENT_DIR: "/custom/agent" }), "/custom/agent");
  assert.equal(ompAgentDir({ HOME: "/h", OMP_PROFILE: "work", PI_CODING_AGENT_DIR: "/custom/agent" }), "/h/.omp/profiles/work/agent");

  const ompDir = path.join(dir, ".omp/agent");
  fs.mkdirSync(ompDir, { recursive: true });
  fs.writeFileSync(
    path.join(ompDir, "models.yml"),
    [
      "providers:",
      "   omp-agent-plan:",
      "      baseUrl: https://ark.cn-beijing.volces.com/api/plan/v3",
      "      apiKey: OMP_TEST_API_KEY",
      "      models:",
      "         - id: deepseek-v4.1-flash-economy",
      "   omp-literal:",
      "      baseUrl: https://example.com/v1",
      "      apiKey: ark-medium-extra",
      "",
    ].join("\n"),
  );
  const env = { HOME: dir, QG_ARKCLI_CONFIG: arkcliCfg, OMP_TEST_API_KEY: "ark-medium-key" };
  assert.equal(ompModelsPath(env), path.join(ompDir, "models.yml"));
  const parsed = parseOmpProvidersYaml(fs.readFileSync(ompModelsPath(env), "utf8"));
  assert.equal(parsed["omp-agent-plan"].apiKey, "OMP_TEST_API_KEY");

  const loaded = loadOmpProvider("omp-agent-plan", env);
  assert.equal(loaded.apiKey, "ark-medium-key");
  assert.equal(loaded.baseUrl, "https://ark.cn-beijing.volces.com/api/plan/v3");
  assert.equal(loadOmpProvider("omp-literal", env).apiKey, "ark-medium-extra");

  const ctx = resolveModelContext({ env: { ...env, PI_PROVIDER: "omp-agent-plan", PI_MODEL: "deepseek-v4.1-flash-economy" } });
  assert.equal(ctx.providerName, "omp-agent-plan");
  assert.equal(ctx.apiKey, "ark-medium-key");
  assert.equal(ctx.profile, "agent-plan-medium");
  assert.equal(ctx.unmatched, false);
});

test("Claude Code：ANTHROPIC_* 环境变量识别 Ark 与实际 Key，第三方网关视为无配额", () => {
  const { env } = makeEnv();
  // Ark Agent Plan（medium key）
  const ark = resolveModelContext({
    env: { ...env, ANTHROPIC_BASE_URL: "https://ark.cn-beijing.volces.com/api/plan", ANTHROPIC_AUTH_TOKEN: "ark-medium-key", ANTHROPIC_MODEL: "deepseek-v4.1-flash-economy" },
  });
  assert.equal(ark.providerName, "claude-code-ark");
  assert.equal(ark.modelId, "deepseek-v4.1-flash-economy");
  assert.equal(ark.profile, "agent-plan-medium");
  assert.equal(ark.arkRelevant, true);
  assert.equal(ark.unmatched, false);

  // 非 Ark 网关（公司代理 JWT）→ 无配额相关，不应报错
  const nonArk = resolveModelContext({
    env: { ...env, ANTHROPIC_BASE_URL: "https://api.rdsec.trendmicro.com/prod/aiendpoint/", ANTHROPIC_AUTH_TOKEN: "eyJhbGciOi.payload.sig", ANTHROPIC_MODEL: "claude-opus-5-5" },
  });
  assert.equal(nonArk.providerName, "claude-code");
  assert.equal(nonArk.arkRelevant, false);
  assert.equal(nonArk.unmatched, false);
});

test("cli: Claude Code 非 Ark 网关 → 不展示（exit 0 无输出）", async () => {
  const io = capture();
  const code = await main(["check", "--format", "line"], {
    ...io,
    env: {
      ANTHROPIC_BASE_URL: "https://api.rdsec.trendmicro.com/prod/aiendpoint/",
      ANTHROPIC_AUTH_TOKEN: "not-ark-jwt",
      ANTHROPIC_MODEL: "claude-opus-5-5",
      HOME: "/nonexistent-home-for-qg-test",
    },
  });
  assert.equal(code, 0);
  assert.equal(io.text().stdout, "");
});

test("Claude settings.json env 回退：Ark 配置在 statusline 不继承 env 时仍可识别", () => {
  const { dir, arkcliCfg } = makeEnv();
  const claudeDir = path.join(dir, "claude-cfg");
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.writeFileSync(
    path.join(claudeDir, "settings.json"),
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: "https://ark.cn-beijing.volces.com/api/plan",
        ANTHROPIC_AUTH_TOKEN: "ark-medium-key",
        ANTHROPIC_MODEL: "deepseek-v4.1-flash-economy",
        QG_CONFIG: path.join(dir, "custom-qg.json"),
      },
    }),
  );
  const env = { HOME: dir, CLAUDE_CONFIG_DIR: claudeDir, QG_ARKCLI_CONFIG: arkcliCfg };
  const ctx = resolveModelContext({ env });
  assert.equal(ctx.providerName, "claude-code-ark");
  assert.equal(ctx.profile, "agent-plan-medium");
  assert.equal(ctx.arkRelevant, true);
  assert.equal(ctx.unmatched, false);

  // 非 Ark settings（公司网关）
  fs.writeFileSync(
    path.join(claudeDir, "settings.json"),
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: "https://api.rdsec.trendmicro.com/prod/aiendpoint/",
        ANTHROPIC_AUTH_TOKEN: "not-ark-jwt",
      },
    }),
  );
  const nonArk = resolveModelContext({ env });
  assert.equal(nonArk.arkRelevant, false);
  assert.equal(nonArk.unmatched, false);

  // 进程 env 优先于 settings.json
  fs.writeFileSync(
    path.join(claudeDir, "settings.json"),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://api.rdsec.trendmicro.com/prod/aiendpoint/", ANTHROPIC_AUTH_TOKEN: "jwt" } }),
  );
  const override = resolveModelContext({
    env: { ...env, ANTHROPIC_BASE_URL: "https://ark.cn-beijing.volces.com/api/plan", ANTHROPIC_AUTH_TOKEN: "ark-medium-key" },
  });
  assert.equal(override.providerName, "claude-code-ark");
  assert.equal(override.profile, "agent-plan-medium");
});
