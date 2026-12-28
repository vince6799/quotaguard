import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { main } from "../src/cli.js";
import { installStatePath, NPM_INSTALL_SPEC, updateQuotaguard } from "../src/core/update.js";
import { runPostinstall } from "../scripts/postinstall.js";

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
  assert.match(io.text().stdout, /更新完成/);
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
  assert.match(io.text().stdout, /更新完成/);
  const log = fs.readFileSync(logFile, "utf8");
  assert.match(log, /root -g/);
  assert.match(log, new RegExp(`install -g ${NPM_INSTALL_SPEC.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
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
  assert.match(io.text().stdout, /npm 全局安装/);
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

test("npm postinstall：全局安装时复用 install.json 参数安装适配器", () => {
  const sb = sandboxEnv();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "qg-post-proj-"));
  const r = spawnSync(INSTALL, ["--target", "claude", "--project", "--copy"], { cwd: project, env: sb.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);

  const statusline = path.join(project, ".claude/statusline.sh");
  fs.writeFileSync(statusline, "stale content\n");

  const res = runPostinstall({ ...sb.env, npm_config_global: "true", npm_config_prefix: path.join(sb.home, "prefix") }, ROOT);
  assert.equal(res.ran, true);
  assert.equal(res.status, 0);
  const restored = fs.readFileSync(statusline, "utf8");
  assert.match(restored, /quotaguard-statusline-direct/);
  assert.doesNotMatch(restored, /stale content/);
});

test("npm postinstall：非全局安装跳过，且 QG_SKIP_POSTINSTALL 可强制跳过", () => {
  const sb = sandboxEnv();
  const env = { ...sb.env };
  delete env.npm_config_global;
  delete env.npm_config_prefix;
  const skip = runPostinstall(env, ROOT);
  assert.equal(skip.ran, false);
  assert.equal(skip.reason, "not-global");
  assert.ok(!fs.existsSync(installStatePath(env)));

  const skipped = runPostinstall({ ...sb.env, npm_config_global: "true", QG_SKIP_POSTINSTALL: "1" }, ROOT);
  assert.equal(skipped.ran, false);
  assert.equal(skipped.reason, "skipped");
  assert.ok(!fs.existsSync(installStatePath(sb.env)));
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
  assert.match(io.text().stdout, /代码已更新/);
  assert.match(io.text().stdout, /重新运行安装命令/);
});
