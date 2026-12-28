import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const INSTALL = path.join(ROOT, "scripts/install.sh");

function sandboxEnv(extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "qg-home-"));
  const piAgent = path.join(home, ".pi/agent");
  const claude = path.join(home, ".claude");
  const codex = path.join(home, ".codex");
  const omp = path.join(home, ".omp/agent");
  const bin = path.join(home, ".local/bin");
  upsertSettings(claude);
  return {
    home,
    piAgent,
    claude,
    codex,
    omp,
    bin,
    env: {
      ...process.env,
      HOME: home,
      PI_AGENT_DIR: piAgent,
      CLAUDE_CONFIG_DIR: claude,
      CODEX_HOME: codex,
      QG_OMP_AGENT_DIR: omp,
      QG_BIN_DIR: bin,
      ...extra,
    },
  };
}

function upsertSettings(claudeDir) {
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.writeFileSync(
    path.join(claudeDir, "settings.json"),
    JSON.stringify({ theme: "dark", hooks: { Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }] } }, null, 2),
  );
}

function run(args, env, cwd = ROOT) {
  return spawnSync(INSTALL, args, { cwd, env, encoding: "utf8" });
}

const exists = (p) => fs.existsSync(p) || (() => { try { fs.lstatSync(p); return true; } catch { return false; } })();

test("install.sh: 全局 copy 安装三端 + CLI symlink", () => {
  const sb = sandboxEnv();
  const r = run(["--target", "pi,claude,codex"], sb.env);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(exists(path.join(sb.piAgent, "extensions/quotaguard.ts")));
  assert.ok(exists(path.join(sb.claude, "statusline.sh")));
  assert.ok(exists(path.join(sb.claude, "hooks/qg-gate.cjs")));
  assert.ok(exists(path.join(sb.codex, "qg-check.sh")));
  const cli = path.join(sb.bin, "qg");
  assert.ok(fs.lstatSync(cli).isSymbolicLink());
  assert.equal(fs.realpathSync(cli), fs.realpathSync(path.join(ROOT, "bin/qg.js")));
  assert.match(r.stdout, /Claude Code config snippet/);

  // copy 模式不破坏用户原有 settings.json
  const settings = JSON.parse(fs.readFileSync(path.join(sb.claude, "settings.json"), "utf8"));
  assert.equal(settings.theme, "dark");
  assert.equal(settings.hooks.Stop[0].hooks[0].command, "echo stop");
});

test("install.sh: --symlink 模式生成指向源码的软链", () => {
  const sb = sandboxEnv();
  const r = run(["--target", "claude", "--symlink", "--global"], sb.env);
  assert.equal(r.status, 0, r.stderr);
  const statusline = path.join(sb.claude, "statusline.sh");
  assert.ok(fs.lstatSync(statusline).isSymbolicLink());
  assert.equal(fs.realpathSync(statusline), fs.realpathSync(path.join(ROOT, "adapters/claude/statusline.sh")));
});

test("install.sh: --merge-settings 保留原有 statusLine 并以新行追加 QG", () => {
  const sb = sandboxEnv();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "qg-proj-status-"));
  fs.mkdirSync(path.join(project, ".claude"), { recursive: true });
  fs.writeFileSync(
    path.join(project, ".claude/settings.json"),
    JSON.stringify({ theme: "dark", statusLine: { type: "command", command: "echo ORIGINAL-STATUS" } }, null, 2),
  );
  const r = run(["--target", "claude", "--project", "--merge-settings"], sb.env, project);
  assert.equal(r.status, 0, r.stderr);

  const settings = JSON.parse(fs.readFileSync(path.join(project, ".claude/settings.json"), "utf8"));
  assert.match(settings.statusLine.command, /quotaguard-statusline\.sh$/);
  assert.equal(settings.theme, "dark");
  const wrapper = path.join(project, ".claude/quotaguard-statusline.sh");
  assert.ok(fs.existsSync(wrapper));

  // 包装脚本：输出原有内容 + 追加 QG 行
  const fakeQg = path.join(project, "fake-qg.sh");
  fs.writeFileSync(fakeQg, "#!/usr/bin/env bash\necho 'QG 5h 10% · wk 20%'\n", { mode: 0o755 });
  const out = spawnSync(wrapper, [], { encoding: "utf8", env: { ...process.env, QG_BIN: fakeQg } });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, "ORIGINAL-STATUS\nQG 5h 10% · wk 20%");

  // 幂等：重复合并不会嵌套包装脚本，状态栏输出始终只有一行原信息 + 一行 QG
  const r2 = run(["--target", "claude", "--project", "--merge-settings"], sb.env, project);
  assert.equal(r2.status, 0, r2.stderr);
  const r3 = run(["--target", "claude", "--project", "--merge-settings"], sb.env, project);
  assert.equal(r3.status, 0, r3.stderr);
  const settings2 = JSON.parse(fs.readFileSync(path.join(project, ".claude/settings.json"), "utf8"));
  assert.equal(settings2.statusLine.command, settings.statusLine.command);
  assert.equal(fs.readFileSync(path.join(project, ".claude/quotaguard-statusline.orig"), "utf8").trim(), "echo ORIGINAL-STATUS");
  const out2 = spawnSync(wrapper, [], { encoding: "utf8", env: { ...process.env, QG_BIN: fakeQg } });
  assert.equal(out2.stdout, "ORIGINAL-STATUS\nQG 5h 10% · wk 20%");
  assert.equal(out2.stdout.split("\n").length, 2);

  // 卸载：恢复原有 statusLine，清理 wrapper/orig 与我们的 hook，保留其他 hook
  fs.writeFileSync(
    path.join(project, ".claude/settings.json"),
    JSON.stringify(
      {
        ...JSON.parse(fs.readFileSync(path.join(project, ".claude/settings.json"), "utf8")),
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "echo user-stop" }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo user-prompt" }] }],
        },
      },
      null,
      2,
    ),
  );
  const rUn = run(["--target", "claude", "--project", "--uninstall"], sb.env, project);
  assert.equal(rUn.status, 0, rUn.stderr);
  const restored = JSON.parse(fs.readFileSync(path.join(project, ".claude/settings.json"), "utf8"));
  assert.equal(restored.statusLine.command, "echo ORIGINAL-STATUS");
  assert.ok(!fs.existsSync(wrapper));
  assert.ok(!fs.existsSync(path.join(project, ".claude/quotaguard-statusline.orig")));
  assert.equal(restored.hooks.Stop[0].hooks[0].command, "echo user-stop");
  assert.equal(restored.hooks.UserPromptSubmit.length, 1);
  assert.equal(restored.hooks.UserPromptSubmit[0].hooks[0].command, "echo user-prompt");
  assert.notEqual(sb, null);
});

test("install.sh: --project 安装到当前目录 + --merge-settings 幂等", () => {
  const sb = sandboxEnv();
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "qg-proj-"));
  fs.writeFileSync(path.join(project, "CLAUDE.md"), "# project\n");
  fs.writeFileSync(path.join(project, "AGENTS.md"), "# agents\n");
  fs.mkdirSync(path.join(project, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(project, ".claude/settings.json"), JSON.stringify({ theme: "dark" }, null, 2));

  const r = run(["--target", "pi,claude,codex", "--project", "--merge-settings", "--with-rules"], sb.env, project);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(exists(path.join(project, ".pi/extensions/quotaguard.ts")));
  assert.ok(exists(path.join(project, ".claude/statusline.sh")));
  assert.ok(exists(path.join(project, ".codex/qg-check.sh")));
  assert.ok(exists(path.join(project, "docs/AGENT_RULES.md")));
  assert.ok(exists(path.join(project, "docs/HANDOVER.md")));
  assert.match(fs.readFileSync(path.join(project, "CLAUDE.md"), "utf8"), /quotaguard-rules/);
  assert.match(fs.readFileSync(path.join(project, "AGENTS.md"), "utf8"), /quotaguard-rules/);

  // settings 合并：保留原有键，备份 .bak，重复执行不重复加 hook
  const settingsPath = path.join(project, ".claude/settings.json");
  assert.ok(fs.existsSync(settingsPath + ".bak"));
  const s1 = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  assert.equal(s1.theme, "dark");
  assert.match(s1.statusLine.command, /\.claude\/statusline\.sh$/);
  assert.equal(s1.hooks.UserPromptSubmit.length, 1);

  const r2 = run(["--target", "claude", "--project", "--merge-settings"], sb.env, project);
  assert.equal(r2.status, 0, r2.stderr);
  const s2 = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  assert.equal(s2.hooks.UserPromptSubmit.length, 1);

  // --with-rules 二次执行不重复追加规则片段
  run(["--target", "claude,codex", "--project", "--with-rules"], sb.env, project);
  const claudeMd = fs.readFileSync(path.join(project, "CLAUDE.md"), "utf8");
  assert.equal(claudeMd.match(/quotaguard-rules/g).length, 1);
});

test("install.sh: --uninstall 移除管理的文件与 CLI 软链", () => {
  const sb = sandboxEnv();
  run(["--target", "pi,claude,codex"], sb.env);
  const r = run(["--target", "pi,claude,codex", "--uninstall"], sb.env);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!exists(path.join(sb.piAgent, "extensions/quotaguard.ts")));
  assert.ok(!exists(path.join(sb.claude, "statusline.sh")));
  assert.ok(!exists(path.join(sb.claude, "hooks/qg-gate.cjs")));
  assert.ok(!exists(path.join(sb.codex, "qg-check.sh")));
  assert.ok(!exists(path.join(sb.bin, "qg")));
  // 用户自己的 settings 保留
  assert.ok(fs.existsSync(path.join(sb.claude, "settings.json")));
});

test("install.sh: 独立脚本（模拟 curl | bash）从远程 bootstrap 并安装", () => {
  const sb = sandboxEnv();
  const standalone = fs.mkdtempSync(path.join(os.tmpdir(), "qg-curl-"));
  const script = path.join(standalone, "install.sh");
  fs.copyFileSync(path.join(ROOT, "scripts/install.sh"), script);
  const bootHome = path.join(sb.home, ".local/share/quotaguard");
  // 用本地仓库路径模拟 GitHub 远程（git clone 本地路径无需网络）
  const r = spawnSync(script, ["--target", "claude"], {
    encoding: "utf8",
    cwd: standalone,
    env: { ...sb.env, QG_HOME: bootHome, QG_REPO_URL: ROOT },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /bootstrap:/);
  assert.ok(fs.existsSync(path.join(bootHome, "bin/qg.js")));
  assert.ok(exists(path.join(sb.claude, "statusline.sh")));
  assert.ok(exists(path.join(sb.claude, "hooks/qg-gate.cjs")));
  // CLI 软链指向 bootstrap 拉取的仓库
  const cli = path.join(sb.bin, "qg");
  assert.equal(fs.realpathSync(cli), fs.realpathSync(path.join(bootHome, "bin/qg.js")));
});

test("install.sh: bootstrap tarball 回退路径", () => {
  const sb = sandboxEnv();
  const standalone = fs.mkdtempSync(path.join(os.tmpdir(), "qg-curl-"));
  const script = path.join(standalone, "install.sh");
  fs.copyFileSync(path.join(ROOT, "scripts/install.sh"), script);

  // 构造 GitHub archive 形态的 tarball（顶层目录 quotaguard-main/）
  const stageParent = fs.mkdtempSync(path.join(os.tmpdir(), "qg-tar-"));
  const stage = path.join(stageParent, "quotaguard-main");
  fs.cpSync(ROOT, stage, {
    recursive: true,
    filter: (src) => !src.includes("/.git") && !src.endsWith(".DS_Store"),
  });
  const tarFile = path.join(stageParent, "main.tar.gz");
  const tar = spawnSync("tar", ["-czf", tarFile, "-C", stageParent, "quotaguard-main"], { encoding: "utf8" });
  assert.equal(tar.status, 0, tar.stderr);

  const bootHome = path.join(sb.home, ".local/share/quotaguard-tar");
  const r = spawnSync(script, ["--target", "codex"], {
    encoding: "utf8",
    cwd: standalone,
    env: { ...sb.env, QG_HOME: bootHome, QG_PREFER_TARBALL: "1", QG_TARBALL_URL: `file://${tarFile}` },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(bootHome, "bin/qg.js")));
  assert.ok(exists(path.join(sb.codex, "qg-check.sh")));
});

test("install.sh: 自动检测到已安装 Agent", () => {
  const sb = sandboxEnv();
  fs.mkdirSync(sb.piAgent, { recursive: true });
  fs.mkdirSync(sb.claude, { recursive: true });
  // 屏蔽真实 PATH 中的 pi/claude/codex 二进制，只保留脚本运行所需工具
  const cleanBin = fs.mkdtempSync(path.join(os.tmpdir(), "qg-cleanbin-"));
  for (const tool of ["bash", "node", "cp", "ln", "mkdir", "chmod", "rm", "dirname", "readlink", "grep", "cat"]) {
    const found = spawnSync("bash", ["-lc", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    if (found) fs.symlinkSync(found, path.join(cleanBin, tool));
  }
  const r = run([], { ...sb.env, PATH: cleanBin });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /detected targets: pi,claude\n/);
  assert.ok(exists(path.join(sb.piAgent, "extensions/quotaguard.ts")));
  assert.ok(exists(path.join(sb.claude, "statusline.sh")));
  assert.ok(!exists(path.join(sb.codex, "qg-check.sh")));
});


test("install.sh: omp 全局安装、项目级安装与卸载", () => {
  const sb = sandboxEnv();
  const r = run(["--target", "omp"], sb.env);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(exists(path.join(sb.omp, "extensions/quotaguard.ts")));
  const content = fs.readFileSync(path.join(sb.omp, "extensions/quotaguard.ts"), "utf8");
  assert.match(content, /@oh-my-pi\/pi-coding-agent/);

  // 卸载
  const u = run(["--uninstall", "--target", "omp"], sb.env);
  assert.equal(u.status, 0, u.stderr);
  assert.ok(!exists(path.join(sb.omp, "extensions/quotaguard.ts")));

  // 项目级安装到 .omp/extensions
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "qg-omp-proj-"));
  const p = run(["--target", "omp", "--project"], sb.env, project);
  assert.equal(p.status, 0, p.stderr);
  assert.ok(fs.existsSync(path.join(project, ".omp/extensions/quotaguard.ts")));
});

test("install.sh: 自动探测 omp（存在 ~/.omp/agent 时）", () => {
  const sb = sandboxEnv();
  fs.mkdirSync(sb.omp, { recursive: true });
  // 仅 claude 与 omp 可探测（sandbox 已创建 .claude，其余不存在）
  const r = run([], sb.env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /detected targets: .*omp/);
  assert.ok(exists(path.join(sb.omp, "extensions/quotaguard.ts")));
});
