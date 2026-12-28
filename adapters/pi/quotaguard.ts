/**
 * Pi extension: quotaguard quota status bar (footer).
 *
 * Source of truth: quotaguard repo `adapters/pi/quotaguard.ts`
 * Install (global): `./scripts/install.sh --target pi` (or copy to ~/.pi/agent/extensions/quotaguard.ts)
 * Reload in pi: `/reload`
 *
 * Shows: `QG 5h 24% (494/2000) · wk 91% [soft]`
 * Only windows that have limits are shown; when the account has no quota limits
 * (normal API / no-quota subscription) nothing is rendered in the footer.
 * Refreshes on session_start, turn_end, agent_settled, tool_execution_end (8s throttle)
 * and every 60s; `/qg` forces a refresh and prints the detailed breakdown.
 * Thin adapter: delegates query + threshold decision to the `qg` core CLI
 * (`qg check --format json`); read-only, consumes no model tokens.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "qg";
const REFRESH_INTERVAL_MS = 60_000;
const MIN_SPACING_MS = 8_000;
const EXEC_TIMEOUT_MS = 15_000;
const QG_ARGS = ["check", "--format", "json"];

interface Period {
	label: string;
	used?: number;
	total?: number;
	percent: number;
	resetAt?: string;
}

interface Snapshot {
	provider: string;
	tier?: string;
	periods: { fiveHour: Period | null; weekly: Period | null; monthly: Period | null };
	fetchedAt?: number;
}

interface WindowThreshold {
	soft: number;
	hard: number;
}

interface Policy {
	level: "ok" | "soft" | "hard";
	reasons: string[];
	thresholds: {
		fiveHour: WindowThreshold;
		weekly: WindowThreshold;
		monthly: WindowThreshold;
		buffer: number;
	};
	activeWindows: string[];
	unlimited: boolean;
	guardrail: { applied: boolean; buffer: number; projected5h: number | null };
}

interface QgResult {
	snapshot: Snapshot;
	policy: Policy;
}

const WINDOW_DEFS = [
	{ key: "fiveHour", short: "5h", long: "5h" },
	{ key: "weekly", short: "wk", long: "weekly" },
	{ key: "monthly", short: "mo", long: "monthly" },
] as const;

function activeKeys(r: QgResult): Set<string> {
	if (Array.isArray(r.policy.activeWindows)) return new Set(r.policy.activeWindows);
	// 兼容旧版 qg 输出：无 activeWindows 字段时按 thresholds 推断
	const keys = new Set<string>();
	for (const w of WINDOW_DEFS) {
		const p = (r.snapshot.periods as any)?.[w.key];
		const t = (r.policy.thresholds as any)?.[w.key];
		const hasLimit = t ? Number(t.soft) > 0 || Number(t.hard) > 0 : true;
		if (p && hasLimit) keys.add(w.key);
	}
	return keys;
}

function formatLine(r: QgResult): string {
	const active = activeKeys(r);
	if (active.size === 0) return "";
	const parts: string[] = [];
	for (const w of WINDOW_DEFS) {
		if (!active.has(w.key)) continue;
		const p = (r.snapshot.periods as any)?.[w.key] as Period | null | undefined;
		if (!p) continue;
		const used = w.key === "fiveHour" && p.used !== undefined ? ` (${Math.round(p.used)}/${p.total ?? "?"})` : "";
		parts.push(`${w.short} ${Math.floor(p.percent)}%${used}`);
	}
	if (parts.length === 0) return "";
	const tag = r.policy.level === "ok" ? "" : ` [${r.policy.level}]`;
	return `QG ${parts.join(" · ")}${tag}`;
}

function fmtThreshold(t: WindowThreshold | undefined): string {
	if (!t || (Number(t.soft) <= 0 && Number(t.hard) <= 0)) return "off";
	return `soft ${Number(t.soft) > 0 ? `${t.soft}%` : "off"} / hard ${Number(t.hard) > 0 ? `${t.hard}%` : "off"}`;
}

function formatDetails(r: QgResult): string[] {
	const active = activeKeys(r);
	if (active.size === 0) return [];
	const p = r.snapshot.periods ?? {};
	const pct = (x: Period | null | undefined) => (x ? `${x.percent.toFixed(2)}%` : "n/a");
	const amt = (x: Period | null | undefined) =>
		x ? `${x.used ?? "?"}/${x.total ?? "?"}${x.resetAt ? `, reset ${x.resetAt}` : ""}` : "n/a";
	const lines = [
		`${r.snapshot.provider} ${r.snapshot.tier ?? "?"} — level ${r.policy.level}${
			r.policy.reasons.length ? ` (${r.policy.reasons.join(", ")})` : ""
		}`,
	];
	for (const w of WINDOW_DEFS) {
		if (!active.has(w.key)) continue;
		const x = (p as any)[w.key] as Period | null | undefined;
		if (!x) continue;
		lines.push(`${w.long}: ${pct(x)} ${amt(x)}`);
	}
	const th = r.policy.thresholds as any;
	if (th?.fiveHour) {
		lines.push(
			`thresholds: ` +
				WINDOW_DEFS.map((w) => `${w.long} ${fmtThreshold(th[w.key])}`).join("; ") +
				`; buffer ${th.buffer}%`,
		);
	}
	if (active.has("fiveHour") && r.policy.guardrail?.projected5h !== null && r.policy.guardrail?.projected5h !== undefined) {
		lines.push(
			`guardrail: buffer ${th.buffer}% (5h ${Number(r.policy.guardrail.projected5h).toFixed(2)}%${
				r.policy.guardrail.applied ? " => soft" : ""
			})`,
		);
	}
	return lines;
}

export default function (pi: ExtensionAPI) {
	let latest: QgResult | null = null;
	let lastError: string | null = null;
	let lastAttempt = 0;
	let inFlight = false;
	let capturedCtx: ExtensionContext | null = null;
	let lastRendered: string | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;
	let resolved: { cmd: string; preArgs: string[] } | null = null;

	async function resolveQgCommand(): Promise<{ cmd: string; preArgs: string[] }> {
		if (resolved) return resolved;
		const fs = await import("node:fs");
		const candidates: Array<{ cmd: string; preArgs: string[] }> = [];
		// 1) explicit binary override
		if (process.env.QG_BIN) candidates.push({ cmd: process.env.QG_BIN, preArgs: [] });
		// 2) qg on PATH
		try {
			const which = await pi.exec("which", ["qg"], { timeout: 5000 });
			const first = (which.stdout ?? "").split("\n")[0]?.trim();
			if (which.code === 0 && first && fs.existsSync(first)) candidates.push({ cmd: first, preArgs: [] });
		} catch {
			/* ignore */
		}
		// 3) repo-relative script (works in --symlink / project installs)
		try {
			const localBin = new URL("../../bin/qg.js", import.meta.url).pathname;
			if (fs.existsSync(localBin)) candidates.push({ cmd: "node", preArgs: [decodeURIComponent(localBin)] });
		} catch {
			/* ignore */
		}
		// 4) common install locations
		for (const c of [
			`${process.env.HOME ?? ""}/.local/bin/qg`,
			"/usr/local/bin/qg",
			"/opt/homebrew/bin/qg",
		]) {
			if (c && fs.existsSync(c)) candidates.push({ cmd: c, preArgs: [] });
		}
		resolved = candidates[0] ?? { cmd: "qg", preArgs: [] };
		return resolved;
	}

	function render(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		let text: string | undefined;
		if (latest) {
			const raw = formatLine(latest);
			if (!raw) {
				// 无配额限制（普通 API / 无 quota 订阅）：不显示状态栏
				text = undefined;
			} else {
				const color = latest.policy.level === "hard" ? "error" : latest.policy.level === "soft" ? "warning" : "accent";
				text = ctx.ui.theme.fg(color as any, raw);
			}
		} else if (lastError) {
			text = ctx.ui.theme.fg("dim", "QG ? (query failed)");
		} else {
			// 尚未取到配额数据前不显示，避免在无配额环境闪烁
			text = undefined;
		}
			if (text !== lastRendered) {
			lastRendered = text ?? null;
			ctx.ui.setStatus(STATUS_KEY, text);
		}
	}

	async function modelContextEnv(ctx: ExtensionContext): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		const m: any = (ctx as any).model;
		if (m?.provider) out.QG_MODEL_PROVIDER = String(m.provider);
		if (m?.id) out.QG_MODEL = String(m.id);
		try {
			const auth: any = await Promise.resolve((ctx as any).modelRegistry?.getProviderAuth?.(m?.provider));
			if (auth?.apiKey) out.QG_MODEL_API_KEY = String(auth.apiKey);
			if (auth?.baseUrl) out.QG_MODEL_BASE_URL = String(auth.baseUrl);
		} catch {
			/* 忽略，qg 会回退到 models.json */
		}
		return out;
	}

	async function refresh(ctx: ExtensionContext, force: boolean): Promise<QgResult | null> {
		capturedCtx = ctx;
		if (inFlight) return latest;
		const now = Date.now();
		if (!force && now - lastAttempt < MIN_SPACING_MS) return latest;
		inFlight = true;
		lastAttempt = now;
		try {
			const { cmd, preArgs } = await resolveQgCommand();
			const modelEnv = await modelContextEnv(ctx);
			const res = await pi.exec(cmd, [...preArgs, ...QG_ARGS], {
				timeout: EXEC_TIMEOUT_MS,
				env: { ...process.env, QG_CALLER_NAME: "pi", ...modelEnv },
			});
			if (res.code === 1 || res.code === undefined) {
				latest = null;
				lastError = (res.stderr || `qg exit ${res.code}`).slice(0, 200);
			} else {
				try {
					const parsed = JSON.parse(res.stdout) as QgResult;
					if (parsed?.snapshot && parsed?.policy) {
						latest = parsed;
						lastError = null;
					} else {
						latest = null;
						lastError = "unexpected qg output";
					}
				} catch {
					latest = null;
					lastError = "unexpected qg output";
				}
			}
		} catch (e: any) {
			latest = null;
			lastError = String(e?.message ?? e).slice(0, 200);
		} finally {
			inFlight = false;
		}
		render(ctx);
		return latest;
	}

	pi.on("session_start", async (_event, ctx) => {
		capturedCtx = ctx;
		render(ctx);
		void refresh(ctx, true);
		if (timer === null) {
			timer = setInterval(() => {
				if (capturedCtx) void refresh(capturedCtx, false);
			}, REFRESH_INTERVAL_MS);
			(timer as any)?.unref?.();
		}
	});

	pi.on("turn_end", async (_event, ctx) => {
		void refresh(ctx, false);
	});

	pi.on("agent_settled", async (_event, ctx) => {
		void refresh(ctx, true);
	});

	pi.on("tool_execution_end", async (_event, ctx) => {
		void refresh(ctx, false);
	});

	pi.on("model_select", async (_event, ctx) => {
		// 模型/Provider 切换后重新按实际模型解析配额来源；先清掉旧模型的配额显示
		latest = null;
		lastError = null;
		lastRendered = null;
		render(ctx);
		void refresh(ctx, true);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (timer !== null) {
			clearInterval(timer);
			timer = null;
		}
		try {
			ctx.ui.setStatus(STATUS_KEY, undefined);
		} catch {
			/* ignore */
		}
		lastRendered = null;
	});

	pi.registerCommand("qg", {
		description: "Force-refresh quotaguard quota status and show details",
		handler: async (_args, ctx) => {
			const r = await refresh(ctx, true);
			if (!r) {
				ctx.ui.notify(`QG query failed: ${lastError ?? "unknown"}`, "error");
				return;
			}
			const lines = formatDetails(r);
			ctx.ui.notify(
				lines.length ? lines.join("\n") : "当前无配额限制（状态栏不显示）",
				r.policy.level === "hard" ? "error" : r.policy.level === "soft" ? "warning" : "info",
			);
		},
	});
}
