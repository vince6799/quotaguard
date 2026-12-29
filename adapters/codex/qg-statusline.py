#!/usr/bin/env python3
"""quotaguard Codex statusline provider (newline-delimited MCP over stdio).

Advertises a Codex UI extension entrypoint (`openai/ui` -> statusline) and renders
the current quotaguard quota in the Codex TUI footer.

It uses the thread's actual model/provider from the Codex snapshot and resolves
the provider's API key / base URL from `$CODEX_HOME/config.toml` (falling back to
environment variables), then runs `qg check --format json`.

Install via quotaguard installer (`scripts/install.sh --target codex`), which runs:
  codex mcp add qg-statusline -- python3 -u ~/.codex/qg-statusline.py
Then open `/statusline` in Codex -> "Choose a status line provider" -> select
"quotaguard quota".
"""

import json
import os
import shutil
import subprocess
import sys
import glob

try:
    import tomllib  # Python 3.11+
except Exception:  # pragma: no cover
    tomllib = None

URI = "ui://qg-statusline/footer"
TOOL = {
    "name": "statusline",
    "title": "quotaguard quota",
    "description": "Show the quotaguard (qg) quota status in the Codex footer.",
    "inputSchema": {"type": "object", "properties": {}},
    "_meta": {"openai/ui": {"entrypoints": [{"type": "statusline", "resourceUri": URI}]}},
}


def codex_home():
    return os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")


def load_codex_config():
    if not tomllib:
        return {}
    p = os.path.join(codex_home(), "config.toml")
    try:
        with open(p, "rb") as f:
            return tomllib.load(f)
    except Exception:
        return {}


def find_node():
    for cand in (
        os.environ.get("QG_NODE"),
        shutil.which("node"),
        *sorted(glob.glob(os.path.join(os.path.expanduser("~"), ".nvm/versions/node/*/bin/node")), reverse=True),
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ):
        if cand and os.path.exists(cand) and os.access(cand, os.X_OK):
            return cand
    return None


def find_qg():
    for cand in (
        os.environ.get("QG_BIN"),
        shutil.which("qg"),
        os.path.join(os.path.expanduser("~"), ".local/bin/qg"),
        "/usr/local/bin/qg",
        "/opt/homebrew/bin/qg",
    ):
        if cand and os.path.exists(cand):
            return cand
    return None


def build_env(state):
    env = dict(os.environ)
    env["QG_CALLER_NAME"] = "codex"
    cfg = load_codex_config()
    thread = state.get("thread") or {}
    model = thread.get("model") or {}
    provider_name = model.get("provider") or cfg.get("model_provider") or ""
    model_id = model.get("id") or model.get("display_name") or cfg.get("model") or ""
    if provider_name:
        env["QG_MODEL_PROVIDER"] = str(provider_name)
    if model_id:
        env["QG_MODEL"] = str(model_id)

    providers = cfg.get("model_providers") or {}
    pcfg = providers.get(provider_name) if provider_name else None
    if isinstance(pcfg, dict):
        base_url = pcfg.get("base_url")
        token = pcfg.get("experimental_bearer_token") or pcfg.get("bearer_token") or pcfg.get("api_key")
        env_key = pcfg.get("env_key") or pcfg.get("experimental_bearer_token_env_var")
        if not token and env_key:
            token = env.get(env_key, "")
        if base_url:
            env["QG_MODEL_BASE_URL"] = str(base_url)
        if token:
            env["QG_MODEL_API_KEY"] = str(token)
    return env


def format_line(snapshot, policy):
    active = set(policy.get("activeWindows") or [])
    if not active:
        return ""
    periods = snapshot.get("periods") or {}
    defs = [("fiveHour", "5h", True), ("weekly", "wk", False), ("monthly", "mo", False)]
    parts = []
    for key, short, show_used in defs:
        if key not in active:
            continue
        p = periods.get(key)
        if not p:
            continue
        pct = int(float(p.get("percent", 0)))
        used = ""
        if show_used and p.get("used") is not None:
            used = f" ({round(float(p['used']))}/{p.get('total', '?')})"
        parts.append(f"{short} {pct}%{used}")
    if not parts:
        return ""
    level = policy.get("level") or "ok"
    tag = "" if level == "ok" else f" [{level}]"
    return f"QG {' · '.join(parts)}{tag}"


def color_for(level):
    if level == "hard":
        return "red"
    if level == "soft":
        return "yellow"
    return "status-limit"


def text_tree(text, color=None):
    props = {"color": color} if color else {}
    return {
        "type": "row",
        "props": {"gap": 1, "rowGap": 0, "wrap": "wrap"},
        "children": [{"type": "text", "props": props, "children": [text]}],
    }


def render(state):
    env = build_env(state)
    qg = find_qg()
    if not qg:
        return text_tree("QG ?", "yellow")
    args = ["check", "--format", "json"]
    if qg.endswith(".js") or qg.endswith(".mjs"):
        node = find_node()
        if not node:
            return text_tree("QG ?", "yellow")
        cmd = [node, qg] + args
    else:
        try:
            with open(qg, "rb") as f:
                first = f.readline()
            cmd = [find_node(), qg] + args if b"node" in first and find_node() else [qg] + args
        except Exception:
            cmd = [qg] + args
    try:
        res = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=4.5)
    except Exception:
        return text_tree("QG ?", "yellow")

    if res.returncode == 1:
        # 未认证 / 查询失败：显示 QG ?（非 Ark / 无配额网关 qg 会 exit 0 且无输出）
        return text_tree("QG ?", "yellow")
    try:
        doc = json.loads(res.stdout or "{}")
    except Exception:
        return text_tree("QG ?", "yellow")
    snapshot = doc.get("snapshot") or {}
    policy = doc.get("policy") or {}
    line = format_line(snapshot, policy)
    if not line:
        return None
    return text_tree(line, color_for(policy.get("level")))


def respond(method, params):
    if method == "initialize":
        return {
            "protocolVersion": params.get("protocolVersion") or "2025-06-18",
            "capabilities": {"tools": {}, "resources": {}},
            "serverInfo": {"name": "qg-statusline", "version": "1.0"},
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [TOOL]}
    if method == "tools/call":
        if params.get("name") != TOOL["name"]:
            raise ValueError("Unknown tool name")
        return {"content": [{"type": "text", "text": f"The statusline resource is {URI}."}]}
    if method == "resources/list":
        return {"resources": [{"name": "footer", "uri": URI, "mimeType": "application/json"}]}
    if method == "resources/templates/list":
        return {"resourceTemplates": []}
    if method == "resources/read":
        if params.get("uri") != URI:
            raise ValueError("Unknown resource URI")
        state = (params.get("_meta") or {}).get("com.openai/codex-statusline-state") or {}
        tree = render(state)
        return {
            "contents": [
                {
                    "uri": URI,
                    "mimeType": "application/json",
                    "text": json.dumps(tree, ensure_ascii=False) if tree is not None else "null",
                }
            ]
        }
    raise KeyError(method)


def main():
    for line in sys.stdin.buffer:
        reply = {"jsonrpc": "2.0", "id": None}
        try:
            request = json.loads(line)
            if not isinstance(request, dict) or not isinstance(request.get("method"), str):
                reply["error"] = {"code": -32600, "message": "Invalid request"}
            elif "id" not in request:
                continue
            else:
                reply["id"] = request["id"]
                reply["result"] = respond(request["method"], request.get("params") or {})
        except json.JSONDecodeError:
            reply["error"] = {"code": -32700, "message": "Parse error"}
        except KeyError:
            reply["error"] = {"code": -32601, "message": "Method not found"}
        except (TypeError, ValueError, AttributeError):
            reply["error"] = {"code": -32602, "message": "Invalid parameters"}
        print(json.dumps(reply, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
