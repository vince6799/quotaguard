# quotaguard

AI subscription quota guard: one place to monitor multi-window quota (5h / weekly / monthly) for Agent Plan and other subscriptions, and inject stop/handover constraints into Claude Code, Codex, Pi, etc. when soft / hard thresholds are reached.

- Repository: <https://github.com/vince6799/quotaguard>
- Default CLI: `qg` (zero runtime dependencies, Node.js >= 20)
- Current provider: `volcengine-agent-plan` (alias `volcengine`, read-only wrapper around `arkcli usage plan --product agent-plan --format json`)
- Status bar example: `QG 5h 24% (494/2000) · wk 91% [soft]`

**English** | [简体中文](./README.zh-CN.md) · Online docs: [English](https://vince6799.github.io/quotaguard/) | [简体中文](https://vince6799.github.io/quotaguard/zh-CN/)

See `docs/PLAN.md` for the detailed design and phased plan.

## Provider roadmap

Currently built in: `volcengine-agent-plan` (aliases `volcengine`). Future providers planned for the same `QuotaSnapshot` / policy engine / adapters:

| Planned provider | Subscription | Windows | Data source (candidate) |
| :--- | :--- | :--- | :--- |
| `claude-code-subscription` | Claude Code Pro / Max subscription (Claude Code only, not Anthropic API billing / claude.ai) | 5h + weekly | Claude Code local usage/rate-limit metadata or authenticated account usage endpoint |
| `codex-subscription` | OpenAI Codex (ChatGPT Plus / Pro) | 5h + weekly | Codex local session rate-limit snapshots or account usage endpoint |
| `google-ai-subscription` | Google AI / Gemini subscription — **not usable from other agents except Google AI Ultra plan** | quota windows from Gemini CLI / Code Assist (mapped to 5h/weekly/monthly) | Gemini CLI / Code Assist auth + quota endpoint (enable only for Ultra; fail-closed otherwise) |

Providers are pluggable via `registerProvider()` (`{ id, label, query({ env, profile }) -> QuotaSnapshot }`). See [`docs/PROVIDERS.md`](https://github.com/vince6799/quotaguard/blob/main/docs/PROVIDERS.md) for the contract, layered provider/subscription identification (baseUrl + local credential stores), auth/model-context rules and implementation checklist. `qg config` already reports a `detectedProvider` line (and JSON field) using local credential stores: `~/.arkcli/config.yaml`, `~/.claude/.credentials.json` / `~/.claude.json`, `~/.codex/auth.json` / `config.toml`, `~/.gemini/oauth_creds.json` / `settings.json` and gcloud ADC.

## Quick start

### Option 1: install directly from GitHub (curl bootstrap, no clone needed)

```bash
# Pulls the repo into ~/.local/share/quotaguard and installs the qg CLI + agent adapters
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash

# With options (target agents / symlink / project scope / auto-merge Claude settings)
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh \
  | bash -s -- --target pi,claude --symlink --merge-settings
```

Bootstrap rules (start of `scripts/install.sh`):

- Repo directory: `QG_HOME` (default `~/.local/share/quotaguard`)
- If git is available and `QG_PREFER_TARBALL=1` is not set: `git clone --depth 1 --branch $QG_REF`; if a git repo already exists, `fetch` + `checkout FETCH_HEAD`
- Otherwise download `${QG_TARBALL_URL}` (default `https://github.com/vince6799/quotaguard/archive/refs/heads/${QG_REF}.tar.gz`)
- Environment overrides: `QG_HOME`, `QG_REF` (default `main`), `QG_REPO_URL` (default `https://github.com/vince6799/quotaguard.git`), `QG_TARBALL_URL`, `QG_PREFER_TARBALL=1`

### Option 2: git clone / local install

```bash
git clone https://github.com/vince6799/quotaguard.git
cd quotaguard
./scripts/install.sh            # install CLI + adapters (auto-detects agents; default copy, global)
npm test                        # unit tests (no network / arkcli needed)
```

`install.sh` options (run `--help`):

| Option | Description |
| :--- | :--- |
| `--target <list>` | Target agents, comma-separated or repeated: `pi`, `claude`, `codex`, `omp`; auto-detects (`~/.pi/agent`/`pi`, `~/.claude`/`claude`, `~/.codex`/`codex`, `~/.omp/agent`/`omp`) when omitted, defaults to `pi,claude,codex,omp` if none detected |
| `--copy` | Copy adapters (default) |
| `--symlink` | Symlink adapters to repo files (updates automatically with the repo) |
| `--global` | Global scope (default): writes to `~/.pi/agent/extensions/`, `~/.claude/`, `~/.codex/` |
| `--project` | Project scope: writes to `./.pi/extensions/`, `./.claude/`, `./.codex/` (CLI still installed to `--bin-dir`) |
| `--with-rules` | Also runs `qg init-rules --dir $PWD` (writes `docs/AGENT_RULES.md`, `docs/HANDOVER.md`; existing files skipped); if targets include claude/codex and `CLAUDE.md`/`AGENTS.md` exist, appends the rule snippet marked `<!-- quotaguard-rules -->` |
| `--merge-settings` | claude target only: backs up `settings.json` to `settings.json.bak` and auto-merges `statusLine` and the `UserPromptSubmit` hook (without it, only prints the config snippet and does not modify settings.json) |
| `--bin-dir <dir>` | qg CLI symlink directory, default `${QG_BIN_DIR:-$HOME/.local/bin}` |
| `--uninstall` | Uninstall adapters, restore Claude settings, remove install record (see [Uninstall and complete removal](#uninstall-and-complete-removal)) |
| `--update` | If the repo is a git repo, `git pull --ff-only`, then re-run install with the same args minus `--update` |

Install behavior:

- Always creates the CLI symlink: `$BIN_DIR/qg -> <repo>/bin/qg.js` (`$BIN_DIR` defaults to `~/.local/bin`)
- Adapter paths (global): `~/.pi/agent/extensions/quotaguard.ts`, `~/.claude/statusline.sh`, `~/.claude/hooks/qg-gate.cjs`, `~/.codex/qg-check.sh`, `~/.omp/agent/extensions/quotaguard.ts` (omp agent dir respects `PI_CONFIG_DIR`, named profiles and `PI_CODING_AGENT_DIR`)
- Adapter paths (project): `$PWD/.pi/extensions/quotaguard.ts`, `$PWD/.claude/statusline.sh`, `$PWD/.claude/hooks/qg-gate.cjs`, `$PWD/.codex/qg-check.sh`, `$PWD/.omp/extensions/quotaguard.ts`
- Install parameters are saved to `~/.config/quotaguard/install.json` (respects `XDG_CONFIG_HOME`): `targets`, `mode`, `scope`, `projectDir` (project only), `binDir`, `withRules`, `mergeSettings`, reused by `qg update`
- Runs environment checks and warns about: Node < 20, missing `arkcli`, `$BIN_DIR` not in `PATH` (add it or set `QG_BIN=$BIN_DIR/qg`); `jq` is optional (qg parses JSON itself)
- The installer never logs into `arkcli`; run `arkcli auth login` in a terminal before first use (the Pi adapter can auto-trigger SSO when the key matches no profile, see below)

### Option 3: npm global install (CLI only)

```bash
# github: shorthand (npm needs git ls-remote/clone, slower)
npm install -g github:vince6799/quotaguard
# Or install the main tarball directly (faster, recommended):
npm install -g https://github.com/vince6799/quotaguard/archive/refs/heads/main.tar.gz

# npm only installs the qg CLI; run the installer once to install adapters and write install.json (qg update can then reinstall adapters)
bash "$(npm root -g)/quotaguard/scripts/install.sh"
```

- `package.json` has no `postinstall`: when npm 10 installs a git dependency it first runs npm in a temporary clone; a `postinstall` triggers a global reinstall there and fails with `uv_cwd`, so adapters are installed separately by `install.sh`
- You can also run it without installing via `npx`: `npx -y github:vince6799/quotaguard check`

### Usage

```bash
# Show current quota and policy (default details; prints QG ? on query failure, exit code always 0)
qg status
qg status --format line       # QG 5h 24% (494/2000) · wk 91% [soft]
qg status --format json

qg check                      # one-line summary; exit 0=ok / 2=soft / 3=hard / 1=error
qg check --format json
qg check --model-provider <pi-provider> --model <model-id>

qg providers                  # list available providers
qg config                     # show effective config (provider/cache/thresholds/limits/model context)
qg thresholds                 # show effective thresholds
qg handover                   # create/refresh <cwd>/docs/HANDOVER.md
qg init-rules                 # write <cwd>/docs/AGENT_RULES.md and HANDOVER.md
qg update                     # update code and reinstall adapters from install.json
```

## Thresholds, evaluation, and exit codes

Default thresholds (soft / hard configured independently per window; `0` means that level is unlimited; `soft=0 && hard=0` disables the window):

| Level | 5h window (default) | weekly window (default) | monthly window (default) | Action |
| :--- | :--- | :--- | :--- | :--- |
| soft | ≥ 75% | ≥ 88% | ≥ 98.5% | Finish the current micro-task to a clean committable state; start no new micro-task |
| hard | ≥ 85% | ≥ 95% | ≥ 99% | Stop immediately, write HANDOVER, end this round |

- Environment overrides (env takes precedence over config; legacy `AFP_*` names supported):
  - 5h: `QG_SOFT` / `QG_HARD` (legacy `AFP_SOFT` / `AFP_HARD`)
  - weekly: `QG_WEEKLY_SOFT` / `QG_WEEKLY_HARD` (legacy `AFP_WEEKLY_SOFT` / `AFP_WEEKLY_HARD`)
  - monthly: `QG_MONTHLY_SOFT` / `QG_MONTHLY_HARD` (aliases `QG_MONTH_SOFT` / `QG_MONTH_HARD`; legacy `AFP_*` compatible; default `98.5/99`)
  - Adaptive guardrail buffer: `QG_BUFFER` (default `8`; legacy `AFP_BUFFER`)
- Adaptive guardrail: only when current level is `ok` and there is a 5h window with 5h hard > 0 and buffer > 0, if `5h percent + buffer >= 5h hard` → level becomes soft with reason `5h+buffer>=hard`
- Evaluation order: any enabled window reaching hard → `hard`; else any reaching soft or guardrail triggered → `soft`; else `ok`
- **Display only limited windows**: only windows that exist in the snapshot and have `soft > 0 || hard > 0` participate in evaluation and display (order 5h / wk / mo). If all windows are unlimited, or the account has no quota limits (normal API / no-quota subscription, empty snapshot) → nothing is displayed and `qg check` exits 0
- Exit codes: `0 = ok`, `2 = soft`, `3 = hard`, `1 = error` (`qg status` always returns 0; `qg check` returns 1 on query/parse error)
- Query failure: `qg status` prints `QG ?` and exits 0; `qg check` prints the error to stderr and exits 1
- Cache: upstream query results are cached for 30s by default at `$QG_CACHE_DIR` or `${XDG_CACHE_HOME:-~/.cache}/quotaguard/<provider>[:profile].json`; adjustable via `cacheTtlSeconds` (config) / `QG_CACHE_TTL` (seconds, env wins); `0` disables caching

## Configuration

Config file: `$QG_CONFIG` or `${XDG_CONFIG_HOME:-~/.config}/quotaguard/config.json` (defaults + env when absent):

```json
{
  "provider": "volcengine",
  "cacheTtlSeconds": 30,
  "thresholds": {
    "fiveHour": { "soft": 75, "hard": 85 },
    "weekly": { "soft": 88, "hard": 95 },
    "monthly": { "soft": 98.5, "hard": 99 }
  },
  "limits": { "fiveHour": { "total": 10000 } },
  "models": {
    "agent-plan-mid": { "profile": "agent-plan-medium", "limits": { "fiveHour": { "total": 10000 } } },
    "my-provider": { "profile": "my-profile" }
  }
}
```

- `provider`: provider name (registered name `volcengine-agent-plan`, alias `volcengine`); precedence env `QG_PROVIDER` / `AFP_PROVIDER` > config `provider` > default `volcengine-agent-plan`
- `cacheTtlSeconds`: number `>= 0`; otherwise falls back to default 30. Env `QG_CACHE_TTL` (seconds) takes precedence
- `thresholds`: per window `fiveHour` / `weekly` / `monthly` (`month` also accepted for monthly) as `{soft, hard}`; `0` behavior as above; `qg thresholds set` preserves other config fields
- `limits`: overrides the window `total` returned by the provider and recomputes percent from `used / total` (when `used` is absent, derives it from old percent × old total); window keys accept `fiveHour`/`5h`/`five_hour`, `weekly`/`week`, `monthly`/`month`; values may be a number or `{ "total": n }` (`limit`/`value` also accepted). Env equivalents:
  - 5h: `QG_5H_TOTAL` (aliases `QG_5H_LIMIT`, `QG_FIVE_HOUR_TOTAL`, `AFP_5H_TOTAL`)
  - weekly: `QG_WEEKLY_TOTAL` (aliases `QG_WEEKLY_LIMIT`, `AFP_WEEKLY_TOTAL`)
  - monthly: `QG_MONTHLY_TOTAL` (aliases `QG_MONTHLY_LIMIT`, `QG_MONTH_TOTAL`, `AFP_MONTHLY_TOTAL`)
  - Precedence: env > model mapping `models.*.limits` > config `limits` > provider value
- `models`: resolve quota profile and limits for the active model/provider. Lookup key order: `provider/model` → `provider` → `model`; values may include `profile`, `limits`, `allowDefault`
- **Model context resolution** (avoid showing quota from the wrong subscription):
  1. Model provider / model ID source: CLI `--model-provider` / `--model` > env `QG_MODEL_PROVIDER` / `QG_MODEL` > env `PI_PROVIDER` / `PI_MODEL`
  2. API key source: env `QG_MODEL_API_KEY` > Pi config (`$QG_PI_MODELS` or `providers[provider].apiKey` in `${PI_AGENT_DIR:-~/.pi/agent}/models.json`); baseUrl similarly from `QG_MODEL_BASE_URL` > Pi config. Pi models.json `$NAME` / `${NAME}` / `$!` / `$$` interpolation and `!command` are supported (5s timeout)
  3. Match the API key against `api_key` / `available_api_keys` of profiles in arkcli config (`$QG_ARKCLI_CONFIG` or `~/.arkcli/config.yaml`); on match, query with `--profile <name>`
  4. If the API key matches no profile, use the `profile` configured in the `models` mapping if present
  5. For `volcengine-agent-plan`: if providerName exists but the API key cannot be resolved (`missingApiKey`) or matches no profile, and the mapping has neither `profile` nor `allowDefault: true`, the CLI errors and hides the status bar (it never falls back to the default profile and shows another subscription's quota); set `allowDefault: true` to use the default profile
  6. Without providerName (active model unknown), the arkcli default profile is used
- Other env: `QG_PROVIDER`, `QG_ARKCLI_BIN` / `ARKCLI_BIN`, `QG_CALLER_NAME` (default `quotaguard`, legacy `AFP_CALLER_NAME`), `QG_CACHE_DIR`, `QG_CACHE_TTL`, `QG_CONFIG`, `QG_PI_MODELS`, `QG_ARKCLI_CONFIG`
- `qg config` shows: config path, effective provider, cacheTtlSeconds, thresholds (with buffer), limits, model context (provider/model/profile/tier/unmatched/last 4 chars of API key and unmatched reason) and `detectedProvider` (provider/family/subscription/confidence/auth source from local credential stores; see `docs/PROVIDERS.md`); outside Pi without `PI_PROVIDER`/`QG_MODEL_PROVIDER` it still prints a hint line (uses the arkcli default profile); `--format json` outputs structured data (including `missingApiKey`/`unmatchedReason` and `detectedProvider`)

### Volcengine provider query command

`qg` internally runs the equivalent of (read-only, consumes no model quota):

```bash
ARKCLI_NO_UPDATE_NOTIFIER=1 ARKCLI_CALLER_TYPE=ai_agent ARKCLI_CALLER_NAME=quotaguard \
  ARKCLI_SKILL_NAME=arkcli-usage \
  arkcli usage plan --product agent-plan --format json [--profile <name>]
```

- Parses `periods` of the item in `items[]` with `product=="agent-plan" && edition=="personal"` (labels `5h` / `weekly` / `monthly`)
- Valid JSON without that item (normal API / no-quota subscription) returns an empty snapshot, treated as "unlimited / hidden"
- Valid JSON missing 5h is not an error; that window is null; invalid JSON / non-items structure / non-zero arkcli exit → query failed
- `arkcli` lookup order: `QG_ARKCLI_BIN` > `ARKCLI_BIN` > `~/.nvm/versions/node/<node-version>/bin/arkcli` > `/usr/local/bin/arkcli` > `/opt/homebrew/bin/arkcli` > `arkcli` on `PATH`
- Timeout 15s

### Threshold commands

```bash
qg thresholds                                  # show effective thresholds (env overrides config)
qg thresholds show
qg thresholds --format json                    # machine-readable output (thresholds + raw config)

# Set soft / hard (window aliases: 5h|fivehour|five_hour; weekly|wk|week; monthly|mo|month)
qg thresholds set 5h 70 80                     # 5h soft=70% hard=80%
qg thresholds set wk 85 92 mo 98.5 99          # multiple windows at once
qg thresholds set mo 0 0                       # 0/0 means unlimited / disable the window
qg thresholds set 5h 65 75                     # 0 for one level disables that level

qg thresholds reset                            # remove all thresholds config, restore defaults
qg thresholds reset mo                         # remove thresholds config for one window only
```

- Writes `thresholds` in `~/.config/quotaguard/config.json` (losslessly preserves provider/cacheTtlSeconds/limits/models and other fields)
- If `QG_*` / `AFP_*` env vars override the window during `set`, a WARN is printed to stderr; `show` lists the env vars currently in effect

## Agent adapters

Behavior in each agent after installation:

- **Pi**: `~/.pi/agent/extensions/quotaguard.ts` (global) or project `.pi/extensions/quotaguard.ts`
  - Extension command `/qg`: force refresh and show quota details
  - Extension command `/qg-sso`: restart the Volcengine SSO login for the active provider (use after a wrong/expired authorization code); a failed or abandoned SSO also allows the automatic prompt to trigger again on the next refresh
  - Footer status key `qg`: `QG 5h X% (used/total) · wk Y% [soft|hard]`, only limited windows; cleared when there are no quota limits
  - Refresh triggers: `session_start`, `turn_end`, `agent_settled`, `tool_execution_end` (8s throttle), every 60s, and `model_select` (clears old display, then refreshes for the new model)
  - Queries via `qg check --format json` and passes the current `ctx.model.provider/id` and the `auth.apiKey`/`auth.baseUrl` resolved by `modelRegistry.getProviderAuth()` to qg via `QG_MODEL_*`; if a query is in flight during a model/provider switch, the refresh is queued and re-run with the new model (stale results discarded)
  - **Note**: Pi's `pi.exec` does not support an `env` option (the child process only inherits the host `process.env`); the adapter wraps the command with `env KEY=VALUE ... <cmd>` to inject `QG_MODEL_*` / `QG_CALLER_NAME` / `ARKCLI_NO_UPDATE_NOTIFIER`; setting `options.env` on `pi.exec` has no effect
  - On model/provider switch the adapter proactively checks whether the provider resolves an API key; when unauthenticated or qg reports "does not match any arkcli profile" / "cannot resolve API key for active model provider" / arkcli not logged in (`NotLogin` / `arkcli auth login` / `not logged in`), it starts the Volcengine two-step SSO login automatically by default: `arkcli auth login volc-sso --no-browser` yields a URL, shown directly via widget + notify (status bar shows `QG requires SSO: <provider> (see link)`), then paste the base64 authorization code into the pi TUI input prompt, which runs `arkcli auth login --no-browser --code <code>`; SSO prompts include the active provider/model; `QG_AUTO_SSO` controls how the link opens: `0` = manual copy only (show the link), `1` = open the SSO URL in the system browser automatically (`open` / `xdg-open` / `gio open` / `wslview` / `cmd start`) and fall back to manual copy if opening fails, `auto` (default/unset) = ask at auth time with two options (**1.** auto-open browser, falling back to manual copy on failure; **2.** manual copy/show link); if the selector is unavailable or cancelled, a typed prompt asks for `1` or `2` (default `2`); a failed/abandoned SSO re-arms the automatic prompt on the next refresh, and `/qg-sso` restarts login on demand; attempts are reset and re-triggered on model/provider switch (switching while SSO is in flight queues and re-triggers for the latest provider)
  - Query failure shows `QG ? (query failed)`; after installation run `/reload` in pi
- **Claude Code**: `~/.claude/statusline.sh` + `~/.claude/hooks/qg-gate.cjs` (project: `$PWD/.claude/...`)
  - Without `--merge-settings`, install.sh only prints the `settings.json` snippet for manual pasting; with it, it merges automatically and backs up `settings.json.bak`
  - `statusline.sh` runs `qg check --format line`: prints `QG ?` on query failure and nothing when there are no quota limits
  - `qg-gate.cjs` as a `UserPromptSubmit` hook: reads the stdin event, runs `qg check --format json`, and for soft/hard injects stop constraints via `hookSpecificOutput.additionalContext` (or `systemMessage`); silently exits 0 on query failure; with `QG_HOOK_BLOCK=1` and hard it exits 2 to block
  - If a `statusLine` already exists: `--merge-settings` saves the original command to `quotaguard-statusline.orig` and generates the `quotaguard-statusline.sh` wrapper (prints original output first, then appends QG status on a new line); reinstalls only update the wrapper and never duplicate lines; uninstall restores the original `statusLine`
- **omp (Oh My Pi)**: `~/.omp/agent/extensions/quotaguard.ts` (project: `$PWD/.omp/extensions/quotaguard.ts`; respects `PI_CONFIG_DIR`, `OMP_PROFILE`/`PI_PROFILE` named profiles and `PI_CODING_AGENT_DIR`)
  - Extension command `/qg` and footer status key `qg`, same display rules as Pi
  - Refresh triggers: `session_start`, `session_switch`, `turn_end`, `tool_execution_end`, `agent_end`, every 60s; omp has no `model_select` event, so the adapter detects model/provider changes on refresh triggers and requeries immediately
  - Resolves provider auth through omp's model registry (`getProviderAuth` when present, otherwise `getApiKeyForProvider` / `getApiKeyWithCredentialForProvider`, plus `getProviderBaseUrl`) and falls back to omp `models.yml` (`providers.<id>.apiKey` env-var references, `baseUrl`) for model context
  - Extension command `/qg-sso`: restart the Volcengine SSO login for the active provider
  - Same automatic Volcengine SSO link flow when unauthenticated (includes provider/model; `QG_AUTO_SSO=0` manual copy, `1` auto-open with manual fallback, `auto` (default) ask 1 auto / 2 manual, with typed `1`/`2` fallback when no selector; failed/abandoned SSO retries on next refresh); run `/reload` in omp after installation
- **Codex**: `~/.codex/qg-check.sh` (project: `$PWD/.codex/qg-check.sh`)
  - Usage `./.codex/qg-check.sh [--quiet]`: runs `qg check --format line`, exit code same as `qg check` (0/2/3/1)
  - Normal output is one line `QG ... (level=...)`; soft/hard append an ACTION line; query failure prints `QG ? (query failed)` and exits 1 (`--quiet` silences it); no quota limits exits 0 silently
  - Rule snippets are appended by `--with-rules` when `AGENTS.md` exists (marker `<!-- quotaguard-rules -->`)
- **Rule templates**: `qg init-rules [--dir <dir>] [--force]` writes `docs/AGENT_RULES.md` and `docs/HANDOVER.md` in the target directory; existing files are skipped unless `--force`

## Other CLI commands

```bash
qg providers [--format line|json]             # list registered providers (deduped, id + label)
qg config [--format line|json]                # show effective config and model context

qg handover [options]                         # create/refresh the HANDOVER.md skeleton
  --path <file>                               # target file (default <cwd>/docs/HANDOVER.md)
  --stdout                                    # print the new record only, do not write
  --done <text> --next <text> --in-progress <text> --notes <text>
  # with an existing file the new record is inserted at the top (latest 3 kept); on query failure a level=unknown record is still written

qg init-rules [--dir <dir>] [--force]         # write docs/AGENT_RULES.md and docs/HANDOVER.md
qg --version | -v
qg --help | -h
```

`qg status` / `qg check` output formats:

- `line`: `QG 5h 24% (494/2000) · wk 91% [soft]` (only active windows; empty when unlimited)
- `details` (default for `status`): provider/tier/level/reasons, per-window percent and used/total/reset, thresholds, guardrail line
- `json`: full `{ snapshot, policy }` JSON.

## Update

```bash
qg update              # update code + reinstall adapters from the last install record
qg update --check      # git install: fetch and show how many commits behind; npm install: only shows the npm install -g command

# Or re-run the GitHub install command (bootstrap pulls/refreshes the repo and reinstalls)
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash

# Local git clone install:
cd quotaguard && ./scripts/install.sh --update     # git pull --ff-only then reinstall with these args
# or git pull && ./scripts/install.sh

# npm global install:
npm install -g github:vince6799/quotaguard
# or faster (tarball):
npm install -g https://github.com/vince6799/quotaguard/archive/refs/heads/main.tar.gz
```

`qg update` actual logic (`src/core/update.js`):

- **git repo install** (bootstrap into `~/.local/share/quotaguard` or `git clone`): runs `git pull --ff-only` (set `QG_UPDATE_NO_PULL=1` to skip pulling and only reinstall adapters); pull failure (local changes/diverged) exits 1
- **npm global install** (package directory detected as an npm global package): runs `npm install -g --no-audit --no-fund https://github.com/vince6799/quotaguard/archive/refs/heads/main.tar.gz`, exiting with the npm exit code on failure; `--check` performs no real check and only prints a hint
  - Slow updates come mainly from npm's `github:` shorthand doing git ls-remote/clone (often 20s+); using the main tarball URL measures about 7s, and `install.sh` adapter reinstall itself is < 1s. If still slow it is GitHub network time, unrelated to qg logic
- Other install types: errors and exits 1, printing git/npm install commands
- After updating code it reads `~/.config/quotaguard/install.json`: if present with `targets`, re-runs the current package's `scripts/install.sh` with the saved `targets/mode/scope/projectDir/binDir/withRules/mergeSettings` (project scope runs in `projectDir`); prints "Update complete" on success
- When no install record is found: only updates code and prints "Re-run the install command to update adapters", exiting 0
- `install.sh --update` differs from `qg update`: it does not read `install.json` and reinstalls with the args passed on this command line (minus `--update`); non-git repos (e.g. tarball bootstrap) skip pulling

## Uninstall and complete removal

### Step 1: uninstall adapters and install record

`install.sh --uninstall` removes adapter files, restores Claude settings, and cleans the state file and managed CLI symlink. **Note: `--uninstall` does not read `install.json`**, so scope/targets/CLI dir must match the install (targets are auto-detected by default).

```bash
# Local clone / current repo
cd <quotaguard repo dir>
./scripts/install.sh --uninstall

# curl bootstrap install (default dir; substitute if QG_HOME differs)
bash "${QG_HOME:-$HOME/.local/share/quotaguard}/scripts/install.sh" --uninstall

# npm global install: must run before npm uninstall; locate via npm root -g
bash "$(npm root -g)/quotaguard/scripts/install.sh" --uninstall

# Explicit targets / custom bin dir:
./scripts/install.sh --uninstall --target pi,claude,codex --bin-dir ~/.local/bin

# Project-level install: run in the project directory with --project
cd <project dir>
./scripts/install.sh --uninstall --project --target pi,claude,codex
```

What `--uninstall` actually removes:

- Pi: deletes `quotaguard.ts` (global `~/.pi/agent/extensions/` or project `.pi/extensions/`) → run `/reload` in Pi
- omp: deletes `quotaguard.ts` (global active omp agent dir `extensions/`, default `~/.omp/agent/extensions/`, or project `.omp/extensions/`) → run `/reload` in omp
- Claude:
  - Deletes `statusline.sh`, `quotaguard-statusline.sh`, `quotaguard-statusline.orig`, `hooks/qg-gate.cjs`
  - If `settings.json` `statusLine.command` points to `quotaguard-statusline.sh`: restores the original command from `quotaguard-statusline.orig`; if it points to `statusline.sh`: deletes the `statusLine` field
  - Removes the entry whose command is this hook from `hooks.UserPromptSubmit` (other hooks kept; empty UserPromptSubmit/hooks fields removed)
  - Writes `settings.json.bak` when settings are modified
- Codex: deletes `qg-check.sh`
- omp: adapter file removed with the omp target (see above)
- Deletes `~/.config/quotaguard/install.json` (respects `XDG_CONFIG_HOME`)
- If `$BIN_DIR/qg` is a symlink pointing to this repo's `bin/qg.js` (or `bin/qg`), deletes it; otherwise keeps it and prints `kept ... (not managed by this repo)` (e.g. custom `--bin-dir` or repo moved)

**Not** removed by `--uninstall` (remove manually in the next steps): `config.json`, cache directory, project `docs/AGENT_RULES.md` / `docs/HANDOVER.md`, rule snippets appended to `CLAUDE.md` / `AGENTS.md`, `settings.json.bak`, the source repo itself, the npm global package.

### Step 2: remove the source repo / CLI package

```bash
# npm global install (removes the npm package and global bin/qg)
npm uninstall -g quotaguard

# curl bootstrap install (default ~/.local/share/quotaguard; match QG_HOME)
rm -rf "${QG_HOME:-$HOME/.local/share/quotaguard}"

# git clone local dir
rm -rf <quotaguard repo dir>
```

### Step 3: manually clean leftovers (complete removal)

```bash
# Config, thresholds, any remaining install record dir (install.json already removed, config.json etc. remain)
rm -rf ~/.config/quotaguard
# If custom XDG_CONFIG_HOME / QG_CONFIG paths were used, clean those files

# Upstream query cache
rm -rf ~/.cache/quotaguard
# or $XDG_CACHE_HOME/quotaguard, $QG_CACHE_DIR

# CLI symlink (if step 1 printed kept or did not remove it)
rm -f ~/.local/bin/qg
# or qg under your --bin-dir (check with readlink first)

# Claude settings backup (delete after confirming settings.json is restored)
rm -f ~/.claude/settings.json.bak        # project scope: <project>/.claude/settings.json.bak

# Content generated/appended by qg init-rules / --with-rules in projects (manual, as needed):
#   <project>/docs/AGENT_RULES.md
#   <project>/docs/HANDOVER.md
#   the <!-- quotaguard-rules --> snippet in <project>/CLAUDE.md and <project>/AGENTS.md
# Edit/delete manually; HANDOVER.md may contain your own handover content, verify before deleting.
```

Other optional cleanup:

- Environment variables: if you set `QG_*` / `AFP_*` (`QG_BIN`, `QG_CONFIG`, `QG_CACHE_DIR`, threshold vars, etc.) in shell profiles, remove them from `~/.zshrc` / `~/.bashrc`
- `npx` temp cache: `~/.npm/_npx`, `npm cache clean --force` (clears the whole npm cache, optional)
- `arkcli` itself and its config (`~/.arkcli/`), Pi `models.json` are not managed by quotaguard; handle as needed; uninstalling never logs out arkcli or modifies model configs
- npm temp dirs for `qg update` live under `~/.npm/_cacache/tmp/git-clone*` and are usually cleaned by npm automatically

### Post-uninstall verification

```bash
command -v qg || true
npm ls -g --depth=0 2>/dev/null | grep -i quotaguard || true
ls -la ~/.local/bin/qg \
  ~/.config/quotaguard ~/.cache/quotaguard \
  ~/.pi/agent/extensions/quotaguard.ts \
  ~/.claude/statusline.sh ~/.claude/hooks/qg-gate.cjs \
  ~/.claude/quotaguard-statusline.sh ~/.claude/quotaguard-statusline.orig \
  ~/.codex/qg-check.sh 2>/dev/null
```

If none of these exist, cleanup is complete; run `/reload` in Pi and omp, and restart Claude Code / Codex sessions to apply settings changes.

## Status bar coexistence

- **Claude Code**: `--merge-settings` never overwrites an existing `statusLine`: it saves the original command to `quotaguard-statusline.orig` and generates the `quotaguard-statusline.sh` wrapper that prints the original statusline and appends QG status on a new line (omitted when there are no quota limits). Reinstalls only update the wrapper and never append duplicate QG lines; uninstall restores the original command and cleans the wrapper/orig and QG hook (other hooks kept).
- **Pi**: the extension uses its own status key `qg` (`ctx.ui.setStatus("qg", ...)`) and never touches other extensions' status items; it clears its own item when there are no quota limits or before data is available.
- **Codex**: `qg-check.sh` wrapper and rule snippet are independent; `--with-rules` only appends the `<!-- quotaguard-rules -->` snippet when `AGENTS.md` exists, leaving existing rules untouched.

## Repository layout

```text
bin/qg.js                    # qg CLI entry
src/cli.js                   # CLI commands: status | check | thresholds | handover | providers | config | init-rules | update
src/core/schema.js           # data structures, exit code constants, periods parsing
src/core/policy.js           # threshold resolution/evaluation, adaptive guardrail, line/details formatting
src/core/config.js           # config read/lossless write, provider/cache config resolution
src/core/limits.js           # limits env/config overrides and percent recomputation
src/core/model-context.js    # Pi/omp model config (models.json / models.yml), arkcli profile and models mapping resolution
src/core/credential-detect.js# local credential-store detection (Claude/Codex/Gemini/arkcli) + baseUrl classification
src/core/cache.js            # short-lived upstream query cache
src/core/handover.js         # HANDOVER.md template merge and git summary
src/core/update.js           # qg update: git pull / npm reinstall + adapter reinstall from install.json
src/providers/interface.js   # provider registry (volcengine-agent-plan + alias volcengine)
src/providers/volcengine.js  # arkcli usage plan query and parsing
adapters/pi/quotaguard.ts    # Pi footer extension (/qg, auto SSO)
adapters/claude/             # statusline.sh + hooks/qg-gate.cjs + rules-snippet.md
adapters/codex/              # agents-snippet.md + qg-check.sh
adapters/omp/quotaguard.ts   # omp (Oh My Pi) footer extension (/qg, /qg-sso, auto SSO)
templates/                   # AGENT_RULES.md / HANDOVER.md templates
scripts/install.sh           # cross-agent install/update/uninstall, bootstrap
test/                        # unit tests and mock data
docs/PLAN.md                 # design and phased plan
docs/index.html              # GitHub Pages (English)
docs/zh-CN/index.html        # GitHub Pages (Simplified Chinese)
```

## Development rules

See `templates/AGENT_RULES.md` (`qg init-rules` injects it into the current repo as `docs/AGENT_RULES.md` / `docs/HANDOVER.md`).

## License

MIT



## Claude Code 配置与指定配置文件位置

### 配置文件位置（手动指定）

- **Claude Code 自身 settings**：
  - 全局：`${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json`（可用 `CLAUDE_CONFIG_DIR` 改变整个配置目录）
  - 项目：`.claude/settings.json`、`.claude/settings.local.json`
  - **临时/手动指定额外配置文件**：`claude --settings /path/to/ark-settings.json`（`--settings` 支持文件路径或 JSON 字符串，会与默认 settings 合并；适合同一套机器在 Trend Micro 网关与 Ark 之间切换）
  - 企业管理配置：`/Library/Application Support/ClaudeCode/managed-settings.json`（macOS）
- **qg 自身配置**：默认 `~/.config/quotaguard/config.json`；用 env `QG_CONFIG=/path/to/config.json` 指定任意路径（可在 Claude Code settings 的 `env` 中设置，statusline/hook 会继承）
- **自定义 qg 二进制**：env `QG_BIN=/path/to/qg`
- **statusLine 路径**：`settings.json` 中 `statusLine.command` 指向 `~/.claude/statusline.sh`（或 `quotaguard-statusline.sh` 包装脚本）
- **安装时指定/修改 Claude 目录**：`./scripts/install.sh --target claude --claude-dir /path/to/.claude`（或 env `QG_CLAUDE_DIR=/path`；优先级 `--claude-dir` > `QG_CLAUDE_DIR` > `CLAUDE_CONFIG_DIR` > `~/.claude`，project 模式默认当前仓库 `.claude`）。安装会记录 `claudeDir` 到 `install.json`，`qg update` 自动复用；也可用 `qg update --claude-dir /new/dir` 修改目录并重新安装。

### Claude Code 使用 Ark（Agent Plan）示例

新建独立文件 `~/.claude/ark-settings.json`，启动时用 `claude --settings ~/.claude/ark-settings.json`：

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://ark.cn-beijing.volces.com/api/plan",
    "ANTHROPIC_AUTH_TOKEN": "ark-你的AgentPlan专属Key",
    "ANTHROPIC_MODEL": "deepseek-v4.1-flash-economy",
    "ANTHROPIC_SMALL_FAST_MODEL": "deepseek-v4.1-flash-economy"
  },
  "statusLine": {
    "type": "command",
    "command": "'"$HOME"'/.claude/statusline.sh"
  }
}
```

- 更简单：在现有 `~/.claude/settings.json` 里加 qg 状态栏（或运行 `./scripts/install.sh --target claude --merge-settings`，会保留原有 statusLine/claude-hud 输出并以新行追加 QG）。示例中若已有 `statusLine`，建议用 `--merge-settings` 自动生成 `~/.claude/quotaguard-statusline.sh` 包装脚本，避免覆盖 claude-hud。
- **Claude Code 使用 Ark 时状态识别**：statusline/hook 继承 `settings.json` 的 `env`（`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL`），qg 会自动按 `ANTHROPIC_AUTH_TOKEN` 匹配 `~/.arkcli/config.yaml` 里的 profile 并查询对应订阅；非 Ark 网关（如公司代理 JWT 或普通 API）返回空快照 → 不显示状态（`qg check` exit 0、无输出），不会误报或触发 SSO。
- 若 Ark Key 未匹配到任何 arkcli profile：`qg check` exit 1、状态栏显示 `QG ?`；在 Pi 中会自动启动 SSO，Claude Code 可在终端执行 `qg` 对应的 SSO 流程（`arkcli auth login volc-sso --no-browser` → 授权 URL → `arkcli auth login --no-browser --code <授权码>`），或用 `QG_CONFIG` 的 `models` 映射指定 profile。


### Claude Code 状态加载排查（QG ? / 未识别 Ark）

- **`QG ?` 常见原因**：Claude Code 启动的 statusline/hook 子进程可能拿不到 `~/.local/bin` 的 PATH 或 node；新版 `statusline.sh` / `qg-gate.cjs` 已内置兜底查找 `QG_BIN`、`qg` on PATH、`~/.local/bin/qg`、`/usr/local/bin/qg`、`/opt/homebrew/bin/qg` 以及 `~/.nvm/versions/node/*/bin/node`，并把 stdin JSON 中的 `model.id` 传给 qg。
- **Ark 识别**：qg 优先读进程 env 的 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL`；若 statusline 子进程未继承 settings env，则自动回退读取 `${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json`（以及项目 `.claude/settings.json` / `.claude/settings.local.json`）的 `env`，并按 API Key 匹配 arkcli profile。非 Ark 网关（公司代理 JWT / 普通 API）隐藏状态（无输出，不报错）。
- **未认证自动走 SSO**：Claude Code 的 `UserPromptSubmit` hook 检测到 `does not match any arkcli profile` 时，会自动执行 `qg sso` 生成授权 URL 并注入会话提示（同一 URL 8 分钟内不重复提示）；完成认证：
  ```bash
  qg sso                           # 生成授权 URL（Phase 1）
  qg sso --code <base64授权码>     # 提交授权码完成登录（Phase 2）
  ```
  （`qg sso --format json` 可脚本化；等价于 `arkcli auth login --no-browser --code <code>`）
- **`QG_CONFIG` 也可写在 Claude settings.json 的 `env` 里**，statusline/hook 子进程未继承 env 时 qg 会从 settings.json 读取回退。


## Codex 状态栏（MCP statusline provider）

Codex 0.180+ 支持自定义 MCP statusline provider。quotaguard 会安装并在 `configure` 时自动注册：

- 文件：`~/.codex/qg-statusline.py`（`adapters/codex/qg-statusline.py`，stdio newline-delimited MCP）
- 注册（install.sh 自动执行）：`codex mcp add qg-statusline -- python3 -u ~/.codex/qg-statusline.py`
- 启用：重启 Codex → 打开 `/statusline` → **Choose a status line provider** → 选择 **quotaguard quota**（一次选择后 Codex 会记住）
- 也可写入配置（如 Codex 版本支持）：
  ```toml
  [tui]
  status_line_provider = { server = "qg-statusline", tool = "statusline" }
  ```
- 显示逻辑：按当前 thread 的实际 `model.provider` / `model.id` 读取 `~/.codex/config.toml` 中 `[model_providers.<name>]` 的 `base_url` / `experimental_bearer_token`，调用 `qg check --format json`，footer 显示 `QG 5h X% (used/total) · wk Y% · mo Z%`（soft 黄 / hard 红 / 无限制或非 Ark 网关清空不显示 / 未认证显示 `QG ?`）。
- 如果 `contract` 配置使用非 Ark `model_provider`（如公司代理 `rdsec`），footer 不显示 QG（不误报）。

## 阈值配置命令

```bash
qg thresholds                                  # 查看当前生效阈值（env 优先于配置文件）
qg thresholds --format json                    # 机器可读输出

# 设置 soft / hard（窗口别名：5h | weekly/wk | monthly/mo）
qg thresholds set 5h 70 80                     # 5h soft=70% hard=80%
qg thresholds set wk 85 92 mo 98.5 99          # 可一次设置多个窗口
qg thresholds set mo 0 0                       # 0/0 表示不限制/关闭该窗口展示
qg thresholds set 5h 65 75                     # 0 表示某一级别不限制 (如 soft 0 hard 80)

qg thresholds reset                            # 恢复全部默认（5h 75/85、weekly 88/95、monthly 98.5/99）
qg thresholds reset mo                         # 仅重置某个窗口为默认
```

- 写入 `~/.config/quotaguard/config.json` 的 `thresholds`（保留 provider/cacheTtlSeconds/limits/models 等其他字段）
- 写入时会提示当前覆盖该窗口的 `QG_*` / `AFP_*` env 变量（env 优先于配置文件）
- `qg config` 也会展示当前生效阈值与 `limits`/模型上下文

## 更新

安装过 quotaguard 后，可通过以下方式更新（更新代码 + 重新安装适配器）：

```bash
# 推荐：适用于通过 GitHub 安装（curl bootstrap / git clone 到 ~/.local/share/quotaguard）
qg update              # git pull 最新 main，并按上次安装记录重新安装适配器
qg update --check      # 只检查有多少个新 commit

# 或者直接重跑 GitHub 安装命令（会拉取最新 main 并重新安装/更新文件）
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash

# 本地 git clone 安装：
cd quotaguard && ./scripts/install.sh --update     # 拉取最新并沿用本次参数重装
# 或 git pull && ./scripts/install.sh

# npm 全局安装：
npm install -g github:vince6799/quotaguard
```

- 安装时会把参数记录到 `~/.config/quotaguard/install.json`（targets/mode/scope/projectDir/binDir/withRules/mergeSettings），`qg update` 据此自动重新安装。
- 适配器按 `--symlink` 安装时随仓库更新自动生效；`--copy` 模式由 `qg update`/重跑安装命令重新复制。
- 状态栏包装脚本重复安装只更新，不会重复追加 QG 行；卸载 `./scripts/install.sh --uninstall` 会清理安装记录。

## 状态栏共存说明

- **Claude Code**：安装（`--merge-settings`）不会覆盖你已有的 `statusLine`。
  若检测到已有 statusLine，会把它保存到 `quotaguard-statusline.orig` 并生成 `quotaguard-statusline.sh` 包装脚本：
  每次显示时先输出原有状态栏内容，再把 `QG ...` 作为**新的一行追加**（无配额限制时不追加）。
  **重复安装只是更新 wrapper，不会重复追加 QG 行**；卸载时自动恢复原有 `statusLine` 命令并清理 wrapper/orig 与 QG hook（保留其他 hook）。同时写入 `settings.json.bak`。
- **Pi**：扩展使用独立的 `qg` 状态键（`ctx.ui.setStatus("qg", ...)`），不会改动其他扩展的状态栏项；
  无配额限制时清除自己的状态项。
- **Codex**：包装脚本/规则片段独立，不修改 AGENTS.md 里已有规则（`--with-rules` 仅追加带标记的片段）。
