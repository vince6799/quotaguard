import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, formatLine, formatDetails, resolveThresholds, DEFAULTS } from "../src/core/policy.js";
import { parseUsageJson } from "../src/providers/volcengine.js";

import fs from "node:fs";

const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);

const load = (name) => parseUsageJson(fs.readFileSync(fixture(name), "utf8"), 1_700_000_000_000);

test("默认阈值与计划一致", () => {
  const th = resolveThresholds({});
  assert.deepEqual(th, {
    fiveHour: { soft: 75, hard: 85 },
    weekly: { soft: 88, hard: 95 },
    monthly: { soft: 98.5, hard: 99 },
    buffer: 8,
  });
  assert.equal(DEFAULTS.fiveHour.soft, 75);
});

test("QG_* 覆盖阈值，QG_* 优先于 AFP_*，非法值回退默认", () => {
  const th = resolveThresholds({
    QG_SOFT: "70",
    AFP_SOFT: "60",
    AFP_HARD: "90",
    QG_WEEKLY_SOFT: "abc",
    QG_BUFFER: "10",
    QG_MONTHLY_HARD: "95",
  });
  assert.equal(th.fiveHour.soft, 70);
  assert.equal(th.fiveHour.hard, 90);
  assert.equal(th.weekly.soft, 88);
  assert.equal(th.weekly.hard, 95);
  assert.equal(th.monthly.soft, 98.5);
  assert.equal(th.monthly.hard, 95);
  assert.equal(th.buffer, 10);
});

test("配置文件 thresholds 作为回退，env 优先于配置文件", () => {
  const cfgThresholds = {
    fiveHour: { soft: 70, hard: 80 },
    weekly: { soft: 0, hard: 0 },
    monthly: { soft: 0, hard: 90 },
  };
  const th = resolveThresholds({ QG_HARD: "85" }, cfgThresholds);
  assert.deepEqual(th.fiveHour, { soft: 70, hard: 85 });
  assert.deepEqual(th.weekly, { soft: 0, hard: 0 });
  assert.deepEqual(th.monthly, { soft: 0, hard: 90 });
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

test("解析失败返回 null；合法 JSON 无配额项返回空快照", () => {
  assert.equal(parseUsageJson("not json"), null);
  assert.equal(parseUsageJson("{}"), null);
  assert.equal(parseUsageJson("null"), null);
  const empty = parseUsageJson(JSON.stringify({ items: [] }));
  assert.notEqual(empty, null);
  assert.deepEqual(empty.periods, { fiveHour: null, weekly: null, monthly: null });
  const noPeriods = parseUsageJson(
    JSON.stringify({ items: [{ product: "agent-plan", edition: "personal", periods: [] }] }),
  );
  assert.notEqual(noPeriods, null);
  assert.equal(noPeriods.periods.fiveHour, null);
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

test("只展示存在的窗口：缺失 weekly 不显示", () => {
  const snapshot = load("missing-weekly.json");
  const r = evaluate(snapshot, { env: {} });
  assert.deepEqual(r.activeWindows, ["fiveHour"]);
  assert.equal(formatLine(snapshot, r), "QG 5h 65% (1300/2000)");
});

test("阈值 0 = 不限制：关掉某窗口后不参与判定与展示", () => {
  const snapshot = load("soft.json");
  const r = evaluate(snapshot, { env: { QG_SOFT: "0", QG_HARD: "0" } });
  assert.deepEqual(r.activeWindows, ["weekly"]);
  assert.equal(r.level, "soft");
  assert.deepEqual(r.reasons, ["weekly>=soft"]);
  assert.equal(formatLine(snapshot, r), "QG wk 90% [soft]");

  // 全部为 0 → 无限制：exit 0、不展示
  const none = evaluate(snapshot, { env: { QG_SOFT: "0", QG_HARD: "0", QG_WEEKLY_SOFT: "0", QG_WEEKLY_HARD: "0" } });
  assert.equal(none.unlimited, true);
  assert.equal(none.level, "ok");
  assert.equal(none.exitCode, 0);
  assert.deepEqual(none.activeWindows, []);
  assert.equal(formatLine(snapshot, none), "");
  assert.deepEqual(formatDetails(snapshot, none), []);
});

test("无配额快照（普通 API / 无 quota 订阅）→ unlimited 且不展示", () => {
  const snapshot = parseUsageJson(fs.readFileSync(fixture("no-quota.json"), "utf8"));
  const r = evaluate(snapshot, { env: {} });
  assert.equal(r.unlimited, true);
  assert.equal(r.level, "ok");
  assert.equal(r.exitCode, 0);
  assert.equal(formatLine(snapshot, r), "");
  assert.deepEqual(formatDetails(snapshot, r), []);
});

test("monthly 窗口默认启用（98.5/99）；设为 0 可关闭，配置阈值参与判定与展示", () => {
  const snapshot = load("monthly-hot.json");
  const dflt = evaluate(snapshot, { env: {} });
  assert.deepEqual(dflt.activeWindows, ["fiveHour", "weekly", "monthly"]);
  assert.equal(dflt.level, "ok"); // 96% < 98.5%
  assert.match(formatLine(snapshot, dflt), /mo 96%$/);

  const off = evaluate(snapshot, { env: { QG_MONTHLY_SOFT: "0", QG_MONTHLY_HARD: "0" } });
  assert.deepEqual(off.activeWindows, ["fiveHour", "weekly"]);
  assert.equal(off.level, "ok");
  assert.doesNotMatch(formatLine(snapshot, off), /mo /);

  const on = evaluate(snapshot, { env: { QG_MONTHLY_SOFT: "80", QG_MONTHLY_HARD: "97" } });
  assert.deepEqual(on.activeWindows, ["fiveHour", "weekly", "monthly"]);
  assert.equal(on.level, "soft");
  assert.ok(on.reasons.includes("monthly>=soft"));
  assert.match(formatLine(snapshot, on), /mo 96% \[soft\]$/);

  // 98.5 <= 98.7 < 99 → soft；99+ → hard
  const s = load("monthly-hot.json");
  s.periods.monthly.percent = 98.7;
  assert.equal(evaluate(s, { env: {} }).level, "soft");
  s.periods.monthly.percent = 99.2;
  const h = evaluate(s, { env: {} });
  assert.equal(h.level, "hard");
  assert.ok(h.reasons.includes("monthly>=hard"));

  // soft=0 / hard=0 同一级别单独关闭：soft 0 时只有 hard 生效
  const onlyHard = evaluate(snapshot, { env: { QG_MONTHLY_SOFT: "0", QG_MONTHLY_HARD: "97" } });
  assert.deepEqual(onlyHard.activeWindows, ["fiveHour", "weekly", "monthly"]);
  assert.equal(onlyHard.level, "ok");

  // month 别名 env / 配置文件键名
  const aliasEnv = evaluate(snapshot, { env: { QG_MONTH_SOFT: "90", QG_MONTH_HARD: "95" } });
  assert.equal(aliasEnv.level, "hard");
  assert.ok(aliasEnv.reasons.includes("monthly>=hard"));
  const aliasCfg = evaluate(snapshot, { env: {}, config: { thresholds: { month: { soft: 0, hard: 95 } } } });
  assert.equal(aliasCfg.level, "hard");
  assert.ok(aliasCfg.reasons.includes("monthly>=hard"));
});
