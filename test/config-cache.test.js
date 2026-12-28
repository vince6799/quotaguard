import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { configPath, loadConfig, resolveCacheTtlMs, resolveProviderId } from "../src/core/config.js";
import { cacheFile, cachedQuery, readFreshCache, writeCache } from "../src/core/cache.js";
import { main } from "../src/cli.js";
import { parseUsageJson } from "../src/providers/volcengine.js";
import { registerProvider } from "../src/providers/interface.js";

const snap = () =>
  parseUsageJson(fs.readFileSync(new URL("./fixtures/ok.json", import.meta.url), "utf8"), 1_700_000_000_000);

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

test("config: 默认路径 / HOME 与 QG_CONFIG 覆盖", () => {
  assert.equal(configPath({ HOME: "/home/u" }), "/home/u/.config/quotaguard/config.json");
  assert.equal(configPath({ HOME: "/home/u", XDG_CONFIG_HOME: "/xdg" }), "/xdg/quotaguard/config.json");
  assert.equal(configPath({ HOME: "/home/u", QG_CONFIG: "/tmp/qg.json" }), "/tmp/qg.json");
});

test("config: 读取合法配置，缺失/损坏回退默认", () => {
  const dir = tmpDir("qg-cfg-");
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify({ provider: "volcengine", cacheTtlSeconds: 0 }));
  const env = { QG_CONFIG: file };
  assert.deepEqual(loadConfig(env), { provider: "volcengine", cacheTtlSeconds: 0, thresholds: null, limits: null });
  assert.equal(resolveProviderId(env), "volcengine");
  assert.equal(resolveCacheTtlMs(env), 0);

  // env 优先于配置文件
  assert.equal(resolveProviderId({ ...env, QG_PROVIDER: "other" }), "other");

  fs.writeFileSync(file, "{bad json");
  assert.deepEqual(loadConfig(env), { provider: null, cacheTtlSeconds: 30, thresholds: null, limits: null });
  assert.equal(resolveCacheTtlMs({ QG_CONFIG: file }), 30_000);
  assert.equal(resolveProviderId({ QG_CONFIG: file }), undefined);

  // 不存在的文件
  assert.deepEqual(loadConfig({ QG_CONFIG: path.join(dir, "nope.json") }), {
    provider: null,
    cacheTtlSeconds: 30,
    thresholds: null,
    limits: null,
  });

  // thresholds 配置文件读取
  fs.writeFileSync(file, JSON.stringify({ thresholds: { monthly: { soft: 0, hard: 90 } } }));
  assert.deepEqual(loadConfig(env).thresholds, { monthly: { soft: 0, hard: 90 } });
});

test("config: QG_CACHE_TTL 秒覆盖配置，非法值回退", () => {
  const env = { HOME: "/nonexistent-home", QG_CACHE_TTL: "5" };
  assert.equal(resolveCacheTtlMs(env), 5000);
  assert.equal(resolveCacheTtlMs({ ...env, QG_CACHE_TTL: "bad" }), 30_000);
});

test("cache: 写入后 TTL 内命中，过期/关闭后不命中", () => {
  const env = { QG_CACHE_DIR: tmpDir("qg-cache-") };
  const file = cacheFile("volcengine-agent-plan", env);
  assert.match(file, /volcengine-agent-plan\.json$/);

  writeCache("volcengine-agent-plan", snap(), { env, now: 1000 });
  assert.notEqual(readFreshCache("volcengine-agent-plan", { env, ttlMs: 30_000, now: 1000 + 10_000 }), null);
  assert.equal(readFreshCache("volcengine-agent-plan", { env, ttlMs: 30_000, now: 1000 + 31_000 }), null);
  assert.equal(readFreshCache("volcengine-agent-plan", { env, ttlMs: 0, now: 1000 }), null);

  // 损坏缓存视为未命中
  fs.writeFileSync(file, "not json");
  assert.equal(readFreshCache("volcengine-agent-plan", { env, ttlMs: 30_000, now: 2000 }), null);
});

test("cache: cachedQuery 命中缓存时不再调用上游", async () => {
  const env = { QG_CACHE_DIR: tmpDir("qg-cache-") };
  let calls = 0;
  const provider = {
    id: "volcengine-agent-plan",
    query: async () => {
      calls++;
      return snap();
    },
  };

  await cachedQuery(provider, { env, ttlMs: 30_000, now: 1000 });
  assert.equal(calls, 1);
  await cachedQuery(provider, { env, ttlMs: 30_000, now: 1000 + 5_000 });
  assert.equal(calls, 1);
  // 过期后重新请求
  await cachedQuery(provider, { env, ttlMs: 30_000, now: 1000 + 31_000 });
  assert.equal(calls, 2);
  // ttl=0 不缓存
  await cachedQuery(provider, { env, ttlMs: 0, now: 1000 + 32_000 });
  assert.equal(calls, 3);
});

test("cli: 连续两次 check 使用缓存（上游只调用一次）", async () => {
  const dir = tmpDir("qg-clicache-");
  let calls = 0;
  registerProvider({
    id: "test-cache-provider",
    label: "Test cache provider",
    query: async () => {
      calls++;
      return snap();
    },
  });
  const env = { QG_CACHE_DIR: path.join(dir, "cache"), QG_CACHE_TTL: "30", QG_PROVIDER: "test-cache-provider" };
  const io1 = capture();
  const code1 = await main(["check"], { ...io1, env });
  assert.equal(code1, 0);
  assert.match(io1.text().stdout, /^QG 5h /);
  const io2 = capture();
  const code2 = await main(["check"], { ...io2, env });
  assert.equal(code2, 0);
  assert.equal(calls, 1);

  const io3 = capture();
  assert.equal(await main(["check"], { ...io3, env: { ...env, QG_CACHE_TTL: "0" } }), 0);
  assert.equal(calls, 2);
});

test("cli config 子命令展示生效配置", async () => {
  const dir = tmpDir("qg-cfg-");
  const cfg = path.join(dir, "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ provider: "volcengine", cacheTtlSeconds: 12 }));
  const io = capture();
  const code = await main(["config", "--format", "json"], { ...io, env: { QG_CONFIG: cfg } });
  assert.equal(code, 0);
  const doc = JSON.parse(io.text().stdout);
  assert.equal(doc.provider, "volcengine");
  assert.equal(doc.cacheTtlSeconds, 12);
  assert.equal(doc.thresholds.fiveHour.soft, 75);
  assert.equal(doc.thresholds.weekly.hard, 95);
  assert.equal(doc.thresholds.monthly.soft, 98.5);
  assert.equal(doc.thresholds.buffer, 8);

  const io2 = capture();
  assert.equal(await main(["config"], { ...io2, env: { QG_CONFIG: cfg } }), 0);
  assert.match(io2.text().stdout, /provider: volcengine/);
});

test("cli: 未知 provider 返回 exit 1", async () => {
  const io = capture();
  const code = await main(["check"], { ...io, env: { QG_PROVIDER: "nope" } });
  assert.equal(code, 1);
  assert.match(io.text().stderr, /unknown provider/);
});
