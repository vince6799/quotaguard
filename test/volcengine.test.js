import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  ARKCLI_ARGS,
  PROVIDER_ID,
  ProviderError,
  buildArkcliEnv,
  parseUsageJson,
  query,
  resolveArkcliBin,
} from "../src/providers/volcengine.js";

const readFixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("parseUsageJson 解析 ok fixture", () => {
  const s = parseUsageJson(readFixture("ok.json"), 1234);
  assert.equal(s.provider, PROVIDER_ID);
  assert.equal(s.tier, "small");
  assert.equal(s.periods.fiveHour.percent, 20);
  assert.equal(s.periods.fiveHour.used, 400);
  assert.equal(s.periods.fiveHour.total, 2000);
  assert.equal(s.periods.fiveHour.resetAt, "2026-12-28T14:00:00+08:00");
  assert.equal(s.periods.weekly.percent, 50);
  assert.equal(s.periods.monthly.percent, 17.5);
  assert.equal(s.fetchedAt, 1234);
});

test("parseUsageJson 缺失 weekly 时 weekly=null", () => {
  const s = parseUsageJson(readFixture("missing-weekly.json"));
  assert.notEqual(s, null);
  assert.equal(s.periods.weekly, null);
  assert.equal(s.periods.fiveHour.percent, 65);
});

test("parseUsageJson 忽略非 agent-plan personal 项", () => {
  const doc = {
    items: [
      { product: "agent-plan", edition: "team", periods: [{ label: "5h", percent: 99 }] },
      { product: "agent-plan", edition: "personal", tier: "small", periods: [{ label: "5h", percent: 10 }] },
    ],
  };
  const s = parseUsageJson(JSON.stringify(doc));
  assert.equal(s.periods.fiveHour.percent, 10);
});

test("parseUsageJson 解析失败返回 null；无配额项返回空快照；缺 5h 保留其他窗口", () => {
  assert.equal(parseUsageJson("not json"), null);
  assert.equal(parseUsageJson("null"), null);
  assert.equal(parseUsageJson("{}"), null);
  const noQuota = parseUsageJson(readFixture("no-quota.json"));
  assert.notEqual(noQuota, null);
  assert.deepEqual(noQuota.periods, { fiveHour: null, weekly: null, monthly: null });
  const onlyWeekly = parseUsageJson(
    JSON.stringify({ items: [{ product: "agent-plan", edition: "personal", periods: [{ label: "weekly", percent: 40 }] }] }),
  );
  assert.equal(onlyWeekly.periods.fiveHour, null);
  assert.equal(onlyWeekly.periods.weekly.percent, 40);
});

test("buildArkcliEnv 带齐归因变量", () => {
  const env = buildArkcliEnv({}, { callerName: "pi" });
  assert.deepEqual(env, {
    ARKCLI_NO_UPDATE_NOTIFIER: "1",
    ARKCLI_CALLER_TYPE: "ai_agent",
    ARKCLI_CALLER_NAME: "pi",
    ARKCLI_SKILL_NAME: "arkcli-usage",
  });
  assert.equal(buildArkcliEnv({ QG_CALLER_NAME: "claude" }).ARKCLI_CALLER_NAME, "claude");
});

test("resolveArkcliBin 优先使用显式路径，回退 PATH", () => {
  const exists = (p) => p === "/custom/arkcli";
  assert.equal(resolveArkcliBin({ QG_ARKCLI_BIN: "/custom/arkcli" }, exists, () => null), "/custom/arkcli");
  assert.equal(resolveArkcliBin({}, () => false, (c) => `/bin/${c}`), "/bin/arkcli");
  assert.equal(resolveArkcliBin({}, () => false, () => null), "arkcli");
});

test("query 传入正确 args、归因 env 与超时", async () => {
  let captured;
  const exec = async (bin, args, opts) => {
    captured = { bin, args, opts };
    return { stdout: readFixture("ok.json"), stderr: "" };
  };
  const s = await query({ env: { HOME: "/tmp" }, exec, bin: "/x/arkcli", timeoutMs: 5000, callerName: "pi" });
  assert.equal(s.provider, PROVIDER_ID);
  assert.equal(captured.bin, "/x/arkcli");
  assert.deepEqual(captured.args, [...ARKCLI_ARGS]);
  assert.equal(captured.opts.timeout, 5000);
  assert.equal(captured.opts.env.ARKCLI_CALLER_NAME, "pi");
  assert.equal(captured.opts.env.ARKCLI_SKILL_NAME, "arkcli-usage");
});

test("query 失败抛 ProviderError", async () => {
  const exec = async () => {
    const err = new Error("boom");
    err.code = 127;
    err.stderr = "arkcli: not found";
    throw err;
  };
  await assert.rejects(() => query({ env: {}, exec, bin: "arkcli" }), (e) => {
    assert.ok(e instanceof ProviderError);
    assert.equal(e.code, 127);
    assert.match(e.message, /arkcli: not found/);
    return true;
  });
});

test("query 解析失败抛 ProviderError", async () => {
  const exec = async () => ({ stdout: "{}", stderr: "" });
  await assert.rejects(() => query({ env: {}, exec, bin: "arkcli" }), /parse failed/);
});
