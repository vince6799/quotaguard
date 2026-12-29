import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { main } from "../src/cli.js";
import { parseUsageJson } from "../src/providers/volcengine.js";

const NO_CFG = path.join(os.tmpdir(), "qg-test-no-such-config.json");
const readFixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const snap = (name) => parseUsageJson(readFixture(name), 1_700_000_000_000);

function capture() {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d.toString()));
  err.on("data", (d) => (stderr += d.toString()));
  return { stdout: out, stderr: err, text: () => ({ stdout, stderr }) };
}

test("cli help / version", async () => {
  const io = capture();
  const code = await main(["--version"], io);
  assert.equal(code, 0);
  assert.match(io.text().stdout.trim(), /^0\.1\.0$/);

  const io2 = capture();
  assert.equal(await main(["--help"], io2), 0);
  assert.match(io2.text().stdout, /qg check/);
});

test("qg check 按级别返回退出码并输出单行", async () => {
  for (const [file, expected] of [
    ["ok.json", 0],
    ["soft.json", 2],
    ["hard.json", 3],
  ]) {
    const io = capture();
    const code = await main(["check", "--format", "line"], {
      ...io,
      env: { QG_CONFIG: NO_CFG },
      query: async () => snap(file),
    });
    assert.equal(code, expected, file);
    assert.match(io.text().stdout.trim(), /^QG 5h /);
  }
});

test("qg check --format json 输出 snapshot + policy", async () => {
  const io = capture();
  const code = await main(["check", "--format", "json"], { ...io, env: { QG_CONFIG: NO_CFG }, query: async () => snap("ok.json") });
  assert.equal(code, 0);
  const doc = JSON.parse(io.text().stdout);
  assert.equal(doc.policy.level, "ok");
  assert.equal(doc.snapshot.provider, "volcengine-agent-plan");
});

test("qg check 查询失败 → exit 1，stderr 有错误", async () => {
  const io = capture();
  const code = await main(["check"], {
    ...io,
    env: { QG_CONFIG: NO_CFG },
    query: async () => {
      throw new Error("arkcli not logged in");
    },
  });
  assert.equal(code, 1);
  assert.match(io.text().stderr, /QG query failed/);
});

test("qg status 查询失败降级为 QG ? 且 exit 0", async () => {
  const io = capture();
  const code = await main(["status"], {
    ...io,
    env: { QG_CONFIG: NO_CFG },
    query: async () => {
      throw new Error("fail");
    },
  });
  assert.equal(code, 0);
  assert.equal(io.text().stdout.trim(), "QG ?");
});

test("qg status 默认输出明细", async () => {
  const io = capture();
  const code = await main(["status"], { ...io, env: { QG_CONFIG: NO_CFG }, query: async () => snap("soft.json") });
  assert.equal(code, 0);
  assert.match(io.text().stdout, /level soft/);
  assert.match(io.text().stdout, /weekly: 90\.00%/);
});

test("qg check/status 无配额限制时不输出且 exit 0", async () => {
  const io = capture();
  const code = await main(["check", "--format", "line"], {
    ...io,
    env: { QG_CONFIG: NO_CFG },
    query: async () => parseUsageJson(readFixture("no-quota.json")),
  });
  assert.equal(code, 0);
  assert.equal(io.text().stdout, "");
  assert.equal(io.text().stderr, "");

  const io2 = capture();
  const code2 = await main(["status"], { ...io2, env: { QG_CONFIG: NO_CFG }, query: async () => parseUsageJson(readFixture("no-quota.json")) });
  assert.equal(code2, 0);
  assert.equal(io2.text().stdout, "");
});

test("qg check: 阈值 0 关闭窗口后只展示剩余限制", async () => {
  const io = capture();
  const code = await main(["check", "--format", "line"], {
    ...io,
    env: { QG_SOFT: "0", QG_HARD: "0", QG_MONTHLY_HARD: "95" },
    query: async () => snap("monthly-hot.json"),
  });
  assert.equal(code, 3);
  assert.equal(io.text().stdout.trim(), "QG wk 50% · mo 96% [hard]");
});

test("qg providers 列出 volcengine provider", async () => {
  const io = capture();
  assert.equal(await main(["providers", "--format", "json"], io), 0);
  const list = JSON.parse(io.text().stdout);
  assert.deepEqual(list, [{ id: "volcengine-agent-plan", label: "Volcengine Agent Plan (personal)" }]);
});

test("qg init-rules 写入模板且幂等", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-init-"));
  const io = capture();
  assert.equal(await main(["init-rules", "--dir", dir], io), 0);
  assert.ok(fs.existsSync(path.join(dir, "docs", "AGENT_RULES.md")));
  assert.ok(fs.existsSync(path.join(dir, "docs", "HANDOVER.md")));

  // 二次执行不覆盖
  fs.writeFileSync(path.join(dir, "docs", "HANDOVER.md"), "custom");
  const io2 = capture();
  assert.equal(await main(["init-rules", "--dir=" + dir], io2), 0);
  assert.match(io2.text().stdout, /skip \(exists\)/);
  assert.equal(fs.readFileSync(path.join(dir, "docs", "HANDOVER.md"), "utf8"), "custom");

  // --force 覆盖
  const io3 = capture();
  assert.equal(await main(["init-rules", "--dir", dir, "--force"], io3), 0);
  assert.notEqual(fs.readFileSync(path.join(dir, "docs", "HANDOVER.md"), "utf8"), "custom");
});

test("qg handover --stdout 生成记录（含快照与 git 信息）", async () => {
  const io = capture();
  const code = await main(["handover", "--stdout", "--next", "T1.1 定义类型"], {
    ...io,
    cwd: process.cwd(),
    env: { QG_CONFIG: NO_CFG },
    query: async () => snap("soft.json"),
  });
  assert.equal(code, 0);
  const text = io.text().stdout;
  assert.match(text, /5h: 77\.00% \/ 1540 \/ 2000/);
  assert.match(text, /level=soft/);
  assert.match(text, /T1\.1 定义类型/);
});

test("qg handover 写入文件并保留最近 3 条记录", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-handover-"));
  for (let i = 0; i < 4; i++) {
    const io = capture();
    const code = await main(["handover", "--next", `task-${i}`], {
      ...io,
      cwd: dir,
      env: { QG_CONFIG: NO_CFG },
      query: async () => snap("ok.json"),
    });
    assert.equal(code, 0);
  }
  const content = fs.readFileSync(path.join(dir, "docs", "HANDOVER.md"), "utf8");
  assert.match(content, /^# Handover/);
  const records = content.split(/\n(?=## )/).slice(1);
  assert.equal(records.length, 3);
  assert.match(content, /task-3/);
  assert.doesNotMatch(content, /task-0/);
});
