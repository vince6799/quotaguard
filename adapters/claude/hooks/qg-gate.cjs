#!/usr/bin/env node
/**
 * Claude Code hook: quotaguard gate.
 *
 * Reads the hook payload on stdin, runs `qg check --format json`, and when the
 * quota is soft/hard injects a strong constraint message into the session.
 *
 * - soft: finish the current micro-task to a clean committable state, do not
 *         start a new micro-task, refresh HANDOVER.
 * - hard: stop immediately, write HANDOVER, commit + push, end the reply.
 * - query failure: exit 0 silently (never break the agent on quota errors).
 * - QG_HOOK_BLOCK=1 + hard: exit 2 (blocks the prompt / stops, stderr message).
 *
 * Register in ~/.claude/settings.json (or .claude/settings.json):
 *   "hooks": {
 *     "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "<path>/qg-gate.cjs" }] }]
 *   }
 */

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function readStdin() {
  try {
    if (process.stdin.isTTY) return "";
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function parseHookEvent(raw) {
  try {
    const doc = JSON.parse(raw);
    return typeof doc?.hook_event_name === "string" ? doc.hook_event_name : "UserPromptSubmit";
  } catch {
    return "UserPromptSubmit";
  }
}

function resolveQg() {
  if (process.env.QG_BIN && fs.existsSync(process.env.QG_BIN)) return process.env.QG_BIN;
  const fromPath = spawnSync("which", ["qg"], { encoding: "utf8", timeout: 3000 });
  const p = (fromPath.stdout || "").split("\n")[0]?.trim();
  if (fromPath.status === 0 && p && fs.existsSync(p)) return p;
  const candidates = [
    path.join(process.env.HOME || "", ".local/bin/qg"),
    "/usr/local/bin/qg",
    "/opt/homebrew/bin/qg",
    path.resolve(__dirname, "../../../bin/qg.js"),
    path.resolve(__dirname, "../../../.local/bin/qg.js"),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return "qg";
}

function runQg(argsOverride) {
  const args = argsOverride || ["check", "--format", "json"];
  const bin = resolveQg();
  const env = { ...process.env, QG_CALLER_NAME: "claude" };
  if (String(bin).endsWith(".js")) {
    return spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", timeout: 15_000, env });
  }
  return spawnSync(bin, args, { encoding: "utf8", timeout: 15_000, env });
}

function extractJson(text) {
  if (!text) return null;
  const end = text.lastIndexOf("}");
  if (end < 0) return null;
  let start = text.indexOf("{");
  while (start >= 0 && start < end) {
    try {
      const obj = JSON.parse(text.slice(start, end + 1));
      if (obj && typeof obj === "object") return obj;
    } catch {}
    start = text.indexOf("{", start + 1);
  }
  return null;
}

function maybeSsoPrompt(res) {
  const err = String(res.stderr || "") + String(res.stdout || "");
  if (!err.includes("does not match any arkcli profile") && !err.includes("cannot resolve API key")) return null;
  const cacheBase = process.env.XDG_CACHE_HOME || path.join(process.env.HOME || ".", ".cache");
  const pendingFile = path.join(cacheBase, "quotaguard", "claude-sso.json");
  let pending = null;
  try { pending = JSON.parse(fs.readFileSync(pendingFile, "utf8")); } catch {}
  const now = Date.now();
  if (pending && pending.url && now - pending.ts < 8 * 60 * 1000) {
    // URL already shown recently; don't spam every prompt
    return null;
  }
  const sso = runQg(["sso", "--format", "json"]);
  const data = extractJson(sso.stdout || "");
  if (!data || !data.authorize_url) return null;
  try {
    fs.mkdirSync(path.dirname(pendingFile), { recursive: true });
    fs.writeFileSync(pendingFile, JSON.stringify({ ts: now, url: data.authorize_url }) + "\n");
  } catch {}
  return [
    "quotaguard: the active model's API key does not match any arkcli profile (not authenticated for quota). Volcengine SSO login has been started:",
    "1) Open this URL in a browser on any device:",
    data.authorize_url,
    "2) Paste the base64 code shown on the page by running: qg sso --code <code> (or arkcli auth login --no-browser --code <code>)",
    `(URL expires in ${Math.round((data.expires_in_sec || 600) / 60)} min; if expired run: qg sso)`,
  ].join("\n");
}

function buildMessage(result) {
  const { policy, snapshot } = result;
  const reasons = (policy.reasons || []).join(", ");
  const p5 = snapshot?.periods?.fiveHour;
  const wk = snapshot?.periods?.weekly;
  const snapshotLine = `5h=${p5 ? `${p5.percent.toFixed(2)}%` : "n/a"}${p5?.resetAt ? ` (reset ${p5.resetAt})` : ""}; weekly=${
    wk ? `${wk.percent.toFixed(2)}%` : "n/a"
  }${wk?.resetAt ? ` (reset ${wk.resetAt})` : ""}`;
  if (policy.level === "hard") {
    return [
      `quotaguard quota HARD triggered (${reasons}; ${snapshotLine}).`,
      "Stop immediately: do not start or continue new work; write/refresh HANDOVER.md -> commit+push -> end this reply.",
    ].join("\n");
  }
  return [
    `quotaguard quota SOFT triggered (${reasons}; ${snapshotLine}).`,
    "Finish the current micro-task to a clean committable state (commit+push+check off TASKS); do not start a new micro-task; refresh HANDOVER.md; end this reply.",
  ].join("\n");
}

function main() {
  const raw = readStdin();
  const event = parseHookEvent(raw);
  const res = runQg();
  if (!res || res.error || typeof res.status !== "number") return 0;
  if (res.status === 1) {
    const ssoMessage = maybeSsoPrompt(res);
    if (!ssoMessage) return 0;
    if (event === "UserPromptSubmit") {
      process.stdout.write(
        JSON.stringify({
          systemMessage: ssoMessage,
          hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: ssoMessage },
        }) + "\n",
      );
    } else {
      process.stdout.write(JSON.stringify({ systemMessage: ssoMessage }) + "\n");
    }
    return 0;
  }

  let result;
  try {
    result = JSON.parse(res.stdout);
  } catch {
    return 0;
  }
  const policy = result?.policy;
  if (!policy || policy.level === "ok") return 0;

  const message = buildMessage(result);

  if (policy.level === "hard" && process.env.QG_HOOK_BLOCK === "1") {
    process.stderr.write(message + "\n");
    return 2;
  }

  if (event === "UserPromptSubmit") {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: message },
      }) + "\n",
    );
  } else {
    process.stdout.write(JSON.stringify({ systemMessage: message }) + "\n");
  }
  return 0;
}

process.exitCode = main();
