#!/usr/bin/env bash
# quotaguard unified cross-agent install / uninstall script (pi, claude, codex, omp).
#
# 用法:
#   ./scripts/install.sh                          # 自动检测已安装 Agent 并安装（copy、global）
#   ./scripts/install.sh --target pi,claude --symlink
#   ./scripts/install.sh --project                # 安装到当前仓库 .pi/.claude/.codex
#   ./scripts/install.sh --project --with-rules   # 同时注入 AGENT_RULES.md / HANDOVER.md 模板与规则片段
#   ./scripts/install.sh --uninstall --target pi,claude
#
# Install directly from GitHub (no clone needed; pulls the repo into ${QG_HOME:-~/.local/share/quotaguard} and runs):
#   curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash
#   curl -fsSL .../scripts/install.sh | bash -s -- --target pi,claude --symlink
#   QG_REF=main QG_HOME=~/.local/share/quotaguard 可覆盖分支/目录；
#   QG_REPO_URL=<git-url> / QG_TARBALL_URL=<tar.gz-url> / QG_PREFER_TARBALL=1 可用于镜像或离线包。
#
# 选项:
#   --target <list>     目标 Agent，逗号分隔：pi,claude,codex（可重复指定）
#   --symlink          软链接模式（随 git pull 自动更新）；默认 copy
#   --copy             复制模式（默认）
#   --project          项目级安装（当前目录）
#   --global           全局安装（默认）
#   --with-rules       注入 docs/AGENT_RULES.md、docs/HANDOVER.md 与 CLAUDE.md/AGENTS.md 规则片段
#   --merge-settings   自动合并 Claude Code settings.json（先备份 .bak；默认只打印片段）
#   --bin-dir <dir>    qg CLI 安装目录（默认 ~/.local/bin）
#   --uninstall        卸载已安装文件
#   --help
set -euo pipefail

SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
if [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ]; then
    SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
else
    # 管道方式运行（curl | bash）时无脚本路径
    SCRIPT_DIR="$PWD"
fi
ORIG_ARGS=("$@")
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

MODE="copy"
SCOPE="global"
ACTION="install"
UPDATE=0
TARGETS=""
WITH_RULES=0
MERGE_SETTINGS=0
BIN_DIR="${QG_BIN_DIR:-$HOME/.local/bin}"
CLAUDE_DIR_ARG=""
STATE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/quotaguard"
STATE_FILE="$STATE_DIR/install.json"

usage() {
    cat <<'USAGE'
quotaguard unified cross-agent install / uninstall script (pi, claude, codex, omp).

Usage:
  ./scripts/install.sh                          # auto-detect installed agents and install (copy, global)
  ./scripts/install.sh --target pi,claude --symlink
  ./scripts/install.sh --project                # install into the current repo's .pi/.claude/.codex/.omp
  ./scripts/install.sh --project --with-rules   # also inject AGENT_RULES.md / HANDOVER.md templates and rule snippets
  ./scripts/install.sh --uninstall --target pi,claude

Install directly from GitHub (no clone needed; pulls the repo into ${QG_HOME:-~/.local/share/quotaguard} and runs):
  curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash
  curl -fsSL .../scripts/install.sh | bash -s -- --target pi,claude --symlink
  QG_REF=main QG_HOME=~/.local/share/quotaguard overrides branch/directory;
  QG_REPO_URL=<git-url> / QG_TARBALL_URL=<tar.gz-url> / QG_PREFER_TARBALL=1 for mirrors or offline packages.

Options:
  --target <list>     Target agents, comma-separated: pi,claude,codex,omp (repeatable)
  --symlink           Symlink mode (updates with git pull); default copy
  --copy              Copy mode (default)
  --project           Project-level install (current directory)
  --global            Global install (default)
  --with-rules        Inject docs/AGENT_RULES.md, docs/HANDOVER.md and CLAUDE.md/AGENTS.md rule snippets
  --merge-settings    Auto-merge Claude Code settings.json (backs up .bak first; default prints snippet only)
  --claude-dir <dir>  Claude Code config dir (default $CLAUDE_CONFIG_DIR or ~/.claude; project default .claude)
  --bin-dir <dir>     qg CLI install dir (default ~/.local/bin)
  --uninstall         Uninstall installed files
  --update            Pull latest main and re-run install with the same args (qg update reuses saved params)
  --help
USAGE
}

while [ $# -gt 0 ]; do
    case "$1" in
        --target) TARGETS="${TARGETS:+$TARGETS,}${2:?missing value for --target}"; shift 2; continue ;;
        --target=*) TARGETS="${TARGETS:+$TARGETS,}${1#*=}"; shift; continue ;;
        --symlink) MODE="symlink" ;;
        --copy) MODE="copy" ;;
        --project) SCOPE="project" ;;
        --global) SCOPE="global" ;;
        --with-rules) WITH_RULES=1 ;;
        --merge-settings) MERGE_SETTINGS=1 ;;
        --claude-dir) CLAUDE_DIR_ARG="${2:?missing value for --claude-dir}"; shift 2; continue ;;
        --claude-dir=*) CLAUDE_DIR_ARG="${1#*=}"; shift; continue ;;
        --bin-dir) BIN_DIR="${2:?missing value for --bin-dir}"; shift 2; continue ;;
        --bin-dir=*) BIN_DIR="${1#*=}"; shift; continue ;;
        --uninstall) ACTION="uninstall" ;;
        --update) UPDATE=1 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "unknown argument: $1 (try --help)" >&2; exit 2 ;;
    esac
    shift
done

# --- GitHub 远程 bootstrap（curl | bash 或直接运行单独下载的 install.sh） ---
if [ ! -f "$REPO_DIR/bin/qg.js" ]; then
    BOOT_HOME="${QG_HOME:-$HOME/.local/share/quotaguard}"
    REPO_URL="${QG_REPO_URL:-https://github.com/vince6799/quotaguard.git}"
    REF="${QG_REF:-main}"
    TARBALL_URL="${QG_TARBALL_URL:-https://github.com/vince6799/quotaguard/archive/refs/heads/${REF}.tar.gz}"
    echo "bootstrap: no local repo, pulling quotaguard ($REF) into $BOOT_HOME ..." >&2
    mkdir -p "$(dirname "$BOOT_HOME")"

    fetched=0
    if [ "${QG_PREFER_TARBALL:-0}" != "1" ] && command -v git >/dev/null 2>&1; then
        if [ -d "$BOOT_HOME/.git" ]; then
            if git -C "$BOOT_HOME" fetch --depth 1 origin "$REF" >/dev/null 2>&1 && git -C "$BOOT_HOME" checkout -q -B "$REF" FETCH_HEAD; then
                fetched=1
            fi
        else
            rm -rf "$BOOT_HOME"
            if git clone --depth 1 --branch "$REF" "$REPO_URL" "$BOOT_HOME" >/dev/null 2>&1; then
                fetched=1
            fi
        fi
    fi
    if [ "$fetched" != "1" ]; then
        tmp="$(mktemp -d)"
        if command -v curl >/dev/null 2>&1 && curl -fsSL "$TARBALL_URL" -o "$tmp/qg.tar.gz"; then
            tar -xzf "$tmp/qg.tar.gz" -C "$tmp"
            root="$(find "$tmp" -maxdepth 1 -mindepth 1 -type d | head -n 1)"
            if [ -n "$root" ] && [ -f "$root/bin/qg.js" ]; then
                rm -rf "$BOOT_HOME"
                mv "$root" "$BOOT_HOME"
                fetched=1
            fi
        fi
        rm -rf "$tmp"
    fi
    if [ "$fetched" != "1" ] || [ ! -f "$BOOT_HOME/bin/qg.js" ]; then
        echo "error: failed to fetch quotaguard from GitHub (check network / QG_REPO_URL / QG_TARBALL_URL)" >&2
        exit 1
    fi
    REPO_DIR="$BOOT_HOME"
    export QG_BOOTSTRAPPED=1
    exec bash "$BOOT_HOME/scripts/install.sh" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
fi

# --- --update：拉取最新代码并用相同参数重新安装 ---
if [ "$UPDATE" = "1" ]; then
    if [ -d "$REPO_DIR/.git" ]; then
        echo "updating repo: $REPO_DIR" >&2
        if ! git -C "$REPO_DIR" pull --ff-only; then
            echo "error: git pull failed (local changes or diverged branch?); resolve manually and retry" >&2
            exit 1
        fi
    else
        echo "note: $REPO_DIR is not a git repo; skipping git update (bootstrap installs re-fetch latest each run)" >&2
    fi
    NEW_ARGS=()
    for a in ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}; do
        [ "$a" = "--update" ] && continue
        NEW_ARGS+=("$a")
    done
    exec bash "$REPO_DIR/scripts/install.sh" ${NEW_ARGS[@]+"${NEW_ARGS[@]}"}
fi

# omp (Oh My Pi) active agent directory: QG_OMP_AGENT_DIR > named profile > PI_CODING_AGENT_DIR > ~/.omp/agent
resolve_omp_agent_dir() {
    if [ -n "${QG_OMP_AGENT_DIR:-}" ]; then
        printf '%s' "$QG_OMP_AGENT_DIR"
        return
    fi
    local root_name="${PI_CONFIG_DIR:-.omp}"
    local root="$HOME/$root_name"
    case "$root_name" in
        /*) root="$root_name" ;;
    esac
    local profile="${OMP_PROFILE:-${PI_PROFILE:-}}"
    if [ -n "$profile" ] && [ "$profile" != "default" ]; then
        printf '%s' "$root/profiles/$profile/agent"
        return
    fi
    if [ -n "${PI_CODING_AGENT_DIR:-}" ]; then
        printf '%s' "$PI_CODING_AGENT_DIR"
        return
    fi
    printf '%s' "$root/agent"
}
OMP_AGENT_RESOLVED="$(resolve_omp_agent_dir)"

if [ -z "$TARGETS" ]; then
    detected=""
    if [ -d "${PI_AGENT_DIR:-$HOME/.pi/agent}" ] || command -v pi >/dev/null 2>&1; then
        detected="${detected:+$detected,}pi"
    fi
    if [ -d "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" ] || command -v claude >/dev/null 2>&1; then
        detected="${detected:+$detected,}claude"
    fi
    if [ -d "${CODEX_HOME:-$HOME/.codex}" ] || command -v codex >/dev/null 2>&1; then
        detected="${detected:+$detected,}codex"
    fi
    if [ -d "$OMP_AGENT_RESOLVED" ] || [ -d "$HOME/.omp" ] || command -v omp >/dev/null 2>&1; then
        detected="${detected:+$detected,}omp"
    fi
    if [ -z "$detected" ]; then
        echo "No installed agents detected; installing for all targets: pi,claude,codex,omp" >&2
        detected="pi,claude,codex,omp"
    fi
    TARGETS="$detected"
    echo "detected targets: $TARGETS"
fi

# --- 路径解析 ---
if [ "$SCOPE" = "project" ]; then
    PI_DIR="$PWD/.pi/extensions"
    CLAUDE_DIR="${CLAUDE_DIR_ARG:-${QG_CLAUDE_DIR:-$PWD/.claude}}"
    CODEX_DIR="$PWD/.codex"
    OMP_DIR="$PWD/.omp/extensions"
else
    PI_DIR="${PI_AGENT_DIR:-$HOME/.pi/agent}/extensions"
    CLAUDE_DIR="${CLAUDE_DIR_ARG:-${QG_CLAUDE_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}}}"
    CODEX_DIR="${CODEX_HOME:-$HOME/.codex}"
    OMP_DIR="$OMP_AGENT_RESOLVED/extensions"
fi
# 规范化相对路径（例如 --claude-dir ./my-claude）
case "$CLAUDE_DIR" in
    /*) ;;
    *) CLAUDE_DIR="$PWD/$CLAUDE_DIR" ;;
esac

install_file() {
    local src="$1" dest="$2"
    mkdir -p "$(dirname "$dest")"
    if [ "$MODE" = "symlink" ]; then
        ln -sfn "$src" "$dest"
    else
        cp "$src" "$dest"
    fi
    case "$dest" in
        *.sh|*.cjs|qg|*/qg) chmod +x "$dest" 2>/dev/null || true ;;
    esac
    printf 'installed (%s): %s -> %s\n' "$MODE" "$dest" "$src"
}

remove_file() {
    local dest="$1"
    if [ -e "$dest" ] || [ -L "$dest" ]; then
        rm -f "$dest"
        echo "removed: $dest"
    else
        echo "not installed: $dest"
    fi
}

# --- qg CLI 安装（始终指向本仓库 bin/qg.js） ---
CLI_DEST="$BIN_DIR/qg"

if [ "$ACTION" = "uninstall" ]; then
    for t in ${TARGETS//,/ }; do
        case "$t" in
            pi) remove_file "$PI_DIR/quotaguard.ts" ;;
            claude)
                if [ -f "$CLAUDE_DIR/settings.json" ]; then
                    CLAUDE_SETTINGS="$CLAUDE_DIR/settings.json" CLAUDE_DIR="$CLAUDE_DIR" node -e '
const fs = require("node:fs");
const p = process.env.CLAUDE_SETTINGS;
const dir = process.env.CLAUDE_DIR;
const wrapper = dir + "/quotaguard-statusline.sh";
const ourStatus = dir + "/statusline.sh";
const origPath = dir + "/quotaguard-statusline.orig";
const hook = dir + "/hooks/qg-gate.cjs";
let doc;
try { doc = JSON.parse(fs.readFileSync(p, "utf8")); } catch { process.exit(0); }
const cmd = doc.statusLine && doc.statusLine.command ? String(doc.statusLine.command) : "";
let changed = false;
if (cmd === wrapper) {
  let orig = "";
  try { orig = fs.readFileSync(origPath, "utf8").trim(); } catch {}
  if (orig) doc.statusLine = { ...(doc.statusLine || {}), type: "command", command: orig };
  else delete doc.statusLine;
  changed = true;
} else if (cmd === ourStatus) {
  delete doc.statusLine;
  changed = true;
}
if (doc.hooks && Array.isArray(doc.hooks.UserPromptSubmit)) {
  const before = doc.hooks.UserPromptSubmit.length;
  doc.hooks.UserPromptSubmit = doc.hooks.UserPromptSubmit.filter((entry) => {
    const hs = Array.isArray(entry && entry.hooks) ? entry.hooks : [];
    return !hs.some((h) => h && h.command === hook);
  });
  if (doc.hooks.UserPromptSubmit.length !== before) changed = true;
  if (doc.hooks.UserPromptSubmit.length === 0) delete doc.hooks.UserPromptSubmit;
  if (Object.keys(doc.hooks).length === 0) delete doc.hooks;
}
if (changed) {
  try { fs.copyFileSync(p, p + ".bak"); } catch {}
  fs.writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
}
' || true
                fi
                remove_file "$CLAUDE_DIR/statusline.sh"
                remove_file "$CLAUDE_DIR/quotaguard-statusline.sh"
                remove_file "$CLAUDE_DIR/quotaguard-statusline.orig"
                remove_file "$CLAUDE_DIR/hooks/qg-gate.cjs"
                ;;
            codex)
                remove_file "$CODEX_DIR/qg-check.sh"
                remove_file "$CODEX_DIR/qg-statusline.py"
                if command -v codex >/dev/null 2>&1; then
                    codex mcp remove qg-statusline >/dev/null 2>&1 || true
                fi
                ;;
            omp) remove_file "$OMP_DIR/quotaguard.ts" ;;
            *) echo "unknown target: $t" >&2 ;;
        esac
    done
    if [ -L "$CLI_DEST" ]; then
        target="$(readlink "$CLI_DEST" || true)"
        case "$target" in
            *"$REPO_DIR"/bin/qg.js|*"$REPO_DIR"/bin/qg) rm -f "$CLI_DEST"; echo "removed: $CLI_DEST" ;;
            *) echo "kept $CLI_DEST (not managed by this repo)" ;;
        esac
    fi
    rm -f "$STATE_FILE"
    echo "Please remove the Claude Code settings.json entries manually (or restore the .bak backup)."
    exit 0
fi

mkdir -p "$BIN_DIR"
ln -sfn "$REPO_DIR/bin/qg.js" "$CLI_DEST"
echo "installed CLI (symlink): $CLI_DEST -> $REPO_DIR/bin/qg.js"

for t in ${TARGETS//,/ }; do
    case "$t" in
        pi)
            install_file "$REPO_DIR/adapters/pi/quotaguard.ts" "$PI_DIR/quotaguard.ts"
            ;;
        omp)
            install_file "$REPO_DIR/adapters/omp/quotaguard.ts" "$OMP_DIR/quotaguard.ts"
            ;;
        claude)
            install_file "$REPO_DIR/adapters/claude/statusline.sh" "$CLAUDE_DIR/statusline.sh"
            install_file "$REPO_DIR/adapters/claude/hooks/qg-gate.cjs" "$CLAUDE_DIR/hooks/qg-gate.cjs"
            ;;
        codex)
            install_file "$REPO_DIR/adapters/codex/qg-check.sh" "$CODEX_DIR/qg-check.sh"
            install_file "$REPO_DIR/adapters/codex/qg-statusline.py" "$CODEX_DIR/qg-statusline.py"
            if [ "${QG_SKIP_CODEX_MCP:-0}" != "1" ] && command -v codex >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
                if codex mcp add qg-statusline -- python3 -u "$CODEX_DIR/qg-statusline.py" >/dev/null 2>&1; then
                    echo "registered Codex statusline provider (MCP): qg-statusline -> $CODEX_DIR/qg-statusline.py"
                else
                    echo "WARN: failed to register Codex MCP provider; run manually: codex mcp add qg-statusline -- python3 -u $CODEX_DIR/qg-statusline.py" >&2
                fi
            else
                echo "NOTE: register Codex statusline provider manually: codex mcp add qg-statusline -- python3 -u $CODEX_DIR/qg-statusline.py"
            fi
            ;;
        *)
            echo "unknown target: $t" >&2
            ;;
    esac
done

# --- Claude Code settings.json ---
CLAUDE_SETTINGS="$CLAUDE_DIR/settings.json"
if [[ ",$TARGETS," == *",claude,"* ]]; then
    if [ "$MERGE_SETTINGS" = "1" ]; then
        if [ -f "$CLAUDE_SETTINGS" ]; then
            cp "$CLAUDE_SETTINGS" "$CLAUDE_SETTINGS.bak"
            echo "backup: $CLAUDE_SETTINGS.bak"
        fi
        CLAUDE_SETTINGS="$CLAUDE_SETTINGS" CLAUDE_DIR="$CLAUDE_DIR" node -e '
const fs = require("node:fs");
const p = process.env.CLAUDE_SETTINGS;
const dir = process.env.CLAUDE_DIR;
let doc = {};
try { if (fs.existsSync(p)) doc = JSON.parse(fs.readFileSync(p, "utf8")); } catch { doc = {}; }
const ourStatus = dir + "/statusline.sh";
const wrapper = dir + "/quotaguard-statusline.sh";
const origPath = dir + "/quotaguard-statusline.orig";
const q = String.fromCharCode(39);
const d = String.fromCharCode(34);
const shq = (s) => q + s.split(q).join(q + "\\" + q + q) + q;
const prev = doc.statusLine && doc.statusLine.command ? String(doc.statusLine.command) : "";

function detectKind(cmd) {
  if (!cmd) return "";
  if (cmd.includes("quotaguard-statusline")) return "wrapper";
  let cand = cmd.trim();
  if (cand.startsWith(q) && cand.endsWith(q)) cand = cand.slice(1, -1);
  try {
    if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      const head = fs.readFileSync(cand, "utf8").split("\n").slice(0, 4).join("\n");
      if (head.includes("quotaguard-statusline-wrapper")) return "wrapper";
      if (head.includes("quotaguard-statusline-direct")) return "direct";
    }
  } catch {}
  return "";
}

function writeWrapper() {
  const content = [
    "#!/usr/bin/env bash",
    "# quotaguard-statusline-wrapper",
    "# Keep the original statusline output and append QG status on a new line (updates in place, never duplicates)",
    "set -uo pipefail",
    "orig_file=" + shq(origPath),
    "orig_cmd=" + d + "$(cat " + d + "$orig_file" + d + " 2>/dev/null || true)" + d,
    "stdin_file=" + d + "$(mktemp 2>/dev/null || true)" + d,
    "cleanup() { [ -n " + d + "$stdin_file" + d + " ] && rm -f " + d + "$stdin_file" + d + "; }",
    "trap cleanup EXIT",
    "if [ ! -t 0 ]; then cat > " + d + "$stdin_file" + d + " 2>/dev/null || true; fi",
    "stdin_src=" + d + "${stdin_file:-/dev/null}" + d,
    "if [ -n " + d + "$orig_cmd" + d + " ]; then",
    "  orig=" + d + "$(bash -c " + d + "$orig_cmd" + d + " < " + d + "$stdin_src" + d + " 2>/dev/null || true)" + d,
    "else",
    "  orig=" + d + d,
    "fi",
    "qg=" + d + "$(bash " + shq(ourStatus) + " < " + d + "$stdin_src" + d + " 2>/dev/null || true)" + d,
    "printf " + d + "%s" + d + " " + d + "$orig" + d,
    "if [ -n " + d + "$qg" + d + " ]; then",
    "  [ -n " + d + "$orig" + d + " ] && printf " + d + "\\n" + d,
    "  printf " + d + "%s" + d + " " + d + "$qg" + d,
    "fi",
    "exit 0",
    "",
  ].join("\n");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(wrapper, content, { mode: 0o755 });
}

const kind = detectKind(prev);
if (kind === "wrapper") {
  // 已由 quotaguard 包装：仅更新 wrapper 内容，保留原始命令文件，不重复追加
  writeWrapper();
  doc.statusLine = { ...(doc.statusLine || {}), type: "command", command: wrapper };
} else if (kind === "direct") {
  doc.statusLine = { ...(doc.statusLine || {}), type: "command", command: ourStatus };
} else if (prev) {
  // 首次检测到用户原有状态栏：保存原始命令，生成包装脚本
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(origPath, prev + "\n", "utf8");
  writeWrapper();
  doc.statusLine = { ...(doc.statusLine || {}), type: "command", command: wrapper };
} else {
  doc.statusLine = { ...(doc.statusLine || {}), type: "command", command: ourStatus };
}

doc.hooks = doc.hooks || {};
doc.hooks.UserPromptSubmit = doc.hooks.UserPromptSubmit || [];
const cmd = dir + "/hooks/qg-gate.cjs";
const exists = JSON.stringify(doc.hooks.UserPromptSubmit).includes(cmd);
if (!exists) doc.hooks.UserPromptSubmit.push({ hooks: [{ type: "command", command: cmd }] });
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
' || true
        echo "merged Claude settings: ${CLAUDE_SETTINGS} (kept existing statusLine, appended QG status line)"
    else
        cat <<EOF

Claude Code config snippet (paste into ${CLAUDE_SETTINGS}, or pass --merge-settings to merge automatically):
  If there is no statusLine:
    "statusLine": { "type": "command", "command": "$CLAUDE_DIR/statusline.sh" },
  If a statusLine already exists: --merge-settings creates a wrapper at $CLAUDE_DIR/quotaguard-statusline.sh,
  preserving the original statusline output and appending QG status on a new line (never overwrites).
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "$CLAUDE_DIR/hooks/qg-gate.cjs" } ] }
    ]
  }
EOF
    fi
fi

# --- 可选：注入规则模板 ---
if [ "$WITH_RULES" = "1" ]; then
    node "$REPO_DIR/bin/qg.js" init-rules --dir "$PWD" || true
    case "$TARGETS" in
        *claude*)
            if [ -f "$PWD/CLAUDE.md" ]; then
                if ! grep -q "quotaguard-rules" "$PWD/CLAUDE.md" 2>/dev/null; then
                    printf '\n\n' >> "$PWD/CLAUDE.md"
                    cat "$REPO_DIR/adapters/claude/rules-snippet.md" >> "$PWD/CLAUDE.md"
                    echo "appended rules snippet: $PWD/CLAUDE.md"
                fi
            fi
            ;;
    esac
    case "$TARGETS" in
        *codex*)
            if [ -f "$PWD/AGENTS.md" ]; then
                if ! grep -q "quotaguard-rules" "$PWD/AGENTS.md" 2>/dev/null; then
                    printf '\n\n' >> "$PWD/AGENTS.md"
                    cat "$REPO_DIR/adapters/codex/agents-snippet.md" >> "$PWD/AGENTS.md"
                    echo "appended rules snippet: $PWD/AGENTS.md"
                fi
            fi
            ;;
    esac
fi

# --- 保存安装状态（供 `qg update` 复用参数） ---
mkdir -p "$STATE_DIR"
QG_STATE_FILE="$STATE_FILE" QG_STATE_TARGETS="$TARGETS" QG_STATE_MODE="$MODE" QG_STATE_SCOPE="$SCOPE" QG_STATE_CWD="$PWD" QG_STATE_BIN="$BIN_DIR" QG_STATE_WITH_RULES="$WITH_RULES" QG_STATE_MERGE="$MERGE_SETTINGS" QG_STATE_CLAUDE_DIR="$CLAUDE_DIR" node -e '
const fs = require("node:fs");
const doc = {
  targets: process.env.QG_STATE_TARGETS,
  mode: process.env.QG_STATE_MODE,
  scope: process.env.QG_STATE_SCOPE,
  projectDir: process.env.QG_STATE_SCOPE === "project" ? process.env.QG_STATE_CWD : null,
  binDir: process.env.QG_STATE_BIN,
  withRules: process.env.QG_STATE_WITH_RULES === "1",
  mergeSettings: process.env.QG_STATE_MERGE === "1",
  claudeDir: process.env.QG_STATE_CLAUDE_DIR || null,
};
fs.writeFileSync(process.env.QG_STATE_FILE, JSON.stringify(doc, null, 2) + "\n");
' || true

# --- 环境检查（只警告不中断） ---
if command -v node >/dev/null 2>&1; then
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    if [ "$major" -lt 20 ] 2>/dev/null; then
        echo "WARN: Node.js >= 20 required (found $(node -v 2>/dev/null))" >&2
    fi
else
    echo "WARN: node not found in PATH — qg CLI will not run until Node.js 20+ is installed." >&2
fi
if ! command -v arkcli >/dev/null 2>&1; then
    echo "WARN: arkcli not found in PATH — Volcengine provider will fail until arkcli is installed/logged in." >&2
fi
if ! command -v jq >/dev/null 2>&1; then
    echo "NOTE: jq is optional (only for manual arkcli JSON inspection); qg parses JSON itself." >&2
fi
case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) echo "WARN: $BIN_DIR is not in PATH — add it or set QG_BIN=$CLI_DEST" >&2 ;;
esac

cat <<EOF

Next steps:
  - Pi:          run /reload in pi; the footer should show \`QG 5h X% · wk Y%\`; /qg shows details
  - Claude Code: restart the session; statusline shows the one-line quota; UserPromptSubmit hook injects soft/hard constraints
  - Codex:       restart Codex, open /statusline -> Choose a status line provider -> select "quotaguard quota" (MCP qg-statusline); run \`$CODEX_DIR/qg-check.sh\` at session start / after each micro-task
  - omp:         run /reload in omp; the footer should show \`QG 5h X% · wk Y%\`; /qg shows details
  - CLI check:   \`$CLI_DEST check\` (exit 0=ok / 2=soft / 3=hard / 1=error)
EOF
