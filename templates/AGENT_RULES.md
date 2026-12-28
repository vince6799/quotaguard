# Development collaboration rules (AGENT_RULES.md)

> **Every session (including after a user restart) must follow this document.** File changes must be committed to the current repository.
> These rules take precedence over general habits; when they conflict with an explicit user instruction for the current turn, follow the user.
> Provided by quotaguard: `qg init-rules` injects it, or copy this file manually to `docs/AGENT_RULES.md`.

## 0. Session startup flow (hard rules, in order)

1. Read `docs/AGENT_RULES.md` (this file).
2. Read `docs/HANDOVER.md` (previous handover: progress / next micro-task / open questions).
3. Read `docs/TASKS.md` and find the **first unchecked (⬜) micro-task** (Epic → numeric order).
4. Check the workspace: `git status --short`, `git log --oneline -3`, `git fetch origin && git status -sb`. If there are uncommitted changes or you are behind/ahead, recover according to HANDOVER first (see §4).
5. Run `qg check` for the quota baseline. If soft (default 5h ≥ 75% or weekly ≥ 88%) or hard (default 5h ≥ 85% or weekly ≥ 95%) is already triggered, go straight to §2, write HANDOVER, and end this round without starting new work.
6. Work through micro-tasks in order; after completing each micro-task, run its acceptance command, then query quota again (§1).

## 1. Quota monitoring rules

- **What is monitored**: AI subscription quota (by default the **5h window** of Volcengine Agent Plan Personal drives task pacing, while the **weekly window** protects the weekly cap: once weekly is exhausted, calls fail even if 5h has headroom).
- **Status bar display**: The Pi adapter renders `QG 5h X% (used/total) · wk Y% [soft|hard]` in the footer (only windows with limits; `mo Z%` is appended when monthly is enabled; nothing is shown when there are no quota limits). It refreshes on session_start/turn_end/agent_settled/tool_execution_end and every 60s (read-only query, consumes no model tokens); `/qg` forces a refresh and shows details. The omp (Oh My Pi) adapter provides the same footer status plus `/qg` / `/qg-sso`; the Claude Code adapter provides a statusline script and hook; the Codex adapter provides an AGENTS.md rule snippet and wrapper script. The status bar is informational only; **the stop decision is based on the `qg check` exit code**.
- **Query command**:
  ```bash
  qg check
  # stdout=one-line summary; exit 0=ok, 2=soft (finish current micro-task, start no new one), 3=hard (write HANDOVER and stop immediately), 1=query failed
  ```
  The Volcengine provider is equivalent to:
  ```bash
  ARKCLI_NO_UPDATE_NOTIFIER=1 ARKCLI_CALLER_TYPE=ai_agent ARKCLI_CALLER_NAME=quotaguard \
    ARKCLI_SKILL_NAME=arkcli-usage arkcli usage plan --product agent-plan --format json \
    | jq '.items[] | select(.product=="agent-plan" and .edition=="personal")'
  ```
  Always include the `arkcli` attribution prefix; the query is read-only and needs no second confirmation.
- **Thresholds (defaults; each window can be configured separately; `0` means unlimited):**
  - 5h: `QG_SOFT/QG_HARD` (default 75/85), weekly: `QG_WEEKLY_SOFT/QG_WEEKLY_HARD` (default 88/95), monthly: `QG_MONTHLY_SOFT/QG_MONTHLY_HARD` (aliases `QG_MONTH_SOFT/QG_MONTH_HARD`; default 98.5/99); legacy `AFP_*` names are supported.
  - Only windows that exist and have a non-zero threshold take part in evaluation and display; if all are 0 or the account has no quota limits, nothing is shown (`qg check` exits 0).
  | Level | 5h window | weekly window | monthly window | Action |
  |---|---|---|---|---|
  | soft | ≥ 75% | ≥ 88% | ≥ 98.5% | Finish the **current** micro-task to a clean committable state (commit+push+check off TASKS); start **no new micro-task**; refresh HANDOVER; end this reply (quasi-stop) |
  | hard | ≥ 85% | ≥ 95% | ≥ 99% | **Stop immediately**: do not start or continue new work; write HANDOVER -> commit+push -> end this reply |
  Note: the 10% gap from 75% to 85% is the wrap-up buffer (writing handover, final verification, and push all consume quota); the same applies to weekly soft/hard thresholds.
- **Adaptive guardrail**: Before starting any micro-task, if `current 5h percent + QG_BUFFER` (default 8) ≥ the hard threshold, treat it as soft: do not start the micro-task; wrap up and write HANDOVER instead. (Rough estimate: one micro-task consumes 5–8 percentage points; record actual consumption per session in HANDOVER.)
- **When to query**:
  - Session start (§0 step 5);
  - **After each completed micro-task, before starting the next**;
  - Mid-way through a micro-task with many tool calls or long duration.
- **Actions on trigger**:
  - On soft/hard, update `docs/HANDOVER.md` per §2, sync `docs/TASKS.md` (mark in-progress as `[~]` with completed/pending steps clearly written), commit + push.
  - If the in-progress micro-task is unfinished and not compilable: revert its uncommitted changes (`git checkout --` or stash with a note) to keep the workspace clean.
  - End this reply, explicitly stating at the end: `Quota <soft|hard> triggered (5h=X%/weekly=Y%), handover written at <time>; 5h reset_at=<reset_at>, weekly reset_at=<weekly_reset_at>. After restart I will continue from T…`
- **Query failure fallback** (arkcli not logged in / timeout / network):
  - Retry once; if it still fails, mark "quota unknown" in this reply, continue the current micro-task, but **do not start a new Epic**.
  - After 2 consecutive query failures: conservatively update HANDOVER and pause after every micro-task until the query environment is restored.
  - Do not modify credentials or log in because of query failures (requires user confirmation).

## 2. Handover document (`docs/HANDOVER.md`)

**Triggers**: quota reaches soft/hard threshold; user requests pause; unfinished work before a round ends; blockers found (missing keys, missing accounts, broken build environment, etc.).

Use `qg handover` to generate a skeleton, then fill in manual details. It must include (≤ 80 lines, newest on top, keep the latest 3 entries):
1. Generation time (Beijing time) and quota snapshot: `5h percent / used / total / reset_at`, plus weekly/monthly percent.
2. Completed this round: micro-task IDs + corresponding short commit hashes (e.g. `T2.1a, T2.1b -> 3f2a1c0`).
3. Current git status: `git log --oneline -1`, whether the workspace is clean, whether pushed (`git status -sb`).
4. **Next micro-task**: ID + title + acceptance command + first file/function to change (so a restart can continue directly without re-thinking).
5. In progress (if any): micro-task ID, completed steps, pending steps, resume notes.
6. Ad-hoc decisions/deviations this round (vs TASKS/PLAN), pitfalls, open questions (needing user answers).
7. Environment notes (provider availability, quota unknown, push status, etc.).

**Resuming (after user restart)**: Read this file -> continue directly with "Next micro-task" -> run its acceptance command to confirm the baseline -> develop and update TASKS checkboxes -> clear the handled "In progress" entries in HANDOVER.

## 3. Micro-task splitting and execution rules

- **Granularity**: each micro-task **≤ 1 hour** (target 20–45 min), a single verification command/assertion, independently compilable, independently committable.
- **Numbering**: `T<epic>.<n><letter>` (e.g. `T2.1a`). If a micro-task would actually exceed 1 hour (or spans multiple verification points), split it into `a/b/c` first and update TASKS.
- **DoD (definition of done)**: code + tests + doc section (if needed) + check off `[x]` in `TASKS.md`.
  Acceptance command (must run after each micro-task; replace per language stack):
  ```bash
  npm test        # or cargo fmt/clippy/test, lint+test for other stacks
  ```
- **Commits**: one commit per micro-task (can combine doc checkbox updates for the same micro-task); message format `T<ID>: <verb phrase>`; then `git push origin main`.
  If push fails due to network: keep the commit locally, record it in HANDOVER, and retry push as the first thing in the next micro-task.
- **Security red lines (never violate)**:
  - Never write plaintext keys, tokens, or passwords into any file, log, or test fixture (tests use fake data only).
  - Do not change default decisions in the project's `docs/TASKS.md` without user confirmation; record deviations under "Open questions" in HANDOVER and pause related micro-tasks.
  - Do not add new dependencies without updating dependency docs.
  - Do not access the real external network in automated tests (use mocks).

## 4. Git handling on session resume

- New commits after `git fetch origin` (from user or other sessions) -> check `git log --oneline`; if it conflicts with local work, report to the user first; never force push.
- Uncommitted changes in the workspace -> compare with HANDOVER: if part of an "In progress" micro-task, continue; otherwise `git stash` and record it in HANDOVER; never discard directly.
- Local ahead of origin -> `git push origin main` first; if rejected (non-fast-forward) -> report; never force push.

## 5. Repository and push

- Add the current project's git remote / branch / local working directory below.
