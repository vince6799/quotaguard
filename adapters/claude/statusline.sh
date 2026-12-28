#!/usr/bin/env bash
# Claude Code statusline script for quotaguard.
# Prints a single line: `QG 5h 24% (494/2000) · wk 91% [soft]`
# Degrades to `QG ?` when the quota query fails (never breaks the status bar).
#
# Usage in ~/.claude/settings.json (or .claude/settings.json):
#   "statusLine": { "type": "command", "command": "<path>/statusline.sh" }
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

run_qg() {
    if [ -n "${QG_BIN:-}" ] && [ -x "${QG_BIN}" ]; then
        "${QG_BIN}" "$@"
        return
    fi
    if command -v qg >/dev/null 2>&1; then
        qg "$@"
        return
    fi
    if [ -f "$SCRIPT_DIR/../../bin/qg.js" ]; then
        node "$SCRIPT_DIR/../../bin/qg.js" "$@"
        return
    fi
    return 1
}

line="$(run_qg check --format line 2>/dev/null || true)"
line="$(printf '%s' "$line" | head -n 1)"
if [ -z "$line" ]; then
    line="QG ?"
fi
printf '%s' "$line"
exit 0
