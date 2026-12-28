# quotaguard rule snippet (Codex · for AGENTS.md)

<!-- quotaguard-rules -->
Run `qg check` (or the project wrapper `./.codex/qg-check.sh`) at session start and after completing each micro-task (exit 0=ok / 2=soft / 3=hard / 1=error):

- Default thresholds: 5h 75%/85%, weekly 88%/95%, monthly 98.5%/99% (configure with `QG_MONTHLY_SOFT/QG_MONTHLY_HARD` or `QG_MONTH_SOFT/QG_MONTH_HARD`, or config `thresholds.monthly`/`month`); `0` means unlimited / disables the window.
- **soft** (5h ≥ 75% or weekly ≥ 88% or monthly ≥ 98.5%, including the adaptive guardrail 5h+8% ≥ hard): finish the **current** micro-task to a clean committable state and start **no new micro-task**; refresh `docs/HANDOVER.md`; end this reply.
- **hard** (5h ≥ 85% or weekly ≥ 95% or monthly ≥ 99%): **stop immediately**; do not start or continue new work; write `docs/HANDOVER.md` -> commit+push -> end this reply.
- **Query failure**: retry once; if it still fails, mark "quota unknown", continue the current micro-task but do not start a new Epic; after 2 consecutive failures, update handover and pause after each micro-task.
- Thresholds are configurable per window (5h/weekly/monthly); `0` means unlimited; only windows with limits are displayed, and nothing is shown when all are unlimited or there is no quota.
- The status line/one-liner uses `qg status --format line` (informational only); **the stop decision is based on the `qg check` exit code**.
- Handover must include: quota snapshot (5h/weekly percent and reset_at), completed this round (micro-task IDs + commits), git status, next micro-task (ID + acceptance command + first file), in progress, open questions, environment notes; newest on top, keep latest 3.
- Full rules: `docs/AGENT_RULES.md`.
