# Providers and roadmap

quotaguard normalizes subscription quota into a single `QuotaSnapshot`, so one policy engine and all agent adapters work the same regardless of which subscription is being monitored.

## Provider contract

A provider is a small object registered in `src/providers/interface.js`:

```js
registerProvider({
  id: "my-provider",        // used by QG_PROVIDER / config.json "provider"
  label: "My subscription", // shown by `qg providers`
  async query({ env, profile }) {
    return {
      provider: "my-provider",
      tier: "pro",
      fetchedAt: Date.now(),
      // normalized windows: fiveHour / weekly / monthly (each may be null)
      periods: {
        fiveHour: { label: "5h", used: 120, total: 500, percent: 24, resetAt: "2026-01-01T00:00:00Z" },
        weekly:   { label: "weekly", used: 900, total: 5000, percent: 18, resetAt: "2026-01-07T00:00:00Z" },
        monthly:  null,
      },
    };
  },
});
```

Rules and recommendations:

- **Read-only**: providers must only read quota; no prompt confirmations, no model inference calls.
- **Normalize windows**: map the subscription's native windows to `fiveHour` / `weekly` / `monthly` (percent 0–100, optional `used`/`total`/`resetAt`). `labels` are `5h` / `weekly` / `monthly`. Missing windows are `null`.
- **No quota limits**: return an empty snapshot (`periods` all `null`) when the account has no quota subscription. The CLI and adapters then show nothing and `qg check` exits 0.
- **Errors**: throw on auth/parse failures (exit 1). Never silently fall back to another account or subscription.
- **Model context**: use `QG_MODEL_PROVIDER` / `QG_MODEL` / `QG_MODEL_API_KEY` / `QG_MODEL_BASE_URL` (passed by the Pi adapter and available from env) to resolve which account/subscription is active. The existing `src/core/model-context.js` pattern (API key → credential profile) is the reference implementation. See [Identifying the provider and subscription](#identifying-the-provider-and-subscription) for base URL and credential signals.
- **Caching**: queries go through `src/core/cache.js`; cache is keyed by provider id (+ profile when applicable) with a short TTL (`cacheTtlSeconds` / `QG_CACHE_TTL`).
- **Auth**: credentials stay in the upstream tool's own store/config; quotaguard never writes secrets. If login is required, expose a structured error so the Pi adapter can surface the SSO/login link.
- **Limits override**: users can override window totals with `limits` config or `QG_*_TOTAL` env vars; providers should report native totals and let core apply overrides.

## Planned providers

Statuses are roadmap items, not yet implemented.

| Planned id | Subscription | Native windows (typical) | Candidate data source | Status |
| :--- | :--- | :--- | :--- | :--- |
| `claude-code-subscription` | Claude Code Pro / Max subscription (Claude Code only; not Anthropic API billing or claude.ai web) | 5h session window + weekly window | Claude Code local subscription/usage data (e.g. cached usage/rate-limit metadata) or an authenticated account usage endpoint; model provider/baseUrl identifies Anthropic | Planned |
| `codex-subscription` | OpenAI Codex (ChatGPT Plus / Pro) | 5h + weekly rate limits (per model family in upstream) | Codex local session logs / rate-limit snapshots (`~/.codex/sessions/*` may contain `rate_limits`) or Codex account usage endpoint; model provider identifies OpenAI/Codex | Planned |
| `google-ai-subscription` | Google AI / Gemini subscription | quota windows exposed by Gemini CLI / Code Assist (may be daily or per-model) | Gemini CLI / Code Assist local auth + quota endpoint; **third-party/other agent integration is not currently supported except Google AI Ultra plan** | Planned (limited: Ultra plan only for other agents) |

Google AI caveat: the Google AI subscription is currently not usable from other agents/tools (outside Google's own Gemini CLI / Code Assist flow) except on the **Google AI Ultra plan**. Keep `google-ai-subscription` disabled/fail-closed for other agents on non-Ultra plans; detect the plan/tier from the auth store and only enable cross-agent quota when it is Ultra. Do not fall back to an API key or Vertex/ADC billing quota.

Implementation notes for these providers:

1. Add `src/providers/<provider>.js` implementing `query({ env, profile })`.
2. Register it in `src/providers/interface.js` with aliases.
3. Extend `src/core/model-context.js` (or add provider-specific resolvers) so the active Pi/CLI model provider (e.g. `anthropic`, `openai`, `google`) maps to the right account/credential.
4. Add mock fixtures and unit tests in `test/` (no real network in tests).
5. Update `qg providers`, README, and `docs/PLAN.md`.

Multi-subscription display (showing several providers at once) is a separate Phase 5 item in `docs/PLAN.md`; the current schema already isolates each provider's cache and policy evaluation.

## Identifying the provider and subscription

`qg config` already reports a `detectedProvider` line/field (implemented in `src/core/credential-detect.js`): it combines the runtime model context, baseUrl classification and local credential stores described below, returning provider id, family, subscription flag, confidence, auth mode/tier/profile/account suffix/source and the signals used. Planned providers can reuse this module and add their own auth store readers.

`baseUrl` is a useful first signal but it is **not sufficient** on its own: the same base URL can serve multiple accounts/subscriptions (for example two Agent Plan tiers), proxies and OpenAI-compatible aggregators reuse standard-looking URLs, and a provider can be accessed through a custom gateway URL. Use layered detection and never guess across accounts.

Recommended precedence:

1. **Explicit selection** — `QG_PROVIDER` / `--provider`-style flags and `config.json` `"provider"`. Always wins.
2. **Runtime model context** — what the agent says it is using:
   - Pi: `ctx.model.provider` / `ctx.model.id` (`QG_MODEL_PROVIDER` / `QG_MODEL` / `PI_PROVIDER` / `PI_MODEL`) plus `modelRegistry.getProviderAuth()` (`apiKey`, `baseUrl`).
   - Claude Code: hook/statusline stdin payload (`model`, `transcript_path`), env (`ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`), `~/.claude/settings.json` / `.claude.json`.
   - Codex: env (`OPENAI_BASE_URL`, `OPENAI_MODEL`, `CODEX_HOME`), `~/.codex/config.toml` (`model`, `model_provider`), session JSONL `turn_context`/model entries.
   - Gemini: env (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_CLOUD_PROJECT`), `~/.gemini/settings.json`.
   - `config.json` `"models"` mapping (`provider`, `provider/model`, `model`) overrides profile/limits per model.
3. **Local credentials / auth store** — the most authoritative signal for *which subscription/account*, not just the vendor:
   - Volcengine / Agent Plan: `~/.arkcli/config.yaml` profiles (`type: agent-plan|platform|coding-plan`, `api_key` / `available_api_keys`, `plan_tier`, `identity_key`), matched by the active model API key.
   - Claude Code Pro/Max: `~/.claude/.credentials.json` (OAuth account/subscription metadata) and `~/.claude.json` `oauthAccount`; subscription auth is OAuth, not an API key.
   - Codex / ChatGPT subscription: `~/.codex/auth.json` (`auth_mode: chatgpt`, `tokens.account_id`, or `OPENAI_API_KEY`), `~/.codex/config.toml`.
   - Google AI / Gemini Code Assist: `~/.gemini/oauth_creds.json`, `~/.gemini/settings.json`, Application Default Credentials (`~/.config/gcloud/application_default_credentials.json`).
4. **`baseUrl` URL pattern** — normalize with `new URL()` and match hostname/path, not raw substring:
   - Volcengine Agent Plan: `*.volces.com` + path prefix `/api/plan` (e.g. `/api/plan/v3`); `volces.com` without `/api/plan` is a platform/API endpoint, not a plan subscription.
   - Anthropic / Claude Code: `api.anthropic.com` (or `ANTHROPIC_BASE_URL` custom gateway) plus `~/.claude/.credentials.json` → candidate `claude-code-subscription` (only the Claude Code Pro/Max subscription; plain Anthropic API keys or claude.ai web usage are not this subscription).
   - OpenAI / Codex: `api.openai.com`, `chatgpt.com/backend-api` → candidate `codex-subscription`; subscription usage comes from the ChatGPT/Codex auth store, not a `sk-` API key.
   - Google AI: `generativelanguage.googleapis.com`, `cloudcode-pa.googleapis.com` (Code Assist), `aiplatform.googleapis.com` (Vertex) → candidate `google-ai-subscription`; Vertex/ADC is platform billing, not a consumer AI Pro/Ultra subscription.
   - Aggregators/proxies (OneAPI, LiteLLM, OpenRouter, custom gateways) keep the vendor's protocol but not the subscription — require explicit provider/account mapping and do not auto-detect a consumer subscription from their base URL.
5. **API key format** (hint only): `ark-` (Volcengine; plan vs platform needs profile/plan_tier), `sk-ant-` (Anthropic API key; OAuth tokens differ), `sk-`/`sk-proj-` (OpenAI API key, not ChatGPT subscription), `AIza...` (Google API key) — insufficient to prove a consumer subscription.
6. **Model id / family** (hint only): `claude-*`, `gpt-*` / `codex-*`, `gemini-*`; custom aliases and multi-provider routers make this ambiguous.
7. **Local agent metadata** (supporting evidence): Codex session logs may carry `rate_limits` snapshots; Claude Code transcripts/usage cache may carry subscription rate-limit metadata; Pi session/model config. Use these only to confirm the account/subscription selected in steps 1–3.

When signals conflict or the subscription cannot be proven, keep the existing fail-closed behaviour: report the active provider/key and ask for explicit `models` mapping (`profile` / `allowDefault`) or logout/login rather than displaying another subscription's quota.

Per-provider signal summary (planned):

| Provider | Strongest identifier | `baseUrl` patterns | Credential / subscription store |
| :--- | :--- | :--- | :--- |
| Volcengine Agent Plan | active model API key → arkcli profile | `*.volces.com/api/plan*` | `~/.arkcli/config.yaml` (`agent-plan` profiles, `plan_tier`) |
| Claude Code Pro/Max | OAuth account + `~/.claude` subscription metadata | `api.anthropic.com`, `ANTHROPIC_BASE_URL` | `~/.claude/.credentials.json`, `~/.claude.json` |
| OpenAI Codex | ChatGPT auth mode + account id | `api.openai.com`, `chatgpt.com` | `~/.codex/auth.json`, `~/.codex/config.toml`, session rate limits |
| Google AI / Gemini | Gemini OAuth/ADC account + CLI quota response | `generativelanguage.googleapis.com`, `cloudcode-pa.googleapis.com`, `aiplatform.googleapis.com` | `~/.gemini/oauth_creds.json`, `~/.gemini/settings.json`, ADC |
