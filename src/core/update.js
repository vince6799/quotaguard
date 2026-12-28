/**
 * qg update：更新通过 GitHub 安装的 quotaguard。
 *
 * - git 安装：git pull --ff-only 更新仓库代码
 * - npm 全局安装：npm install -g <main tarball URL> 重新安装
 *   （用 GitHub tarball URL 而非 github: 简写：后者每次要 git ls-remote + clone，明显更慢）
 * - 读取上次安装记录 ~/.config/quotaguard/install.json，自动用相同参数重新安装
 *   （更新 copy 模式的适配器文件 / symlink / 状态栏包装脚本等）
 * - 无安装记录时仅更新代码并提示重新运行安装命令
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const NPM_INSTALL_SPEC = "https://github.com/vince6799/quotaguard/archive/refs/heads/main.tar.gz";

export function installStatePath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), ".config");
  return path.join(base, "quotaguard", "install.json");
}

function git(repoRoot, args) {
  return spawnSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" });
}

function npmRootGlobal(env) {
  const r = spawnSync("npm", ["root", "-g"], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  if (r.status !== 0) return null;
  const out = (r.stdout || "").trim();
  return out || null;
}

/** 判断 repoRoot 是否指向 npm 全局安装的 quotaguard 包目录。 */
export function isNpmGlobalInstall(repoRoot, env = process.env) {
  const root = npmRootGlobal(env);
  if (root) {
    try {
      if (fs.realpathSync(repoRoot) === fs.realpathSync(path.join(root, "quotaguard"))) return true;
    } catch {
      // 继续用路径形态兜底判断
    }
  }
  const parts = path.resolve(repoRoot).split(path.sep);
  return parts.at(-1) === "quotaguard" && parts.at(-2) === "node_modules";
}

/**
 * @param {{repoRoot: string, env?: Record<string,string|undefined>, cwd?: string, check?: boolean, stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream}} opts
 * @returns {number} exit code
 */
export function updateQuotaguard(opts) {
  const env = opts.env ?? process.env;
  const repoRoot = opts.repoRoot;
  const cwd = opts.cwd ?? process.cwd();
  const stdout = opts.stdout ?? process.stdout;
  const stderr = opts.stderr ?? process.stderr;

  const isGit = fs.existsSync(path.join(repoRoot, ".git"));
  const isNpm = !isGit && isNpmGlobalInstall(repoRoot, env);

  if (!isGit && !isNpm) {
    stderr.write(
      "当前 qg 不是 git 仓库或 npm 全局安装（无法自动更新）。\n" +
        "请重新执行对应安装命令更新：\n" +
        "  - GitHub 安装：curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash\n" +
        `  - npm 安装：npm install -g github:vince6799/quotaguard\n` +
        `    （或更快：npm install -g ${NPM_INSTALL_SPEC}）\n`,
    );
    return 1;
  }

  if (opts.check) {
    if (isNpm) {
      stdout.write(
        `当前为 npm 全局安装；运行 \`qg update\` 将执行 \`npm install -g ${NPM_INSTALL_SPEC}\` 更新。\n`,
      );
      return 0;
    }
    const f = git(repoRoot, ["fetch", "--quiet", "origin"]);
    if (f.status !== 0) {
      stderr.write(`检查更新失败（git fetch）：${(f.stderr || f.stdout || "").trim()}\n`);
      return 1;
    }
    const c = git(repoRoot, ["rev-list", "--count", "HEAD..FETCH_HEAD"]);
    const behind = Number.parseInt((c.stdout || "0").trim(), 10) || 0;
    stdout.write(behind > 0 ? `有 ${behind} 个新 commit 可用；运行 \`qg update\` 更新\n` : "已是最新版本\n");
    return 0;
  }

  if (!env.QG_UPDATE_NO_PULL) {
    if (isNpm) {
      const n = spawnSync("npm", ["install", "-g", "--no-audit", "--no-fund", NPM_INSTALL_SPEC], {
        cwd,
        env: { ...process.env, ...env },
        encoding: "utf8",
      });
      if (n.stdout) stdout.write(n.stdout);
      if (n.stderr) stderr.write(n.stderr);
      if (n.status !== 0) {
        stderr.write(`npm 更新失败（exit ${n.status ?? 1}）：可手动执行 npm install -g ${NPM_INSTALL_SPEC}\n`);
        return n.status || 1;
      }
    } else {
      const p = git(repoRoot, ["pull", "--ff-only"]);
      if (p.status !== 0) {
        stderr.write(`git pull 失败（可能本地有改动或分支分叉）：${(p.stderr || p.stdout || "").trim()}\n`);
        return 1;
      }
      const out = (p.stdout || "").trim();
      if (out) stdout.write(`${out}\n`);
    }
  }

  const stateFile = installStatePath(env);
  if (fs.existsSync(stateFile)) {
    let st = null;
    try {
      st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    } catch {
      st = null;
    }
    if (st && st.targets) {
      const args = [
        "--target",
        String(st.targets),
        st.mode === "symlink" ? "--symlink" : "--copy",
        st.scope === "project" ? "--project" : "--global",
      ];
      if (st.binDir) args.push("--bin-dir", String(st.binDir));
      if (st.withRules) args.push("--with-rules");
      if (st.mergeSettings) args.push("--merge-settings");
      const installScript = path.join(repoRoot, "scripts", "install.sh");
      const r = spawnSync("bash", [installScript, ...args], {
        cwd: st.scope === "project" && st.projectDir ? String(st.projectDir) : cwd,
        env: { ...process.env, ...env },
        encoding: "utf8",
      });
      if (r.stdout) stdout.write(r.stdout);
      if (r.stderr) stderr.write(r.stderr);
      if (r.status !== 0) {
        stderr.write(`重新安装失败（exit ${r.status}）\n`);
        return r.status || 1;
      }
      stdout.write(
        isNpm
          ? "更新完成：已通过 npm 重新安装，并按上次安装参数重新安装了适配器。\n"
          : "更新完成：代码已更新，并按上次安装参数重新安装了适配器。\n",
      );
      return 0;
    }
  }

  stdout.write(
    isNpm
      ? `已重新安装 npm 全局包（${repoRoot}）；未找到安装记录，请重新运行安装命令以更新适配器。\n`
      : `代码已更新（${repoRoot}）；未找到安装记录，请重新运行安装命令以更新适配器。\n`,
  );
  return 0;
}
