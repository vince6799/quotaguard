#!/usr/bin/env node
/**
 * npm postinstall：全局安装 quotaguard 时，自动执行 scripts/install.sh，
 * 使 `npm install -g github:vince6799/quotaguard` 与直接运行 install.sh 等效：
 * 安装各 Agent 适配器并写入 ~/.config/quotaguard/install.json（供 `qg update` 复用）。
 *
 * - 仅在 npm 全局安装时执行；项目内 `npm install` / 作为依赖安装不会触发
 * - 已有 install.json 时沿用其中的 targets/mode/scope 等参数；否则用 install.sh 自动探测
 * - 设置 QG_SKIP_POSTINSTALL=1 可跳过
 * - 安装失败只告警、不阻塞 npm 包安装
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installStatePath } from "../src/core/update.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

/** 判断当前是否 npm 全局安装（npm_config_global 或包路径位于全局 prefix 下）。 */
export function isNpmGlobalLifecycle(env = process.env, repoRoot = REPO_ROOT) {
  if (env.npm_config_global === "true") return true;
  const prefix = env.npm_config_prefix;
  if (!prefix) return false;
  const candidates = [
    path.join(prefix, "lib", "node_modules", "quotaguard"),
    path.join(prefix, "node_modules", "quotaguard"),
  ];
  for (const c of candidates) {
    try {
      if (fs.realpathSync(repoRoot) === fs.realpathSync(c)) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

/** 根据已有安装记录构造 install.sh 参数；无记录时返回空数组。 */
export function buildInstallArgs(env = process.env) {
  const stateFile = installStatePath(env);
  let st = null;
  try {
    st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    st = null;
  }
  const args = [];
  let cwd = null;
  if (st && st.targets) {
    args.push(
      "--target",
      String(st.targets),
      st.mode === "symlink" ? "--symlink" : "--copy",
      st.scope === "project" ? "--project" : "--global",
    );
    if (st.binDir) args.push("--bin-dir", String(st.binDir));
    if (st.withRules) args.push("--with-rules");
    if (st.mergeSettings) args.push("--merge-settings");
    if (st.scope === "project" && st.projectDir) cwd = String(st.projectDir);
  }
  return { args, cwd };
}

export function runPostinstall(env = process.env, repoRoot = REPO_ROOT) {
  if (env.QG_SKIP_POSTINSTALL === "1") return { ran: false, reason: "skipped" };
  if (!isNpmGlobalLifecycle(env, repoRoot)) return { ran: false, reason: "not-global" };

  const installScript = path.join(repoRoot, "scripts", "install.sh");
  if (!fs.existsSync(installScript)) return { ran: false, reason: "no-install-script" };

  const { args, cwd } = buildInstallArgs(env);
  const r = spawnSync("bash", [installScript, ...args], {
    cwd: cwd ?? process.cwd(),
    env,
    stdio: "inherit",
  });
  if (r.error) {
    process.stderr.write(`[quotaguard] 适配器安装失败：${r.error.message}\n`);
  } else if (r.status !== 0) {
    process.stderr.write(
      `[quotaguard] 适配器安装失败（exit ${r.status}）；可稍后手动运行：bash ${installScript}\n`,
    );
  }
  return { ran: true, status: r.status ?? 1 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 安装器失败不应阻塞 npm 包本身安装，始终以 0 退出
  try {
    runPostinstall();
  } catch (e) {
    process.stderr.write(`[quotaguard] postinstall 异常：${e?.message ?? e}\n`);
  }
  process.exit(0);
}
