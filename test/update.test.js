import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { main } from "../src/cli.js";
import { installStatePath, NPM_INSTALL_SPEC, updateQuotaguard } from "../src/core/update.js";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const INSTALL = path.join(ROOT, "scripts/install.sh");

function capture() {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d.toString()));
  err.on("data", (d) => (stderr += d.toString()));
  return { stdout: out, stderr: err, text: () => ({ stdout, stderr }) };
}

function sandboxEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "qg-upd-"));
  return {
    home,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      PI_AGENT_DIR: path.join(home, ".pi/agent"),
      CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
      CODEX_HOME: path.join(home, ".codex"),
      QG_BIN_DIR: path.join(home, ".local/bin"),
    },
  };
}

test("install.sh 写入安装记录 install.json（供 qg update 复用参数）", () => {
  const sb = sandboxEnv();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "qg-upd-proj-"));
  const r = spawnSync(INSTALL, ["--target", "claude", "--project", "--copy", "--merge-settings", "--with-rules"], {
    cwd: project,
    env: sb.env,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const stateFile = installStatePath(sb.env);
  assert.ok(fs.existsSync(stateFile));
  const st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(st.targets, "claude");
  assert.equal(st.mode, "copy");
  assert.equal(st.scope, "project");
  assert.equal(fs.realpathSync(st.projectDir), fs.realpathSync(project));
  assert.equal(st.withRules, true);
  assert.equal(st.mergeSettings, true);
  assert.equal(st.binDir, sb.env.QG_BIN_DIR);
});

test("qg update：按安装记录重新安装适配器文件（QG_UPDATE_NO_PULL 跳过 git）", async () => {
  const sb = sandboxEnv();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "qg-upd-proj-"));
  const r = spawnSync(INSTALL, ["--target", "claude", "--project"], { cwd: project, env: sb.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);

  const statusline = path.join(project, ".claude/statusline.sh");
  assert.ok(fs.existsSync(statusline));
  fs.writeFileSync(statusline, "stale content\n");

  const io = capture();
  const code = await main(["update"], {
    ...io,
    cwd: project,
    env: { ...sb.env, QG_UPDATE_NO_PULL: "1" },
  });
  assert.equal(code, 0, io.text().stderr);
  assert.match(io.text().stdout, /Update complete/);
  const restored = fs.readFileSync(statusline, "utf8");
  assert.match(restored, /quotaguard-statusline-direct/);
  assert.doesNotMatch(restored, /stale content/);
});

function fakeNpmEnv(sb, globalRoot) {
  const binDir = path.join(sb.home, "fake-bin");
  fs.mkdirSync(binDir, { recursive: true });
  const logFile = path.join(sb.home, "npm.log");
  const npm = path.join(binDir, "npm");
  fs.writeFileSync(
    npm,
    `#!/bin/sh\n` +
      `printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}\n` +
      `if [ "$1" = "root" ]; then echo ${JSON.stringify(globalRoot)}; exit 0; fi\n` +
      `exit 0\n`,
    { mode: 0o755 },
  );
  return { env: { ...sb.env, PATH: `${binDir}:${process.env.PATH || ""}` }, logFile };
}

test("qg update：npm 全局安装时执行 npm install -g 并重新安装适配器", () => {
  const sb = sandboxEnv();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "qg-upd-proj-"));
  const r = spawnSync(INSTALL, ["--target", "claude", "--project"], { cwd: project, env: sb.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);

  const statusline = path.join(project, ".claude/statusline.sh");
  fs.writeFileSync(statusline, "stale content\n");

  // 模拟 npm 全局安装目录：<npm root -g>/quotaguard（无 .git）
  const globalRoot = path.join(sb.home, "lib/node_modules");
  const npmPkg = path.join(globalRoot, "quotaguard");
  fs.mkdirSync(npmPkg, { recursive: true });
  fs.symlinkSync(path.join(ROOT, "bin"), path.join(npmPkg, "bin"));
  fs.symlinkSync(path.join(ROOT, "adapters"), path.join(npmPkg, "adapters"));
  fs.symlinkSync(path.join(ROOT, "scripts"), path.join(npmPkg, "scripts"));
  const { env, logFile } = fakeNpmEnv(sb, globalRoot);

  const io = capture();
  const code = updateQuotaguard({
    repoRoot: npmPkg,
    env,
    cwd: project,
    stdout: io.stdout,
    stderr: io.stderr,
  });
  assert.equal(code, 0, io.text().stderr);
  assert.match(io.text().stdout, /Update complete/);
  const log = fs.readFileSync(logFile, "utf8");
  assert.match(log, /root -g/);
  assert.match(log, /install -g .*no-audit/);
  assert.ok(log.includes(`install -g --no-audit --no-fund ${NPM_INSTALL_SPEC}`));
  const restored = fs.readFileSync(statusline, "utf8");
  assert.match(restored, /quotaguard-statusline-direct/);
  assert.doesNotMatch(restored, /stale content/);
});

test("qg update：npm 全局安装 --check 提示执行 qg update", () => {
  const sb = sandboxEnv();
  const globalRoot = path.join(sb.home, "lib/node_modules");
  const npmPkg = path.join(globalRoot, "quotaguard");
  fs.mkdirSync(npmPkg, { recursive: true });
  const { env } = fakeNpmEnv(sb, globalRoot);
  const io = capture();
  const code = updateQuotaguard({
    repoRoot: npmPkg,
    env,
    cwd: sb.home,
    check: true,
    stdout: io.stdout,
    stderr: io.stderr,
  });
  assert.equal(code, 0, io.text().stderr);
  assert.match(io.text().stdout, /npm global install/);
  assert.match(io.text().stdout, /qg update/);
});

test("qg update：既非 git 也非 npm 安装时报错并提示安装命令", () => {
  const sb = sandboxEnv();
  const { env } = fakeNpmEnv(sb, path.join(sb.home, "empty-node-modules"));
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "qg-plain-"));
  const io = capture();
  const code = updateQuotaguard({
    repoRoot: plain,
    env: { ...env, QG_UPDATE_NO_PULL: "1" },
    cwd: sb.home,
    stdout: io.stdout,
    stderr: io.stderr,
  });
  assert.equal(code, 1);
  assert.match(io.text().stderr, /npm install -g github:vince6799\/quotaguard/);
});

test("qg update：无安装记录时只更新代码并提示", async () => {
  const sb = sandboxEnv();
  const io = capture();
  const code = await main(["update"], {
    ...io,
    cwd: ROOT,
    env: { ...sb.env, QG_UPDATE_NO_PULL: "1" },
  });
  assert.equal(code, 0);
  assert.match(io.text().stdout, /Code updated/);
  assert.match(io.text().stdout, /Re-run the install command/);
});

test("install.sh --claude-dir / QG_CLAUDE_DIR：自定义 Claude 目录并写入安装记录", () => {
  const sb = sandboxEnv();
  const custom = path.join(sb.home, "custom-claude-dir");
  const r = spawnSync(INSTALL, ["--target", "claude", "--claude-dir", custom, "--merge-settings"], {
    env: sb.env,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(custom, "statusline.sh")));
  assert.ok(fs.existsSync(path.join(custom, "hooks/qg-gate.cjs")));
  assert.ok(fs.existsSync(path.join(custom, "settings.json")));
  assert.ok(!fs.existsSync(path.join(sb.env.CLAUDE_CONFIG_DIR, "statusline.sh")));
  const st = JSON.parse(fs.readFileSync(installStatePath(sb.env), "utf8"));
  assert.equal(fs.realpathSync(st.claudeDir), fs.realpathSync(custom));

  // 环境变量 QG_CLAUDE_DIR 也可指定（CLI flag 优先）
  const envDir = path.join(sb.home, "env-claude-dir");
  const r2 = spawnSync(INSTALL, ["--target", "claude"], {
    env: { ...sb.env, QG_CLAUDE_DIR: envDir, CLAUDE_CONFIG_DIR: path.join(sb.home, "ignored-claude") },
    encoding: "utf8",
  });
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(fs.existsSync(path.join(envDir, "statusline.sh")));
  assert.ok(!fs.existsSync(path.join(sb.home, "ignored-claude", "statusline.sh")));
});

test("qg update 复用 claudeDir；--claude-dir 可修改并重新安装", async () => {
  const sb = sandboxEnv();
  const custom = path.join(sb.home, "claude-a");
  const r = spawnSync(INSTALL, ["--target", "claude", "--claude-dir", custom], { env: sb.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const statusline = path.join(custom, "statusline.sh");
  fs.writeFileSync(statusline, "stale\n");

  const io = capture();
  assert.equal(await main(["update"], { ...io, env: { ...sb.env, QG_UPDATE_NO_PULL: "1" } }), 0, io.text().stderr);
  assert.match(fs.readFileSync(statusline, "utf8"), /quotaguard-statusline-direct/);

  // 修改到新目录
  const custom2 = path.join(sb.home, "claude-b");
  const io2 = capture();
  assert.equal(
    await main(["update", "--claude-dir", custom2], { ...io2, env: { ...sb.env, QG_UPDATE_NO_PULL: "1" } }),
    0,
    io2.text().stderr,
  );
  assert.ok(fs.existsSync(path.join(custom2, "statusline.sh")));
  assert.ok(fs.existsSync(path.join(custom2, "hooks/qg-gate.cjs")));
  const st = JSON.parse(fs.readFileSync(installStatePath(sb.env), "utf8"));
  assert.equal(fs.realpathSync(st.claudeDir), fs.realpathSync(custom2));
});
