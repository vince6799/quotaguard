import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { main } from "../src/cli.js";
import { installStatePath } from "../src/core/update.js";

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
