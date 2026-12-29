import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const GATE = path.join(ROOT, "adapters/claude/hooks/qg-gate.cjs");
const STATUSLINE = path.join(ROOT, "adapters/claude/statusline.sh");
const CODEX_CHECK = path.join(ROOT, "adapters/codex/qg-check.sh");

function makeFakeQg(dir, { level, stdout, exitCode, stderr = "" }) {
  const file = path.join(dir, "fake-qg.mjs");
  const payload = JSON.stringify({
    snapshot: {
      provider: "volcengine-agent-plan",
      tier: "small",
      periods: {
        fiveHour: { label: "5h", used: 1700, total: 2000, percent: 85, resetAt: "2026-12-28T14:00:00+08:00" },
        weekly: { label: "weekly", used: 4200, total: 7000, percent: 60.5, resetAt: "2026-12-30T00:00:00+08:00" },
        monthly: null,
      },
    },
    policy: { level, reasons: level === "ok" ? [] : [`stub-${level}`], thresholds: {} },
  });
  const out = stdout ?? payload;
  fs.writeFileSync(
    file,
    `#!/usr/bin/env bash\n${stderr ? `printf '%s' '${stderr}' >&2\n` : ""}${out !== "" ? `cat <<'JSON'\n${out}\nJSON\n` : ""}exit ${exitCode}\n`,
    { mode: 0o755 },
  );
  return file;
}

function runGate(qgBin, { stdin = "", env = {} } = {}) {
  return spawnSync(process.execPath, [GATE], {
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, QG_BIN: qgBin, ...env },
  });
}

test("claude hook: ok → 静默 exit 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-gate-"));
  const bin = makeFakeQg(dir, { level: "ok", exitCode: 0 });
  const r = runGate(bin);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "");
});

test("claude hook: soft → 注入 additionalContext", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-gate-"));
  const bin = makeFakeQg(dir, { level: "soft", exitCode: 2 });
  const r = runGate(bin, { stdin: JSON.stringify({ hook_event_name: "UserPromptSubmit" }) });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(out.hookSpecificOutput.additionalContext, /SOFT/);
  assert.match(out.hookSpecificOutput.additionalContext, /5h=85\.00%/);
  assert.match(out.hookSpecificOutput.additionalContext, /HANDOVER/);
});

test("claude hook: hard → 默认注入警告；QG_HOOK_BLOCK=1 时 exit 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-gate-"));
  const bin = makeFakeQg(dir, { level: "hard", exitCode: 3 });
  const soft = runGate(bin);
  assert.equal(soft.status, 0);
  assert.match(JSON.parse(soft.stdout).hookSpecificOutput.additionalContext, /HARD/);

  const blocked = runGate(bin, { env: { QG_HOOK_BLOCK: "1" } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /HARD/);
});

test("claude hook: 查询失败静默 exit 0", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-gate-"));
  const bin = makeFakeQg(dir, { level: "ok", stdout: "", exitCode: 1, stderr: "arkcli not logged in" });
  const r = runGate(bin);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "");
});

test("claude hook: 非 UserPromptSubmit 事件输出 systemMessage", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-gate-"));
  const bin = makeFakeQg(dir, { level: "soft", exitCode: 2 });
  const r = runGate(bin, { stdin: JSON.stringify({ hook_event_name: "Stop" }) });
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).systemMessage, /SOFT/);
});

test("claude statusline: 正常输出单行，失败降级 QG ?，无限制不显示", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-statusline-"));
  const ok = path.join(dir, "qg-ok.sh");
  fs.writeFileSync(ok, "#!/usr/bin/env bash\necho 'QG 5h 24% (494/2000) · wk 91% [soft]'\n", { mode: 0o755 });
  const r1 = spawnSync(STATUSLINE, { encoding: "utf8", env: { ...process.env, QG_BIN: ok } });
  assert.equal(r1.status, 0);
  assert.equal(r1.stdout, "QG 5h 24% (494/2000) · wk 91% [soft]");

  const fail = path.join(dir, "qg-fail.sh");
  fs.writeFileSync(fail, "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
  const r2 = spawnSync(STATUSLINE, { encoding: "utf8", env: { ...process.env, QG_BIN: fail } });
  assert.equal(r2.status, 0);
  assert.equal(r2.stdout, "QG ?");

  // 无配额限制：qg check exit 0 且无输出 → 状态栏不显示任何内容
  const none = path.join(dir, "qg-none.sh");
  fs.writeFileSync(none, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
  const r3 = spawnSync(STATUSLINE, { encoding: "utf8", env: { ...process.env, QG_BIN: none } });
  assert.equal(r3.status, 0);
  assert.equal(r3.stdout, "");
});

test("codex wrapper: 透传 qg exit code 0/2/3", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-codex-"));
  for (const [level, code] of [
    ["ok", 0],
    ["soft", 2],
    ["hard", 3],
  ]) {
    const bin = makeFakeQg(dir, { level, stdout: `QG 5h 1% · wk 2%${level === "ok" ? "" : ` [${level}]`}`, exitCode: code });
    const r = spawnSync(CODEX_CHECK, ["--quiet"], { encoding: "utf8", env: { ...process.env, QG_BIN: bin } });
    assert.equal(r.status, code, level);
  }
  // 无配额限制：exit 0 且无输出
  const none = path.join(dir, "qg-none.sh");
  fs.writeFileSync(none, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
  const rNone = spawnSync(CODEX_CHECK, [], { encoding: "utf8", env: { ...process.env, QG_BIN: none } });
  assert.equal(rNone.status, 0);
  assert.equal(rNone.stdout, "");
});

test("claude statusline: PATH 缺少 qg/node 时从 ~/.local/bin/qg 兜底", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "qg-home-"));
  const binDir = path.join(home, ".local/bin");
  fs.mkdirSync(binDir, { recursive: true });
  const fake = path.join(binDir, "qg");
  fs.writeFileSync(fake, "#!/usr/bin/env bash\nif [ \"$1\" = check ]; then echo 'QG 5h 7% · wk 8% · mo 9%'; fi\n", { mode: 0o755 });
  const r = spawnSync(STATUSLINE, [], {
    encoding: "utf8",
    input: JSON.stringify({ model: { id: "deepseek-v4.1-flash-economy" } }),
    env: { HOME: home, PATH: "/usr/bin:/bin" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "QG 5h 7% · wk 8% · mo 9%");
});

test("claude hook: 未匹配 profile 时自动启动 SSO 并把授权 URL 注入上下文（同一 URL 不重复提示）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-gate-sso-"));
  const bin = path.join(dir, "fake-qg.sh");
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env bash
if [ "$1" = sso ]; then
  cat <<'JSON'
{"authorize_url":"https://signin.example/sso?state=abc","expires_in_sec":600,"next_command":"qg sso --code <code>"}
JSON
  exit 0
fi
echo 'API key for active model provider "claude-code-ark" does not match any arkcli profile' >&2
exit 1
`,
    { mode: 0o755 },
  );
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "qg-home-sso-"));
  const env = { ...process.env, QG_BIN: bin, HOME: home, XDG_CACHE_HOME: path.join(home, ".cache") };
  const r = runGate(bin, { stdin: JSON.stringify({ hook_event_name: "UserPromptSubmit" }), env: { HOME: home, XDG_CACHE_HOME: path.join(home, ".cache") } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /https:\/\/signin\.example\/sso\?state=abc/);
  assert.match(out.systemMessage, /SSO/);

  // 8 分钟内同一 URL 不重复提示
  const r2 = runGate(bin, { stdin: JSON.stringify({ hook_event_name: "UserPromptSubmit" }), env: { HOME: home, XDG_CACHE_HOME: path.join(home, ".cache") } });
  assert.equal(r2.status, 0);
  assert.equal(r2.stdout.trim(), "");
});
