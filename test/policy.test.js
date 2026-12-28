import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, formatLine, formatDetails, resolveThresholds, DEFAULTS } from "../src/core/policy.js";
import { parseUsageJson } from "../src/providers/volcengine.js";

import fs from "node:fs";

const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);

const load = (name) => parseUsageJson(fs.readFileSync(fixture(name), "utf8"), 1_700_000_000_000);

test("默认阈值与计划一致", () => {
  const th = resolveThresholds({});
  assert.deepEqual(th, { soft: 75, hard: 85, weeklySoft: 88, weeklyHard: 95, buffer: 8 });
  assert.equal(DEFAULTS.soft, 75);
});

test("QG_* 覆盖阈值，QG_* 优先于 AFP_*，非法值回退默认", () => {
  const th = resolveThresholds({
    QG_SOFT: "70",
    AFP_SOFT: "60",
    AFP_HARD: "90",
    QG_WEEKLY_SOFT: "abc",
    QG_BUFFER: "10",
  });
  assert.equal(th.soft, 70);
  assert.equal(th.hard, 90);
  assert.equal(th.weeklySoft, 88);
  assert.equal(th.buffer, 10);
});

test("ok 快照 → exit 0", () => {
  const r = evaluate(load("ok.json"), { env: {} });
  assert.equal(r.level, "ok");
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.reasons, []);
});

test("soft 快照 → exit 2（5h 与 weekly 双窗口均触发）", () => {
  const r = evaluate(load("soft.json"), { env: {} });
  assert.equal(r.level, "soft");
  assert.equal(r.exitCode, 2);
  assert.ok(r.reasons.includes("5h>=soft"));
  assert.ok(r.reasons.includes("weekly>=soft"));
});

test("hard 快照 → exit 3", () => {
  const r = evaluate(load("hard.json"), { env: {} });
  assert.equal(r.level, "hard");
  assert.equal(r.exitCode, 3);
  assert.ok(r.reasons.includes("5h>=hard"));
});

test("缺失 weekly 字段可判定（仅看 5h）", () => {
  const snapshot = load("missing-weekly.json");
  assert.equal(snapshot.periods.weekly, null);
  const r = evaluate(snapshot, { env: {} });
  assert.equal(r.level, "ok");
  assert.equal(r.exitCode, 0);
});

test("解析失败返回 null", () => {
  assert.equal(parseUsageJson("not json"), null);
  assert.equal(parseUsageJson("{}"), null);
  assert.equal(
    parseUsageJson(JSON.stringify({ items: [{ product: "agent-plan", edition: "personal", periods: [] }] })),
    null,
  );
});

test("自适应护栏：5h + 8 >= hard 判定为 soft", () => {
  const snapshot = load("missing-weekly.json");
  snapshot.periods.fiveHour.percent = 78; // 78 < soft(80)，但 78 + 8 = 86 >= hard(85)
  const r = evaluate(snapshot, { env: { QG_SOFT: "80", QG_HARD: "85" } });
  assert.equal(r.level, "soft");
  assert.equal(r.exitCode, 2);
  assert.equal(r.guardrail.applied, true);
  assert.ok(r.reasons.includes("5h+buffer>=hard"));
});

test("自适应护栏可通过 QG_BUFFER=0 关闭", () => {
  const snapshot = load("missing-weekly.json");
  snapshot.periods.fiveHour.percent = 78;
  const r = evaluate(snapshot, { env: { QG_SOFT: "80", QG_HARD: "85", QG_BUFFER: "0" } });
  assert.equal(r.level, "ok");
  assert.equal(r.guardrail.applied, false);
});

test("weekly>=hard 优先于 5h ok", () => {
  const snapshot = load("ok.json");
  snapshot.periods.weekly.percent = 96;
  const r = evaluate(snapshot, { env: {} });
  assert.equal(r.level, "hard");
  assert.ok(r.reasons.includes("weekly>=hard"));
});

test("formatLine 与 formatDetails 输出稳定", () => {
  const snapshot = load("soft.json");
  const r = evaluate(snapshot, { env: {} });
  assert.match(formatLine(snapshot, r), /^QG 5h 77% \(1540\/2000\) · wk 90% \[soft\]$/);
  const details = formatDetails(snapshot, r).join("\n");
  assert.match(details, /level soft/);
  assert.match(details, /thresholds: 5h soft 75% \/ hard 85%/);
});
