/**
 * Provider: volcengine-agent-plan（Volcengine Agent Plan 个人版双窗口配额）
 * 迁自 passwdCask `scripts/afp.sh` / `scripts/pi/afp-status.ts`，统一为一处实现。
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { periodsFromList } from "../core/schema.js";

export const PROVIDER_ID = "volcengine-agent-plan";

export const ARKCLI_ARGS = Object.freeze(["usage", "plan", "--product", "agent-plan", "--format", "json"]);

/**
 * 归因环境变量（必须携带；只读查询，不需要二次确认）。
 * @param {Record<string,string|undefined>} [env]
 * @param {{callerName?: string}} [opts]
 */
export function buildArkcliEnv(env = process.env, opts = {}) {
  return {
    ARKCLI_NO_UPDATE_NOTIFIER: "1",
    ARKCLI_CALLER_TYPE: "ai_agent",
    ARKCLI_CALLER_NAME: opts.callerName ?? env.QG_CALLER_NAME ?? env.AFP_CALLER_NAME ?? "quotaguard",
    ARKCLI_SKILL_NAME: "arkcli-usage",
  };
}

/**
 * 解析 arkcli 二进制路径。
 * @param {Record<string,string|undefined>} [env]
 * @param {(p:string)=>boolean} [exists]
 * @param {(cmd:string)=>string|null} [which]
 */
export function resolveArkcliBin(env = process.env, exists = fs.existsSync, which = defaultWhich) {
  const candidates = [
    env.QG_ARKCLI_BIN,
    env.ARKCLI_BIN,
    `${env.HOME ?? ""}/.nvm/versions/node/${process.version}/bin/arkcli`,
    "/usr/local/bin/arkcli",
    "/opt/homebrew/bin/arkcli",
  ].filter((x) => Boolean(x));
  for (const c of candidates) {
    if (exists(c)) return c;
  }
  const found = which("arkcli");
  return found || "arkcli";
}

function defaultWhich(cmd) {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, cmd);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * 解析 `arkcli usage plan --format json` 输出为 QuotaSnapshot。
 * @param {string} stdout
 * @param {number} [now]
 * @returns {import("../core/schema.js").QuotaSnapshot|null}
 */
export function parseUsageJson(stdout, now = Date.now()) {
  let doc;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return null;
  }
  const items = Array.isArray(doc?.items) ? doc.items : [];
  const item = items.find((x) => x?.product === "agent-plan" && x?.edition === "personal");
  if (!item || !Array.isArray(item.periods)) return null;

  const periods = periodsFromList(item.periods);
  // 与 afp.sh 一致：5h 周期必须存在；weekly 可缺失。
  if (!periods.fiveHour) return null;

  return {
    provider: PROVIDER_ID,
    tier: String(item.tier ?? "?"),
    periods,
    fetchedAt: now,
  };
}

function defaultExec(bin, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, opts, (err, stdout, stderr) => {
      if (err) {
        err.code = typeof err.code === "number" ? err.code : 1;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export class ProviderError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = opts.code ?? 1;
    this.stderr = opts.stderr;
  }
}

/**
 * 查询当前配额快照。
 * @param {{env?: Record<string,string|undefined>, timeoutMs?: number, callerName?: string, exec?: Function, bin?: string, now?: number}} [opts]
 * @returns {Promise<import("../core/schema.js").QuotaSnapshot>}
 */
export async function query(opts = {}) {
  const env = opts.env ?? process.env;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const exec = opts.exec ?? defaultExec;
  const bin = opts.bin ?? resolveArkcliBin(env);

  let res;
  try {
    res = await exec(bin, ARKCLI_ARGS, {
      timeout: timeoutMs,
      env: { ...env, ...buildArkcliEnv(env, { callerName: opts.callerName }) },
    });
  } catch (e) {
    const detail = (e?.stderr || e?.message || `exit ${e?.code ?? 1}`).toString().slice(0, 200);
    throw new ProviderError(`arkcli query failed (exit ${e?.code ?? 1}): ${detail}`, {
      code: typeof e?.code === "number" ? e.code : 1,
      stderr: e?.stderr,
    });
  }

  const snapshot = parseUsageJson(res.stdout ?? "", opts.now);
  if (!snapshot) {
    throw new ProviderError("arkcli parse failed: agent-plan personal 5h period not found", { code: 1 });
  }
  return snapshot;
}

export const volcengineAgentPlan = {
  id: PROVIDER_ID,
  label: "Volcengine Agent Plan (personal)",
  query,
};
