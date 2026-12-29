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
 * @param {{repoRoot: string, env?: Record<string,string|undefined>, cwd?: string, check?: boolean, claudeDir?: string, stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream}} opts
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
      "Current qg is not a git repository or npm global install (cannot auto-update).\n" +
        "Re-run the corresponding install command to update:\n" +
        "  - GitHub install: curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash\n" +
        `  - npm install: npm install -g github:vince6799/quotaguard\n` +
        `    (or faster: npm install -g ${NPM_INSTALL_SPEC})\n`,
    );
    return 1;
  }

  if (opts.check) {
    if (isNpm) {
      stdout.write(
        `Current qg is an npm global install; running \`qg update\` will execute \`npm install -g ${NPM_INSTALL_SPEC}\` to update.\n`,
      );
      return 0;
    }
    const f = git(repoRoot, ["fetch", "--quiet", "origin"]);
    if (f.status !== 0) {
      stderr.write(`Update check failed (git fetch): ${(f.stderr || f.stdout || "").trim()}\n`);
      return 1;
    }
    const c = git(repoRoot, ["rev-list", "--count", "HEAD..FETCH_HEAD"]);
    const behind = Number.parseInt((c.stdout || "0").trim(), 10) || 0;
    stdout.write(behind > 0 ? `${behind} new commit(s) available; run \`qg update\` to update\n` : "Already up to date\n");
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
        stderr.write(`npm update failed (exit ${n.status ?? 1}): run npm install -g ${NPM_INSTALL_SPEC} manually\n`);
        return n.status || 1;
      }
    } else {
      const p = git(repoRoot, ["pull", "--ff-only"]);
      if (p.status !== 0) {
        stderr.write(`git pull failed (local changes or diverged branch?): ${(p.stderr || p.stdout || "").trim()}\n`);
        return 1;
      }
      const out = (p.stdout || "").trim();
      if (out) stdout.write(`${out}\n`);
      // bootstrap/脱离分支的仓库：更新后切回 main 分支并设置 upstream，方便后续 git 操作
      const br = git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
      if ((br.stdout || "").trim() === "HEAD") {
        git(repoRoot, ["checkout", "-q", "-B", "main"]);
        git(repoRoot, ["branch", "-q", "--set-upstream-to=origin/main", "main"]);
      }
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
      const claudeDir = opts.claudeDir || st.claudeDir;
      if (claudeDir) args.push("--claude-dir", String(claudeDir));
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
        stderr.write(`Reinstall failed (exit ${r.status})\n`);
        return r.status || 1;
      }
      stdout.write(
        isNpm
          ? "Update complete: reinstalled via npm and adapters reinstalled with the previous install parameters.\n"
          : "Update complete: code updated and adapters reinstalled with the previous install parameters.\n",
      );
      return 0;
    }
  }

  stdout.write(
    isNpm
      ? `Reinstalled npm global package (${repoRoot}); no install record found. Re-run the install command to update adapters.\n`
      : `Code updated (${repoRoot}); no install record found. Re-run the install command to update adapters.\n`,
  );
  return 0;
}
