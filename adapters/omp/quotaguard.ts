/**
 * Pi extension: quotaguard quota status bar (footer).
 *
 * Source of truth: quotaguard repo `adapters/omp/quotaguard.ts`
 * Install (global): `./scripts/install.sh --target omp` (or copy to ~/.omp/agent/extensions/quotaguard.ts)
 * Reload in omp: `/reload`
 * omp (Oh My Pi) is a Pi fork with a Pi-compatible extension API; this adapter uses
 * `@oh-my-pi/pi-coding-agent` types and the omp model registry methods
 * (getApiKeyForProvider / getProviderBaseUrl, falling back to getProviderAuth).
 *
 * Shows: `QG 5h 24% (494/2000) · wk 91% [soft]`
 * Only windows that have limits are shown; when the account has no quota limits
 * (normal API / no-quota subscription) nothing is rendered in the footer.
 * Refreshes on session_start, turn_end, agent_settled, tool_execution_end (8s throttle)
 * and every 60s; `/qg` forces a refresh and prints the detailed breakdown.
 * Thin adapter: delegates query + threshold decision to the `qg` core CLI
 * (`qg check --format json`); read-only, consumes no model tokens.
 */

import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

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
	let ssoInFlight = false;
	let pendingSsoKey: string | null = null;
	let refreshGeneration = 0;
	let lastModelKey: string | null = null;
	let pendingRefresh: { ctx: ExtensionContext; force: boolean } | null = null;
	const ssoAttempted = new Set<string>();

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
			if (lastError.startsWith("SSO")) {
				const prov = (ctx as any).model?.provider;
				text = ctx.ui.theme.fg("warning", prov ? `QG requires SSO: ${prov} (see link)` : "QG requires SSO (see link)");
			} else {
				text = ctx.ui.theme.fg("dim", "QG ? (query failed)");
			}
		} else {
			// 尚未取到配额数据前不显示，避免在无配额环境闪烁
			text = undefined;
		}
			if (text !== lastRendered) {
			lastRendered = text ?? null;
			ctx.ui.setStatus(STATUS_KEY, text);
		}
	}

	function extractJsonObject(text: string): any | null {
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

	// QG_AUTO_SSO: 0 = manual copy only; 1 = auto-open with manual fallback; auto/unset = ask each time (1 auto / 2 manual).
	function ssoMode(): "auto" | "open" | "copy" {
		const v = String(process.env.QG_AUTO_SSO ?? "auto").trim().toLowerCase();
		if (v === "0" || v === "false" || v === "no" || v === "off" || v === "copy" || v === "manual") return "copy";
		if (v === "1" || v === "true" || v === "yes" || v === "on" || v === "open") return "open";
		return "auto";
	}

	// 注意：Pi 的 pi.exec 不支持 env 选项（spawn 不传 env，子进程继承宿主 process.env）；
	// 需要注入环境变量时用 env 命令包装参数（与旧 afp-status.ts 做法一致）。
	async function execWithEnv(
		cmd: string,
		preArgs: string[],
		args: string[],
		envExtra: Record<string, string>,
		timeout: number,
	): Promise<{ code: number; stdout: string; stderr: string }> {
		const pairs = Object.entries(envExtra).map(([k, v]) => `${k}=${v}`);
		const res = await pi.exec("env", [...pairs, cmd, ...preArgs, ...args], { timeout });
		return { code: res.code, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
	}

	// QG_SSO_OPEN=auto|1 opens the SSO URL in the system browser; default/copy keeps the current copy-link mode.
	function shouldAutoOpenSso(): boolean {
		const v = String(process.env.QG_SSO_OPEN ?? "copy").trim().toLowerCase();
		return v === "1" || v === "true" || v === "auto" || v === "open";
	}

	async function openSsoUrl(url: string): Promise<boolean> {
		const candidates: Array<[string, string[]]> =
			process.platform === "darwin"
				? [["open", [url]]]
				: process.platform === "win32"
					? [["cmd.exe", ["/c", "start", "", url]]]
					: [
							["xdg-open", [url]],
							["gio", ["open", url]],
							["wslview", [url]],
						];
		for (const [cmd, args] of candidates) {
			try {
				const res = await pi.exec(cmd, args, { timeout: 10_000 });
				if (res.code === 0) return true;
			} catch {
				/* try next opener */
			}
		}
		return false;
	}

	async function startAutoSso(ctx: ExtensionContext, dedupeKey: string): Promise<void> {
		if (ssoInFlight) {
			pendingSsoKey = dedupeKey;
			return;
		}
		ssoInFlight = true;
		const m: any = (ctx as any).model;
		const providerName = m?.provider ? String(m.provider) : "unknown";
		const modelId = m?.id ? String(m.id) : null;
		const providerLabel = `provider "${providerName}"${modelId ? ` (model "${modelId}")` : ""}`;
		try {
			if (ctx.hasUI) {
				ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("warning", `QG SSO starting: ${providerName}…`));
				lastRendered = null;
			}
			// Phase 1: 启动火山 SSO（无浏览器两段式，打印 authorize_url 后退出）
			const phase1 = await execWithEnv(
				"arkcli",
				[],
				["auth", "login", "volc-sso", "--no-browser"],
				{ ARKCLI_NO_UPDATE_NOTIFIER: "1" },
				30_000,
			);
			const data = extractJsonObject(phase1.stdout ?? "");
			const url = data?.authorize_url ? String(data.authorize_url) : "";
			if (phase1.code !== 0 || !url) {
				const msg = (phase1.stderr || phase1.stdout || `arkcli auth login exit ${phase1.code}`).slice(0, 300);
				if (ctx.hasUI) ctx.ui.notify(`quotaguard auto SSO failed to start for ${providerLabel}: ${msg}`, "error");
				lastError = `auto SSO failed for ${providerName}: ${msg}`;
				return;
			}

			const mode = ssoMode();
			// auto: ask at auth time (1 auto-open / 2 manual copy); 0: copy only; 1: auto-open only.
			let openMode = mode === "open";
			if (mode === "auto") {
				const ssoOptions = [
					"1. Open the SSO URL in browser automatically (fallback to manual copy if it fails)",
					"2. Show the SSO URL for manual/copy open (current mode)",
				];
				const promptTitle = `quotaguard: SSO authentication needed for ${providerLabel}. How do you want to open the SSO link?`;
				let selected: any;
				if (ctx.hasUI && typeof (ctx.ui as any).select === "function") {
					try {
						// Give any just-closed model picker overlay time to release focus before opening the selector.
						await new Promise((r) => setTimeout(r, 50));
						selected = await (ctx.ui as any).select(promptTitle, ssoOptions);
					} catch {
						selected = undefined;
					}
				}
				if (selected === undefined || selected === null) {
					// Fallback: some hosts cannot present/confirm the selector; ask by typing 1 or 2 instead.
					const inputFn = (ctx.ui as any)?.input;
					if (ctx.hasUI && typeof inputFn === "function") {
						try {
							const typed = await inputFn.call(
								ctx.ui,
								`${promptTitle}\n1) Auto-open SSO URL in browser (fallback to manual copy)\n2) Manual copy/show link\nType 1 or 2 (default 2):`,
								"2",
							);
							const v = String(typed ?? "").trim().toLowerCase();
							openMode = v === "1" || v === "auto" || v === "open";
						} catch {
							openMode = false;
						}
					} else {
						// non-interactive fallback (legacy QG_SSO_OPEN=auto opt-in; default manual copy)
						openMode = shouldAutoOpenSso();
					}
				} else {
					openMode = String(selected).trim().startsWith("1");
				}
			}
			let opened = false;
			if (openMode) {
				opened = await openSsoUrl(url);
				if (ctx.hasUI) {
					ctx.ui.notify(
						opened
							? `quotaguard: opened SSO URL in browser for ${providerLabel}.`
							: `quotaguard: could not open browser automatically for ${providerLabel}; falling back to manual copy mode.`,
						opened ? "info" : "warning",
					);
				}
			}
			const instructions = [
				`quotaguard: ${providerLabel} is not authenticated (API key does not match any arkcli profile); Volcengine SSO login has been started automatically.`,
				`Target: provider "${providerName}"${modelId ? ` · model "${modelId}"` : ""}`,
				opened
					? "Browser opened automatically; if it did not open, use this URL:"
					: "1) Open the following URL in any browser to complete SSO (copy the link if needed):",
				url,
				"2) Copy the base64 authorization code shown on the page and paste it into the next input prompt.",
			];
			if (ctx.hasUI) {
				if (typeof (ctx.ui as any).setWidget === "function") {
					(ctx.ui as any).setWidget("quotaguard-sso", instructions);
				}
				ctx.ui.notify(instructions.join("\n"), "warning");
			}

			let code = "";
			if ((ctx as any).mode === "tui" && typeof (ctx.ui as any).input === "function") {
				const pasted = await (ctx.ui as any).input(`quotaguard: paste Volcengine SSO authorization code (base64) for ${providerName}:`, "");
				code = String(pasted ?? "").trim();
			}
			if (!code) {
				if (ctx.hasUI) {
					if (typeof (ctx.ui as any).setWidget === "function") (ctx.ui as any).setWidget("quotaguard-sso", undefined);
					ctx.ui.notify(
						`quotaguard: no authorization code entered for ${providerLabel}. You can complete login manually:\narkcli auth login --no-browser --code <code>\nor finish in the browser first: ${url}`,
						"warning",
					);
				}
				lastError = `SSO pending for ${providerName} (run /qg-sso to restart)`;
				ssoAttempted.delete(dedupeKey);
				return;
			}

			// Phase 2: 提交授权码完成登录
			const phase2 = await execWithEnv(
				"arkcli",
				[],
				["auth", "login", "--no-browser", "--code", code],
				{ ARKCLI_NO_UPDATE_NOTIFIER: "1" },
				30_000,
			);
			if (ctx.hasUI && typeof (ctx.ui as any).setWidget === "function") {
				(ctx.ui as any).setWidget("quotaguard-sso", undefined);
			}
			if (phase2.code !== 0) {
				const msg = (phase2.stderr || phase2.stdout || `arkcli auth login exit ${phase2.code}`).slice(0, 300);
				if (ctx.hasUI) {
					ctx.ui.notify(
						`quotaguard SSO login failed for ${providerLabel}: ${msg}\nRun /qg-sso to restart SSO and re-enter the authorization code.`,
						"error",
					);
				}
				lastError = `SSO login failed for ${providerName} (run /qg-sso to retry)`;
				// allow the automatic path to trigger again on the next refresh/model switch
				ssoAttempted.delete(dedupeKey);
				return;
			}
			if (ctx.hasUI) ctx.ui.notify(`quotaguard: SSO login succeeded for ${providerName}, re-checking quota…`, "info");
			lastError = null;
			latest = null;
			await refresh(ctx, true);
		} catch (e: any) {
			if (ctx.hasUI) ctx.ui.notify(`quotaguard auto SSO error for ${providerLabel}: ${String(e?.message ?? e).slice(0, 200)}`, "error");
			lastError = String(e?.message ?? e).slice(0, 200);
			// 同一 key 不重复尝试
			ssoAttempted.add(dedupeKey);
		} finally {
			ssoInFlight = false;
			render(ctx);
			if (pendingSsoKey) {
				const nextKey = pendingSsoKey;
				pendingSsoKey = null;
				const m: any = (capturedCtx as any)?.model;
				const currentKey = `${m?.provider ?? ""}/${m?.id ?? ""}`;
				// 仅在当前模型仍是待认证的那个 provider/model 时重新触发
				if (nextKey === currentKey && capturedCtx) {
					void startAutoSso(capturedCtx, nextKey);
				}
			}
		}
	}

	async function providerAuthInfo(ctx: ExtensionContext): Promise<{ apiKey: string; baseUrl: string }> {
		const m: any = (ctx as any).model;
		if (!m?.provider) return { apiKey: "", baseUrl: "" };
		const reg: any = (ctx as any).modelRegistry;
		let apiKey = "";
		let baseUrl = "";
		try {
			if (typeof reg?.getProviderAuth === "function") {
				// Pi-style AuthResult { auth: { apiKey, baseUrl } }; may not exist on omp.
				const authRes: any = await Promise.resolve(reg.getProviderAuth(m.provider));
				const auth = authRes?.auth ?? authRes;
				if (auth?.apiKey) apiKey = String(auth.apiKey);
				if (auth?.baseUrl) baseUrl = String(auth.baseUrl);
			}
		} catch {
			/* try omp registry methods below */
		}
		if (!apiKey) {
			try {
				if (typeof reg?.getApiKeyForProvider === "function") {
					apiKey = String((await reg.getApiKeyForProvider(m.provider)) ?? "");
				} else if (typeof reg?.getApiKeyWithCredentialForProvider === "function") {
					const r = await reg.getApiKeyWithCredentialForProvider(m.provider);
					if (r?.apiKey) apiKey = String(r.apiKey);
				}
			} catch {
				/* ignore */
			}
		}
		if (!baseUrl) {
			try {
				if (typeof reg?.getProviderBaseUrl === "function") baseUrl = String(reg.getProviderBaseUrl(m.provider) ?? "");
			} catch {
				/* ignore */
			}
		}
		if (!baseUrl && m?.baseUrl) baseUrl = String(m.baseUrl);
		return { apiKey, baseUrl };
	}

	async function modelContextEnv(ctx: ExtensionContext): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		const m: any = (ctx as any).model;
		if (m?.provider) out.QG_MODEL_PROVIDER = String(m.provider);
		if (m?.id) out.QG_MODEL = String(m.id);
		const { apiKey, baseUrl } = await providerAuthInfo(ctx);
		if (apiKey) out.QG_MODEL_API_KEY = apiKey;
		if (baseUrl) out.QG_MODEL_BASE_URL = baseUrl;
		return out;
	}

	function needsSsoForError(errText: string): boolean {
		return (
			errText.includes("does not match any arkcli profile") ||
			errText.includes("cannot resolve API key for active model provider") ||
			errText.includes("NotLogin") ||
			errText.includes("arkcli auth login") ||
			errText.includes("not logged in")
		);
	}

	function modelDedupeKey(ctx: ExtensionContext): string {
		const m: any = (ctx as any).model;
		return `${m?.provider ?? ""}/${m?.id ?? ""}`;
	}

	/** 切换模型/Provider 后：未拿到认证信息时直接给出 SSO 认证链接。 */
	async function maybeStartSsoOnSelect(ctx: ExtensionContext): Promise<void> {
		const m: any = (ctx as any).model;
		if (!m?.provider) return;
		const { apiKey } = await providerAuthInfo(ctx);
		if (apiKey) return;
		const key = modelDedupeKey(ctx);
		if (ssoAttempted.has(key)) return;
		ssoAttempted.add(key);
		void startAutoSso(ctx, key);
	}

	async function refresh(ctx: ExtensionContext, force: boolean): Promise<QgResult | null> {
		capturedCtx = ctx;
		// omp has no model_select event; detect model/provider switch on any refresh trigger.
		const curKey = modelDedupeKey(ctx);
		let forceNow = force;
		if (curKey !== lastModelKey) {
			lastModelKey = curKey;
			refreshGeneration++;
			latest = null;
			lastError = null;
			lastRendered = null;
			ssoAttempted.clear();
			forceNow = true;
			render(ctx);
			void maybeStartSsoOnSelect(ctx);
		}
		if (inFlight) {
			// 正在查询时又发起强制刷新（如切换模型/Provider）：排队，待本次结束后用最新 ctx 重新查询
			if (forceNow) pendingRefresh = { ctx, force: true };
			return latest;
		}
		const now = Date.now();
		if (!forceNow && now - lastAttempt < MIN_SPACING_MS) return latest;
		inFlight = true;
		lastAttempt = now;
		const gen = refreshGeneration;
		let schedulePending = false;
		try {
			const { cmd, preArgs } = await resolveQgCommand();
			const modelEnv = await modelContextEnv(ctx);
			const res = await execWithEnv(
				cmd,
				preArgs,
				QG_ARGS,
				{ QG_CALLER_NAME: "pi", ...modelEnv },
				EXEC_TIMEOUT_MS,
			);
			if (gen !== refreshGeneration) {
				// 查询期间模型/Provider 已切换：丢弃旧结果，结束后按最新模型重新查询
				schedulePending = true;
			} else if (res.code === 1 || res.code === undefined) {
				latest = null;
				const errText = (res.stderr || `qg exit ${res.code}`).trim();
				lastError = errText.slice(0, 200);
				// 未认证（实际模型 Key 未匹配到 arkcli profile / arkcli 未登录）→ 直接给出 SSO 认证链接
				if (res.code === 1 && needsSsoForError(errText)) {
					const dedupeKey = modelDedupeKey(ctx);
					const prov = (ctx as any).model?.provider;
					lastError = `SSO pending for ${prov ?? "active provider"} (open the link to authenticate)`;
					if (!ssoAttempted.has(dedupeKey)) {
						ssoAttempted.add(dedupeKey);
						void startAutoSso(ctx, dedupeKey);
					}
				}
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
			if (gen === refreshGeneration) {
				latest = null;
				lastError = String(e?.message ?? e).slice(0, 200);
			} else {
				schedulePending = true;
			}
		} finally {
			inFlight = false;
		}
		if (gen === refreshGeneration || !schedulePending) render(ctx);
		const pending = pendingRefresh;
		if (pending) {
			pendingRefresh = null;
			void refresh(pending.ctx, pending.force);
		} else if (schedulePending) {
			void refresh(capturedCtx ?? ctx, true);
		}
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

	pi.on("tool_execution_end", async (_event, ctx) => {
		void refresh(ctx, false);
	});

	pi.on("agent_end", async (_event, ctx) => {
		void refresh(ctx, false);
	});

	pi.on("session_switch", async (_event, ctx) => {
		capturedCtx = ctx;
		lastModelKey = null;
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

	pi.registerCommand("qg-sso", {
		description: "Restart Volcengine SSO login (re-enter the authorization code) for the active provider",
		handler: async (_args, ctx) => {
			const m: any = (ctx as any).model;
			const key = modelDedupeKey(ctx);
			ssoAttempted.delete(key);
			ssoAttempted.add(key); // keep marked so the automatic path does not double-trigger
			if (ctx.hasUI && typeof (ctx.ui as any).setWidget === "function") (ctx.ui as any).setWidget("quotaguard-sso", undefined);
			lastError = null;
			await startAutoSso(ctx, key);
			if (ctx.hasUI) {
				const label = m?.provider ? `provider "${m.provider}"` : "the active provider";
				ctx.ui.notify(`quotaguard: SSO restart requested for ${label}.`, "info");
			}
		},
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
				lines.length ? lines.join("\n") : "no quota limits currently (status bar hidden)",
				r.policy.level === "hard" ? "error" : r.policy.level === "soft" ? "warning" : "info",
			);
		},
	});
}
