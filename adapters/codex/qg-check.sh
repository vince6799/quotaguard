#!/usr/bin/env bash
# Codex wrapper: run quotaguard check and surface the exit code.
# Usage: ./.codex/qg-check.sh [--quiet]
# Exit: 0=ok, 2=soft, 3=hard, 1=error
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
QUIET=0
[ "${1:-}" = "--quiet" ] && QUIET=1

run_qg() {
    if [ -n "${QG_BIN:-}" ] && [ -x "${QG_BIN}" ]; then
        "${QG_BIN}" "$@"
        return
    fi
    if command -v qg >/dev/null 2>&1; then
        qg "$@"
        return
    fi
    if [ -f "$SCRIPT_DIR/../bin/qg.js" ]; then
        node "$SCRIPT_DIR/../bin/qg.js" "$@"
        return
    fi
    if [ -f "$SCRIPT_DIR/../../bin/qg.js" ]; then
        node "$SCRIPT_DIR/../../bin/qg.js" "$@"
        return
    fi
    return 1
}

line="$(run_qg check --format line 2>/dev/null)"
rc=$?
if [ $rc -eq 1 ]; then
    [ $QUIET -eq 1 ] || echo "QG ? (query failed)"
    exit 1
fi
if [ -z "$line" ]; then
    # 无配额限制（普通 API / 无 quota 订阅）：静默，不显示
    exit 0
fi

case "$rc" in
    0) level=ok ;;
    2) level=soft ;;
    3) level=hard ;;
    *) level=unknown ;;
esac

if [ $QUIET -eq 0 ]; then
    printf '%s (level=%s)\n' "$line" "$level"
    case "$level" in
        soft) echo "ACTION: finish the current micro-task to a clean committable state; do not start a new micro-task; refresh HANDOVER.md" ;;
        hard) echo "ACTION: stop immediately; write HANDOVER.md -> commit+push -> end this reply" ;;
    esac
fi
exit $rc
