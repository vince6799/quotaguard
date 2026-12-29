#!/usr/bin/env bash
# quotaguard-statusline-direct
# Claude Code statusline script for quotaguard.
# Prints a single line: `QG 5h 24% (494/2000) · wk 91% [soft]`
# Degrades to `QG ?` when the quota query fails (never breaks the status bar).
# When the active provider has no quota limits (normal API / non-Ark gateway),
# prints nothing (hidden).
#
# Usage in ~/.claude/settings.json (or .claude/settings.json):
#   "statusLine": { "type": "command", "command": "<path>/statusline.sh" }
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

resolve_node() {
    if [ -n "${QG_NODE:-}" ] && [ -x "${QG_NODE}" ]; then
        printf '%s' "$QG_NODE"
        return 0
    fi
    if command -v node >/dev/null 2>&1; then
        command -v node
        return 0
    fi
    for c in "${NVM_BIN:+$NVM_BIN/node}" \
             "$HOME/.nvm/versions/node"/*/bin/node \
             /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
        [ -n "$c" ] && [ -x "$c" ] && { printf '%s' "$c"; return 0; }
    done
    return 1
}

resolve_qg() {
    if [ -n "${QG_BIN:-}" ] && [ -x "${QG_BIN}" ]; then
        printf '%s' "$QG_BIN"
        return 0
    fi
    if command -v qg >/dev/null 2>&1; then
        command -v qg
        return 0
    fi
    for c in "$HOME/.local/bin/qg" /usr/local/bin/qg /opt/homebrew/bin/qg \
             "$SCRIPT_DIR/../../bin/qg.js" "$SCRIPT_DIR/../bin/qg.js"; do
        [ -n "$c" ] && [ -f "$c" ] && { printf '%s' "$c"; return 0; }
    done
    return 1
}

NODE_BIN="$(resolve_node || true)"

run_qg() {
    local qgb
    qgb="$(resolve_qg || true)"
    [ -n "$qgb" ] || return 127
    if [ -n "$NODE_BIN" ]; then
        local first
        first="$(head -n 1 "$qgb" 2>/dev/null || true)"
        case "$qgb|$first" in
            *.js*|*node*|*nodejs*) "$NODE_BIN" "$qgb" "$@" ; return $? ;;
        esac
    fi
    "$qgb" "$@"
}

# Claude Code 通过 stdin 传入 session JSON（含 model.id 等）；捕获一次并提取 model id
# 作为 QG_MODEL 兜底（provider/baseUrl/token 由 qg 读取 env 或 Claude settings.json）
STDIN_DATA=""
if [ ! -t 0 ]; then
    STDIN_DATA="$(cat 2>/dev/null || true)"
fi
if [ -z "${QG_MODEL:-}" ] && [ -n "${STDIN_DATA:-}" ] && [ -n "$NODE_BIN" ]; then
    MODEL_ID="$(printf '%s' "$STDIN_DATA" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const m=j.model;const id=typeof m==="string"?m:(m&&(m.id||m.model||m.display_name));if(id)process.stdout.write(String(id));}catch{}});' 2>/dev/null || true)"
    if [ -n "$MODEL_ID" ]; then
        export QG_MODEL="$MODEL_ID"
    fi
fi

line="$(run_qg check --format line 2>/dev/null)"
rc=$?
line="$(printf '%s' "$line" | head -n 1)"
if [ $rc -eq 1 ]; then
    # 查询失败（如 Ark Key 未匹配到 arkcli profile 未认证）：降级提示
    line="QG ?"
elif [ -z "$line" ]; then
    # 无配额限制（普通 API / 非 Ark 网关）：不显示任何内容
    printf '%s' ""
    exit 0
fi
printf '%s' "$line"
exit 0
