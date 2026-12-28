import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { main } from "../src/cli.js";

function capture() {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d.toString()));
  err.on("data", (d) => (stderr += d.toString()));
  return { stdout: out, stderr: err, text: () => ({ stdout, stderr }) };
}

function tmpConfig(initial = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-thr-"));
  const file = path.join(dir, "config.json");
  if (Object.keys(initial).length) fs.writeFileSync(file, JSON.stringify(initial, null, 2));
  return { file, env: { QG_CONFIG: file } };
}

test("qg thresholds set：设置 5h/wk/mo 的 soft/hard 并写回配置，保留其他字段", async () => {
  const { file, env } = tmpConfig({ provider: "volcengine", cacheTtlSeconds: 12, limits: { weekly: 35000 } });
  const io = capture();
  const code = await main(["thresholds", "set", "5h", "70", "80", "wk", "85", "92", "mo", "98.5", "99"], { ...io, env });
  assert.equal(code, 0, io.text().stderr);
  assert.match(io.text().stdout, /5h \(fiveHour\): soft=70% hard=80%/);
  assert.match(io.text().stdout, /wk \(weekly\): soft=85% hard=92%/);
  assert.match(io.text().stdout, /mo \(monthly\): soft=98\.5% hard=99%/);

  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(doc.provider, "volcengine");
  assert.equal(doc.cacheTtlSeconds, 12);
  assert.deepEqual(doc.limits, { weekly: 35000 });
  assert.deepEqual(doc.thresholds.fiveHour, { soft: 70, hard: 80 });
  assert.deepEqual(doc.thresholds.weekly, { soft: 85, hard: 92 });
  assert.deepEqual(doc.thresholds.monthly, { soft: 98.5, hard: 99 });

  // 支持别名 week/month 与 0 关闭
  const io2 = capture();
  assert.equal(await main(["thresholds", "set", "week", "0", "0", "month", "90", "95"], { ...io2, env }), 0);
  const doc2 = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(doc2.thresholds.weekly, { soft: 0, hard: 0 });
  assert.deepEqual(doc2.thresholds.monthly, { soft: 90, hard: 95 });
});

test("qg thresholds show：展示生效值与配置路径；env 覆盖优先并提示", async () => {
  const { file, env } = tmpConfig({});
  await main(["thresholds", "set", "5h", "70", "80"], { ...capture(), env });

  const io = capture();
  assert.equal(await main(["thresholds"], { ...io, env }), 0);
  assert.match(io.text().stdout, /thresholds: 5h soft\/hard=70\/80 weekly=88\/95 monthly=98\.5\/99 buffer=8/);
  assert.match(io.text().stdout, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const io2 = capture();
  assert.equal(await main(["thresholds", "--format", "json"], { ...io2, env }), 0);
  const doc = JSON.parse(io2.text().stdout);
  assert.equal(doc.thresholds.fiveHour.soft, 70);
  assert.equal(doc.thresholds.monthly.hard, 99);
  assert.deepEqual(doc.config, { fiveHour: { soft: 70, hard: 80 } });

  // env 覆盖
  const io3 = capture();
  await main(["thresholds", "show"], { ...io3, env: { ...env, QG_SOFT: "60" } });
  assert.match(io3.text().stdout, /5h soft\/hard=60\/80/);
  assert.match(io3.text().stdout, /env overrides active/);

  const io4 = capture();
  await main(["thresholds", "set", "5h", "71", "81"], { ...io4, env: { ...env, QG_SOFT: "60" } });
  assert.match(io4.text().stderr, /WARN: env QG_SOFT/);
});

test("qg thresholds set：非法参数返回 exit 1 且不写配置", async () => {
  const { file, env } = tmpConfig({});
  for (const args of [
    ["thresholds", "set"],
    ["thresholds", "set", "5h", "70"],
    ["thresholds", "set", "bad", "70", "80"],
    ["thresholds", "set", "5h", "-1", "80"],
    ["thresholds", "set", "5h", "abc", "80"],
    ["thresholds", "bogus"],
  ]) {
    const io = capture();
    const code = await main(args, { ...io, env });
    assert.equal(code, 1, args.join(" "));
    assert.ok(io.text().stderr.length > 0, args.join(" "));
  }
  assert.ok(!fs.existsSync(file) || !JSON.parse(fs.readFileSync(file, "utf8")).thresholds);
});

test("qg thresholds reset：窗口级与全部重置", async () => {
  const { file, env } = tmpConfig({ provider: "volcengine" });
  await main(["thresholds", "set", "5h", "70", "80", "mo", "90", "95"], { ...capture(), env });

  const io = capture();
  assert.equal(await main(["thresholds", "reset", "5h"], { ...io, env }), 0);
  assert.match(io.text().stdout, /thresholds: 5h soft\/hard=75\/85 weekly=88\/95 monthly=90\/95/);
  let doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(doc.thresholds.fiveHour, undefined);
  assert.deepEqual(doc.thresholds.monthly, { soft: 90, hard: 95 });
  assert.equal(doc.provider, "volcengine");

  const io2 = capture();
  assert.equal(await main(["thresholds", "reset"], { ...io2, env }), 0);
  assert.match(io2.text().stdout, /thresholds: 5h soft\/hard=75\/85 weekly=88\/95 monthly=98\.5\/99/);
  doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(doc.thresholds, undefined);
  assert.equal(doc.provider, "volcengine");

  const io3 = capture();
  assert.equal(await main(["thresholds", "reset", "nope"], { ...io3, env }), 1);
});
