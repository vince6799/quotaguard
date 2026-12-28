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

function runQg() {
  const args = ["check", "--format", "json"];
  if (process.env.QG_BIN) {
    return spawnSync(process.env.QG_BIN, args, {
      encoding: "utf8",
      timeout: 15_000,
      env: { ...process.env, QG_CALLER_NAME: "claude" },
    });
  }
  const fromPath = spawnSync("qg", args, {
    encoding: "utf8",
    timeout: 15_000,
    env: { ...process.env, QG_CALLER_NAME: "claude" },
  });
  if (!fromPath.error) return fromPath;
  const repoBin = path.resolve(__dirname, "../../../bin/qg.js");
  if (fs.existsSync(repoBin)) {
    return spawnSync(process.execPath, [repoBin, ...args], {
      encoding: "utf8",
      timeout: 15_000,
      env: { ...process.env, QG_CALLER_NAME: "claude" },
    });
  }
  return fromPath;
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
  if (!res || res.error || typeof res.status !== "number" || res.status === 1) return 0;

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
