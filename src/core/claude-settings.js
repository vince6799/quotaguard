/**
 * Claude Code 配置目录 / settings.json 读取辅助。
 *
 * Claude Code 的 `settings.json` 里 `env` 字段会注入会话环境；但 statusline /
 * hooks 子进程未必继承这些 env（取决于启动方式），因此 qg 在进程 env 缺失时
 * 回退读取 `${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json`（以及项目级
 * `.claude/settings.json` / `.claude/settings.local.json`）的 `env`。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function claudeConfigDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || env.QG_CLAUDE_DIR || path.join(env.HOME || os.homedir(), ".claude");
}

function readJson(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return doc && typeof doc === "object" ? doc : null;
  } catch {
    return null;
  }
}

/**
 * 读取 Claude settings 中的 env（合并 全局 + 项目 local + 项目 settings，后者优先）。
 * @param {Record<string,string|undefined>} [env]
 * @param {string} [cwd]
 * @returns {Record<string,string>}
 */
export function loadClaudeSettingsEnv(env = process.env, cwd = null) {
  const out = {};
  const files = [path.join(claudeConfigDir(env), "settings.json")];
  if (cwd) {
    files.push(path.join(cwd, ".claude", "settings.json"));
    files.push(path.join(cwd, ".claude", "settings.local.json"));
  }
  for (const file of files) {
    const doc = readJson(file);
    if (doc?.env && typeof doc.env === "object") {
      for (const [k, v] of Object.entries(doc.env)) {
        if (typeof v === "string") out[k] = v;
      }
    }
  }
  return out;
}

/**
 * 合并进程 env 与 Claude settings env（进程 env 优先）。
 */
export function effectiveClaudeEnv(env = process.env, cwd = null) {
  return { ...loadClaudeSettingsEnv(env, cwd), ...env };
}
