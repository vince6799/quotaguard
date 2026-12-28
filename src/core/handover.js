/**
 * HANDOVER.md 模板与状态摘要生成。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "../..");
export const TEMPLATES_DIR = path.join(REPO_ROOT, "templates");

const MAX_RECORDS = 3;

function beijingTime(d = new Date()) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

function gitInfo(cwd) {
  const run = (args) => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return "";
    }
  };
  return {
    log: run(["log", "--oneline", "-1"]) || "(no commits)",
    status: run(["status", "-sb"]) || "(not a git repository)",
  };
}

/**
 * 生成一条交接记录。
 * @param {{snapshot: any, policy: any, cwd?: string, done?: string, next?: string, inProgress?: string, notes?: string, now?: Date}} args
 */
export function buildRecord(args) {
  const { snapshot, policy, cwd = process.cwd(), done = "(to be filled)", next = "(to be filled)", inProgress = "none", notes = "none", now = new Date() } = args;
  const p = snapshot?.periods ?? {};
  const fmt = (x) => (x ? `${x.percent?.toFixed?.(2) ?? x.percent}% / ${x.used ?? "?"} / ${x.total ?? "?"}${x.resetAt ? ` / reset ${x.resetAt}` : ""}` : "n/a");
  const git = gitInfo(cwd);
  const lines = [
    `## ${beijingTime(now)} (${policy?.level ?? "unknown"})`,
    "",
    `- **Quota snapshot**: ${snapshot?.provider ?? "unknown"} ${snapshot?.tier ?? "?"}, level=${policy?.level ?? "unknown"}${policy?.reasons?.length ? ` (${policy.reasons.join(", ")})` : ""}`,
    `  - 5h: ${fmt(p.fiveHour)}`,
    `  - weekly: ${fmt(p.weekly)} / monthly: ${fmt(p.monthly)}`,
    `- **Completed this round**: ${done}`,
    `- **Git status**: \`${git.log}\`; \`${git.status}\``,
    `- **Next micro-task**: ${next}`,
    `- **In progress**: ${inProgress}`,
    `- **Ad-hoc decisions/deviations/open questions**: ${notes}`,
    `- **Environment notes**: provider availability, unknown quota, push status, etc.`,
    "",
  ];
  return lines.join("\n");
}

/**
 * 把新记录插到 HANDOVER.md 顶部（保留最近 3 次）。
 * @param {string} existing
 * @param {string} record
 */
export function mergeHandover(existing, record) {
  const headerEnd = existing.indexOf("\n## ");
  const header = headerEnd === -1 ? existing.trimEnd() : existing.slice(0, headerEnd).trimEnd();
  const body = headerEnd === -1 ? "" : existing.slice(headerEnd);
  const records = splitRecords(body);
  const merged = [record.trimEnd(), ...records.filter((r) => r.trim())].slice(0, MAX_RECORDS);
  return `${header}\n\n${merged.join("\n\n")}\n`;
}

function splitRecords(body) {
  return body
    .split(/\n(?=## )/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 生成/刷新 HANDOVER.md。
 * @param {{file?: string, snapshot: any, policy: any, cwd?: string, done?: string, next?: string, inProgress?: string, notes?: string, force?: boolean, stdout?: boolean, now?: Date}} args
 */
export function writeHandover(args) {
  const { file = path.join(args.cwd ?? process.cwd(), "docs", "HANDOVER.md"), stdout = false } = args;
  const record = buildRecord(args);
  let next = record + "\n";
  if (!stdout && fs.existsSync(file)) {
    const existing = fs.readFileSync(file, "utf8");
    next = mergeHandover(existing, record);
  } else if (!stdout) {
    const tplPath = path.join(TEMPLATES_DIR, "HANDOVER.md");
    const header = fs.existsSync(tplPath)
      ? fs.readFileSync(tplPath, "utf8").trimEnd()
      : "# Handover (HANDOVER.md)\n\n> New entries go on top; the latest 3 are kept. Current record:";
    next = `${header}\n\n${record}\n`;
  }
  if (stdout) return next;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next, "utf8");
  return next;
}
