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
- **Model context**: use `QG_MODEL_PROVIDER` / `QG_MODEL` / `QG_MODEL_API_KEY` / `QG_MODEL_BASE_URL` (passed by the Pi adapter and available from env) to resolve which account/subscription is active. The existing `src/core/model-context.js` pattern (API key → credential profile) is the reference implementation.
- **Caching**: queries go through `src/core/cache.js`; cache is keyed by provider id (+ profile when applicable) with a short TTL (`cacheTtlSeconds` / `QG_CACHE_TTL`).
- **Auth**: credentials stay in the upstream tool's own store/config; quotaguard never writes secrets. If login is required, expose a structured error so the Pi adapter can surface the SSO/login link.
- **Limits override**: users can override window totals with `limits` config or `QG_*_TOTAL` env vars; providers should report native totals and let core apply overrides.

## Planned providers

Statuses are roadmap items, not yet implemented.

| Planned id | Subscription | Native windows (typical) | Candidate data source | Status |
| :--- | :--- | :--- | :--- | :--- |
| `claude-subscription` | Claude Code Pro / Max (Anthropic) | 5h session window + weekly window | Claude Code local subscription/usage data (e.g. cached usage/rate-limit metadata) or an authenticated account usage endpoint; model provider/baseUrl identifies Anthropic | Planned |
| `codex-subscription` | OpenAI Codex (ChatGPT Plus / Pro) | 5h + weekly rate limits (per model family in upstream) | Codex local session logs / rate-limit snapshots (`~/.codex/sessions/*` may contain `rate_limits`) or Codex account usage endpoint; model provider identifies OpenAI/Codex | Planned |
| `google-ai-subscription` | Google AI Pro / Ultra / Gemini Code Assist | quota windows exposed by Gemini CLI / Code Assist (may be daily or per-model) | Gemini CLI / Code Assist local auth + quota endpoint; map native window(s) to `fiveHour` / `weekly` / `monthly` or extend window definitions | Planned |

Implementation notes for these providers:

1. Add `src/providers/<provider>.js` implementing `query({ env, profile })`.
2. Register it in `src/providers/interface.js` with aliases.
3. Extend `src/core/model-context.js` (or add provider-specific resolvers) so the active Pi/CLI model provider (e.g. `anthropic`, `openai`, `google`) maps to the right account/credential.
4. Add mock fixtures and unit tests in `test/` (no real network in tests).
5. Update `qg providers`, README, and `docs/PLAN.md`.

Multi-subscription display (showing several providers at once) is a separate Phase 5 item in `docs/PLAN.md`; the current schema already isolates each provider's cache and policy evaluation.
