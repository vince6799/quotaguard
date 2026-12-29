#!/usr/bin/env node
/**
 * qg CLI: status | check | handover | providers | init-rules
 *
 * 统一退出码：0=ok，2=soft，3=hard，1=error。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT_CODE, LEVEL } from "./core/schema.js";
import { evaluate, formatDetails, formatLine, resolveThresholds } from "./core/policy.js";
import { cachedQuery } from "./core/cache.js";
import { configPath, loadConfig, readRawConfig, resolveCacheTtlMs, resolveProviderId, updateConfig, writeRawConfig } from "./core/config.js";
import { resolveModelContext } from "./core/model-context.js";
import { detectProviderSubscription, formatDetectedProvider } from "./core/credential-detect.js";
import { applyLimits, resolveLimits } from "./core/limits.js";
import { updateQuotaguard } from "./core/update.js";
import { ssoComplete, ssoStart } from "./core/sso.js";
import { REPO_ROOT, TEMPLATES_DIR, writeHandover } from "./core/handover.js";
import { getProvider, listProviders } from "./providers/interface.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));

const HELP = `quotaguard (qg) v${PKG.version}

Usage:
  qg status [--format line|details|json]   Show current quota and policy (exit code is always 0)
  qg check [--format line|json]            Query quota and evaluate; exit 0=ok / 2=soft / 3=hard / 1=error
      --model-provider <name> --model <id> Active model/provider (defaults to PI_PROVIDER/PI_MODEL)
  qg handover [options]                    Create/refresh the HANDOVER.md skeleton
      --path <file>       Target file (default <cwd>/docs/HANDOVER.md)
      --stdout            Print only, do not write file
      --done <text> --next <text> --in-progress <text> --notes <text>
  qg providers [--format line|json]        List available providers
  qg config [--format line|json]           Show effective provider/cache/thresholds config
  qg thresholds                            Show effective thresholds
  qg thresholds set <win> <soft> <hard> ...
                                           Set thresholds (win: 5h|weekly|wk|monthly|mo; 0 = unlimited)
  qg thresholds reset [win ...]            Reset thresholds to defaults (specific window or all)
  qg update [--check]                      Update a GitHub-installed quotaguard (pull latest + reinstall adapters)
  qg init-rules [--dir <dir>] [--force]    Write AGENT_RULES.md / HANDOVER.md templates
  qg --version | -v
  qg --help | -h

Environment variables:
  QG_PROVIDER / QG_ARKCLI_BIN / QG_CALLER_NAME / QG_CACHE_TTL / QG_CONFIG
  QG_SOFT QG_HARD QG_WEEKLY_SOFT QG_WEEKLY_HARD QG_MONTHLY_SOFT QG_MONTHLY_HARD (aliases QG_MONTH_SOFT/QG_MONTH_HARD) QG_BUFFER
  QG_MODEL_PROVIDER / QG_MODEL / QG_MODEL_API_KEY / QG_MODEL_BASE_URL / QG_PI_MODELS / QG_ARKCLI_CONFIG
  (legacy AFP_* names are supported; 0 in thresholds/limits means unlimited; limits override provider window totals)
  Config file: ~/.config/quotaguard/config.json
    {"provider":"volcengine","cacheTtlSeconds":30,"thresholds":{"fiveHour":{"soft":75,"hard":85},"weekly":{"soft":88,"hard":95},"monthly":{"soft":98.5,"hard":99}}}
`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const booleanFlags = new Set(["stdout", "force", "help", "version"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") {
      flags.help = true;
    } else if (a === "-v") {
      flags.version = true;
    } else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        if (booleanFlags.has(key)) {
          flags[key] = true;
        } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
          flags[key] = argv[++i];
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function writeOut(out, text) {
  out.write(text.endsWith("\n") ? text : `${text}\n`);
}

/**
 * @param {string[]} argv
 * @param {{stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, cwd?: string, env?: Record<string,string|undefined>, query?: Function}} [io]
 * @returns {Promise<number>} exit code
 */
const THRESHOLD_WINDOWS = {
  fiveHour: { key: "fiveHour", label: "5h", aliases: ["5h", "fivehour", "five_hour"], envSoft: ["QG_SOFT", "AFP_SOFT"], envHard: ["QG_HARD", "AFP_HARD"], def: { soft: 75, hard: 85 } },
  weekly: { key: "weekly", label: "wk", aliases: ["wk", "week", "weekly"], envSoft: ["QG_WEEKLY_SOFT", "AFP_WEEKLY_SOFT"], envHard: ["QG_WEEKLY_HARD", "AFP_WEEKLY_HARD"], def: { soft: 88, hard: 95 } },
  monthly: { key: "monthly", label: "mo", aliases: ["mo", "month", "monthly"], envSoft: ["QG_MONTHLY_SOFT", "QG_MONTH_SOFT", "AFP_MONTHLY_SOFT", "AFP_MONTH_SOFT"], envHard: ["QG_MONTHLY_HARD", "QG_MONTH_HARD", "AFP_MONTHLY_HARD", "AFP_MONTH_HARD"], def: { soft: 98.5, hard: 99 } },
};

function resolveWindowAlias(name) {
  const n = String(name).toLowerCase();
  for (const w of Object.values(THRESHOLD_WINDOWS)) {
    if (w.aliases.includes(n)) return w;
  }
  return null;
}

function envOverrideNote(env, windows) {
  const notes = [];
  for (const w of windows) {
    for (const k of [...w.envSoft, ...w.envHard]) {
      if (env?.[k] !== undefined && env[k] !== "") notes.push(k);
    }
  }
  return notes;
}

function fmtThresholdSummary(th) {
  const t = (w) => `${w.soft}/${w.hard}${w.soft === 0 && w.hard === 0 ? " (off)" : ""}`;
  return `thresholds: 5h soft/hard=${t(th.fiveHour)} weekly=${t(th.weekly)} monthly=${t(th.monthly)} buffer=${th.buffer}`;
}

export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const cwd = io.cwd ?? process.cwd();
  const env = io.env ?? process.env;
  const { positional, flags } = parseArgs(argv);
  const cmd = positional[0] ?? "status";

  if (flags.help) {
    writeOut(stdout, HELP);
    return EXIT_CODE.OK;
  }
  if (flags.version) {
    writeOut(stdout, PKG.version);
    return EXIT_CODE.OK;
  }

  const runQuery = async () => {
    if (io.query) return io.query({ env });
    const cfg = loadConfig(env);
    const provider = getProvider(resolveProviderId(env));
    const ctx = resolveModelContext({
      env,
      config: cfg,
      modelProvider: typeof flags["model-provider"] === "string" ? flags["model-provider"] : undefined,
      model: typeof flags.model === "string" ? flags.model : undefined,
    });

    // 非 Ark / 无配额 Provider（例如 Claude Code 走公司网关或普通 API）：
    // 返回空快照 → 不展示任何状态（qg check exit 0 无输出），不触发 SSO/报错。
    if (provider.id === "volcengine-agent-plan" && ctx.providerName && ctx.arkRelevant === false) {
      return {
        provider: provider.id,
        tier: "",
        periods: { fiveHour: null, weekly: null, monthly: null },
        fetchedAt: Date.now(),
      };
    }

    // 实际模型 Provider 的 API Key 匹配不到任何 arkcli profile，且配置未显式指定 profile：
    // 不能拿默认 profile（可能是另一个订阅）的额度来展示当前模型的配额。
    if (
      provider.id === "volcengine-agent-plan" &&
      ctx.unmatched &&
      !ctx.mapping?.profile &&
      !ctx.mapping?.allowDefault
    ) {
      throw new Error(
        ctx.missingApiKey
          ? `cannot resolve API key for active model provider "${ctx.providerName}" (missing from models.json, or $ENV / !command resolved to empty); ` +
              `check Pi models.json / environment variables, or configure "models" in config.json as "${ctx.providerName}": { "profile": "..." } ` +
              `(set "allowDefault": true to use the default profile)`
          : `API key for active model provider "${ctx.providerName}" does not match any arkcli profile; ` +
              `log in / create an arkcli profile for that account, or configure "models" in config.json as "${ctx.providerName}": { "profile": "..." } ` +
              `(set "allowDefault": true to use the default profile)`,
      );
    }

    const mergedLimits = {
      ...(cfg.limits && typeof cfg.limits === "object" ? cfg.limits : {}),
      ...(ctx.mapping?.limits && typeof ctx.mapping.limits === "object" ? ctx.mapping.limits : {}),
    };
    const limits = resolveLimits(env, Object.keys(mergedLimits).length ? mergedLimits : null);
    const snapshotRaw = await cachedQuery(provider, {
      env,
      ttlMs: resolveCacheTtlMs(env),
      cacheId: ctx.profile ? `${provider.id}:${ctx.profile}` : provider.id,
      queryOpts: { env, profile: ctx.profile || undefined },
    });
    return applyLimits(snapshotRaw, limits);
  };

  switch (cmd) {
    case "sso": {
      const code = typeof flags.code === "string" ? flags.code : null;
      if (code) {
        const r = ssoComplete(code, { env });
        if (!r.ok) {
          writeOut(stderr, `SSO login failed: ${r.error}`);
          return EXIT_CODE.ERROR;
        }
        writeOut(stdout, r.output || "SSO login succeeded");
        return EXIT_CODE.OK;
      }
      const r = ssoStart({ env });
      if (!r.ok) {
        writeOut(stderr, `SSO start failed: ${r.error}`);
        return EXIT_CODE.ERROR;
      }
      if (flags.format === "json") {
        writeOut(stdout, JSON.stringify({ authorize_url: r.authorize_url, expires_in_sec: r.expires_in_sec, next_command: r.next_command }, null, 2));
      } else {
        writeOut(stdout, "Open the following URL on any device to complete Volcengine SSO:");
        writeOut(stdout, r.authorize_url);
        writeOut(stdout, `Then paste the base64 code with: ${r.next_command}`);
        writeOut(stdout, `(URL expires in ${Math.round(r.expires_in_sec / 60)} min)`);
      }
      return EXIT_CODE.OK;
    }

    case "thresholds": {
      const sub = positional[1] ?? "show";
      if (sub === "show" || sub === "--show") {
        const cfg = loadConfig(env);
        const th = resolveThresholds(env, cfg.thresholds);
        if (flags.format === "json") {
          writeOut(stdout, JSON.stringify({ thresholds: th, configFile: configPath(env), config: readRawConfig(env).thresholds ?? null }, null, 2));
        } else {
          writeOut(stdout, fmtThresholdSummary(th));
          writeOut(stdout, `config: ${configPath(env)}${readRawConfig(env).thresholds ? "" : " (no thresholds in config; using defaults/env)"}`);
          const notes = envOverrideNote(env, Object.values(THRESHOLD_WINDOWS));
          if (notes.length) writeOut(stdout, `env overrides active (take precedence over config): ${notes.join(", ")}`);
        }
        return EXIT_CODE.OK;
      }

      if (sub === "set") {
        const rest = positional.slice(2);
        if (rest.length === 0 || rest.length % 3 !== 0) {
          writeOut(stderr, "Usage: qg thresholds set <win> <soft> <hard> [<win> <soft> <hard> ...]\n  win: 5h|weekly|wk|monthly|mo (0 = unlimited; soft=0 and hard=0 disables the window)");
          return EXIT_CODE.ERROR;
        }
        const updates = [];
        for (let i = 0; i < rest.length; i += 3) {
          const w = resolveWindowAlias(rest[i]);
          if (!w) {
            writeOut(stderr, `error: unknown window "${rest[i]}" (available: 5h, weekly/wk, monthly/mo)`);
            return EXIT_CODE.ERROR;
          }
          const soft = Number(rest[i + 1]);
          const hard = Number(rest[i + 2]);
          if (!Number.isFinite(soft) || soft < 0 || !Number.isFinite(hard) || hard < 0) {
            writeOut(stderr, `error: ${w.label} soft/hard must be non-negative numbers (0 = unlimited), got: ${rest[i + 1]} ${rest[i + 2]}`);
            return EXIT_CODE.ERROR;
          }
          updates.push({ w, soft, hard });
        }
        const file = updateConfig(env, (doc) => {
          doc.thresholds = doc.thresholds && typeof doc.thresholds === "object" ? doc.thresholds : {};
          for (const u of updates) doc.thresholds[u.w.key] = { soft: u.soft, hard: u.hard };
        });
        const th = resolveThresholds(env, loadConfig(env).thresholds);
        writeOut(stdout, `updated thresholds config: ${file}`);
        for (const u of updates) {
          writeOut(stdout, `  ${u.w.label} (${u.w.key}): soft=${u.soft}% hard=${u.hard}%${u.soft === 0 && u.hard === 0 ? " (off)" : ""}`);
        }
        writeOut(stdout, fmtThresholdSummary(th));
        const notes = envOverrideNote(env, updates.map((u) => u.w));
        if (notes.length) writeOut(stderr, `WARN: env ${notes.join(", ")} currently overrides these config values (unset them to apply config)`);
        return EXIT_CODE.OK;
      }

      if (sub === "reset") {
        const names = positional.slice(2);
        const targets = [];
        for (const n of names) {
          const w = resolveWindowAlias(n);
          if (!w) {
            writeOut(stderr, `error: unknown window "${n}" (available: 5h, weekly/wk, monthly/mo)`);
            return EXIT_CODE.ERROR;
          }
          targets.push(w);
        }
        const file = updateConfig(env, (doc) => {
          if (!names.length) {
            delete doc.thresholds;
            return;
          }
          if (doc.thresholds && typeof doc.thresholds === "object") {
            for (const t of targets) delete doc.thresholds[t.key];
            if (Object.keys(doc.thresholds).length === 0) delete doc.thresholds;
          }
        });
        const th = resolveThresholds(env, loadConfig(env).thresholds);
        writeOut(stdout, `reset thresholds to defaults: ${file}`);
        writeOut(stdout, fmtThresholdSummary(th));
        return EXIT_CODE.OK;
      }

      writeOut(stderr, `unknown subcommand "${sub}" (available: show | set | reset)`);
      return EXIT_CODE.ERROR;
    }

    case "update": {
      return updateQuotaguard({
        repoRoot: REPO_ROOT,
        env,
        cwd,
        check: Boolean(flags.check),
        claudeDir: typeof flags["claude-dir"] === "string" ? flags["claude-dir"] : undefined,
        stdout,
        stderr,
      });
    }

    case "config": {
      const file = configPath(env);
      const cfg = loadConfig(env);
      const th = resolveThresholds(env, cfg.thresholds);
      const ctx = resolveModelContext({ env, config: cfg });
      const mergedLimits = {
        ...(cfg.limits && typeof cfg.limits === "object" ? cfg.limits : {}),
        ...(ctx.mapping?.limits && typeof ctx.mapping.limits === "object" ? ctx.mapping.limits : {}),
      };
      const lim = resolveLimits(env, Object.keys(mergedLimits).length ? mergedLimits : null);
      const detectedProvider = detectProviderSubscription({
        env,
        providerId: resolveProviderId(env),
        modelProvider: ctx.providerName,
        model: ctx.modelId,
        apiKey: ctx.apiKey,
        baseUrl: ctx.baseUrl,
      });
      const data = {
        configFile: file,
        provider: resolveProviderId(env) ?? "volcengine-agent-plan",
        cacheTtlSeconds: Math.floor(resolveCacheTtlMs(env) / 1000),
        thresholds: th,
        limits: lim,
        modelContext: {
          provider: ctx.providerName,
          model: ctx.modelId,
          apiKeySuffix: ctx.apiKey ? ctx.apiKey.slice(-4) : null,
          profile: ctx.profile,
          matchedProfile: ctx.matchedProfile,
          unmatched: ctx.unmatched,
          missingApiKey: ctx.missingApiKey,
          unmatchedReason: ctx.unmatchedReason,
        },
        detectedProvider,
      };
      if (flags.format === "json") writeOut(stdout, JSON.stringify(data, null, 2));
      else {
        const t = (w) => `${w.soft}/${w.hard}${w.soft === 0 && w.hard === 0 ? " (off)" : ""}`;
        writeOut(stdout, `config: ${data.configFile}`);
        writeOut(stdout, `provider: ${data.provider}`);
        writeOut(stdout, `cacheTtlSeconds: ${data.cacheTtlSeconds}`);
        writeOut(stdout, `thresholds: 5h soft/hard=${t(th.fiveHour)} weekly=${t(th.weekly)} monthly=${t(th.monthly)} buffer=${th.buffer}`);
        writeOut(
          stdout,
          `limits: 5h=${lim.fiveHour ?? "(provider)"} weekly=${lim.weekly ?? "(provider)"} monthly=${lim.monthly ?? "(provider)"}`,
        );
        if (ctx.providerName) {
          const suffix = ctx.apiKey ? ` key=…${ctx.apiKey.slice(-4)}` : " key=(missing)";
          const reason = ctx.unmatched
            ? ctx.missingApiKey
              ? " (missing API key; will not fall back to default profile)"
              : " (API key does not match any arkcli profile; queries will fail; configure models mapping/allowDefault)"
            : "";
          writeOut(
            stdout,
            `modelContext: provider=${ctx.providerName} model=${ctx.modelId ?? "?"} profile=${ctx.profile ?? "(unmatched)"}${
              ctx.matchedProfile ? ` tier=${ctx.matchedProfile.planTier ?? "?"}` : ""
            }${suffix}${reason}`,
          );
        } else {
          writeOut(
            stdout,
            "modelContext: (no active model detected: QG_MODEL_PROVIDER/PI_PROVIDER not set; run inside Pi or set it explicitly; otherwise the arkcli default profile is used)",
          );
        }
        writeOut(stdout, formatDetectedProvider(detectedProvider));
        if (!fs.existsSync(file)) writeOut(stdout, "(config file does not exist; using defaults and env)");
      }
      return EXIT_CODE.OK;
    }

    case "providers": {
      const list = listProviders();
      if (flags.format === "json") writeOut(stdout, JSON.stringify(list, null, 2));
      else for (const p of list) writeOut(stdout, `${p.id}\t${p.label}`);
      return EXIT_CODE.OK;
    }

    case "init-rules": {
      const dir = path.resolve(cwd, typeof flags.dir === "string" ? flags.dir : ".");
      const docsDir = path.join(dir, "docs");
      fs.mkdirSync(docsDir, { recursive: true });
      const pairs = [
        ["AGENT_RULES.md", "AGENT_RULES.md"],
        ["HANDOVER.md", "HANDOVER.md"],
      ];
      for (const [tpl, dest] of pairs) {
        const src = path.join(TEMPLATES_DIR, tpl);
        const target = path.join(docsDir, dest);
        if (!fs.existsSync(src)) {
          writeOut(stderr, `error: missing template ${src}`);
          return EXIT_CODE.ERROR;
        }
        if (fs.existsSync(target) && !flags.force) {
          writeOut(stdout, `skip (exists): ${target}`);
          continue;
        }
        fs.copyFileSync(src, target);
        writeOut(stdout, `wrote: ${target}`);
      }
      return EXIT_CODE.OK;
    }

    case "handover": {
      let snapshot = null;
      let policy;
      try {
        snapshot = await runQuery();
        policy = evaluate(snapshot, { env, config: loadConfig(env) });
      } catch (e) {
        writeOut(stderr, `warning: quota query failed: ${e?.message ?? e}`);
        policy = { level: "unknown", reasons: [], exitCode: EXIT_CODE.ERROR };
      }
      const output = writeHandover({
        file: typeof flags.path === "string" ? path.resolve(cwd, flags.path) : undefined,
        cwd,
        snapshot,
        policy,
        done: typeof flags.done === "string" ? flags.done : undefined,
        next: typeof flags.next === "string" ? flags.next : undefined,
        inProgress: typeof flags["in-progress"] === "string" ? flags["in-progress"] : undefined,
        notes: typeof flags.notes === "string" ? flags.notes : undefined,
        force: Boolean(flags.force),
        stdout: Boolean(flags.stdout),
      });
      if (flags.stdout) writeOut(stdout, output);
      else writeOut(stdout, `wrote: ${path.resolve(cwd, typeof flags.path === "string" ? flags.path : "docs/HANDOVER.md")}`);
      return EXIT_CODE.OK;
    }

    case "status":
    case "check": {
      const isCheck = cmd === "check";
      const format = flags.format ?? (isCheck ? "line" : "details");
      let snapshot;
      try {
        snapshot = await runQuery();
      } catch (e) {
        if (isCheck) writeOut(stderr, `QG query failed: ${e?.message ?? e}`);
        else writeOut(stdout, "QG ?");
        return isCheck ? EXIT_CODE.ERROR : EXIT_CODE.OK;
      }
      const policy = evaluate(snapshot, { env, config: loadConfig(env) });
      if (format === "json") {
        writeOut(stdout, JSON.stringify({ snapshot, policy }, null, 2));
      } else if (format === "line") {
        const line = formatLine(snapshot, policy);
        if (line) writeOut(stdout, line);
      } else {
        const lines = formatDetails(snapshot, policy);
        if (lines.length) writeOut(stdout, lines.join("\n"));
      }
      return isCheck ? policy.exitCode : EXIT_CODE.OK;
    }

    default:
      writeOut(stderr, `unknown command: ${cmd}\n\n${HELP}`);
      return EXIT_CODE.ERROR;
  }
}

export { LEVEL };
