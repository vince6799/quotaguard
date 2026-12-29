/**
 * qg sso：Volcengine SSO 两段式登录（供 Claude Code / CLI 手动或自动触发）。
 *
 * Phase 1: arkcli auth login volc-sso --no-browser
 *          → 输出 authorize_url（~/.arkcli/.sso-pending.json 落盘，10 分钟有效）
 * Phase 2: arkcli auth login --no-browser --code <base64 授权码> → 完成登录
 */

import { spawnSync } from "node:child_process";
import { resolveArkcliBin } from "../providers/volcengine.js";

function runArkcli(args, env) {
  const bin = resolveArkcliBin(env);
  return spawnSync(bin, args, {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...env, ARKCLI_NO_UPDATE_NOTIFIER: "1" },
  });
}

export function extractJsonObject(text) {
  if (!text) return null;
  const end = text.lastIndexOf("}");
  if (end < 0) return null;
  let start = text.indexOf("{");
  while (start >= 0 && start < end) {
    try {
      const obj = JSON.parse(text.slice(start, end + 1));
      if (obj && typeof obj === "object") return obj;
    } catch {
      /* try next */
    }
    start = text.indexOf("{", start + 1);
  }
  return null;
}

export function ssoStart({ env = process.env } = {}) {
  const res = runArkcli(["auth", "login", "volc-sso", "--no-browser"], env);
  const data = extractJsonObject(res.stdout || "");
  if (res.error || res.status !== 0 || !data?.authorize_url) {
    const msg = (res.error?.message || res.stderr || res.stdout || `arkcli exit ${res.status}`).toString().trim().slice(0, 300);
    return { ok: false, error: msg };
  }
  return {
    ok: true,
    authorize_url: String(data.authorize_url),
    expires_in_sec: data.expires_in_sec ?? 600,
    next_command: "qg sso --code <授权码>",
    raw: data,
  };
}

export function ssoComplete(code, { env = process.env } = {}) {
  const trimmed = String(code ?? "").trim();
  if (!trimmed) return { ok: false, error: "empty authorization code" };
  const res = runArkcli(["auth", "login", "--no-browser", "--code", trimmed], env);
  const out = ((res.stdout || "") + "\n" + (res.stderr || "")).trim();
  if (res.error || res.status !== 0) {
    return { ok: false, error: (res.error?.message || out || `arkcli exit ${res.status}`).toString().trim().slice(0, 500) };
  }
  return { ok: true, output: out };
}
