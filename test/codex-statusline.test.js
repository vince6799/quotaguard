import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const PROVIDER = path.join(ROOT, "adapters/codex/qg-statusline.py");

function rpc(requests, env) {
  const input = requests.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const r = spawnSync("python3", [PROVIDER], { input, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function setup(exitCode, qgOut) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-codex-"));
  const codexHome = path.join(dir, ".codex");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(
    path.join(codexHome, "config.toml"),
    `model_provider = "arkcli-agent-plan-med"\nmodel = "deepseek-v4.1-flash-economy"\n\n[model_providers.arkcli-agent-plan-med]\nbase_url = "https://ark.cn-beijing.volces.com/api/plan/v3"\nexperimental_bearer_token = "ark-medium-key"\n`,
  );
  const envLog = path.join(dir, "env.log");
  const qg = path.join(dir, "fake-qg.sh");
  fs.writeFileSync(
    qg,
    `#!/usr/bin/env bash\nif [ "$1" = check ]; then\n  printf '%s\\n%s\\n%s\\n%s\\n' "$QG_MODEL_PROVIDER" "$QG_MODEL" "$QG_MODEL_API_KEY" "$QG_MODEL_BASE_URL" > ${JSON.stringify(envLog)}\n  ${qgOut}\n  exit ${exitCode}\nfi\nexit 2\n`,
    { mode: 0o755 },
  );
  return { dir, env: { ...process.env, HOME: dir, CODEX_HOME: codexHome, QG_BIN: qg } };
}

const OK_JSON = `cat <<'JSON'\n${JSON.stringify({
  snapshot: {
    provider: "volcengine-agent-plan",
    tier: "medium",
    periods: {
      fiveHour: { label: "5h", used: 2351, total: 10000, percent: 23.51 },
      weekly: { label: "weekly", used: 8000, total: 35000, percent: 22.8 },
      monthly: { label: "monthly", used: 15000, total: 100000, percent: 15 },
    },
  },
  policy: { level: "ok", reasons: [], activeWindows: ["fiveHour", "weekly", "monthly"] },
})}\nJSON`;

test("codex statusline provider: 协议握手/工具元数据/资源 URI", () => {
  const { env } = setup(0, "exit 0");
  const out = rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "resources/list" },
  ], env);
  assert.equal(out.length, 3);
  assert.equal(out[0].result.serverInfo.name, "qg-statusline");
  const tool = out[1].result.tools[0];
  assert.equal(tool.name, "statusline");
  assert.equal(tool.title, "quotaguard quota");
  assert.equal(tool._meta["openai/ui"].entrypoints[0].type, "statusline");
  assert.equal(tool._meta["openai/ui"].entrypoints[0].resourceUri, "ui://qg-statusline/footer");
  assert.equal(out[2].result.resources[0].uri, "ui://qg-statusline/footer");
});

test("codex statusline provider: 按 Codex 线程实际 provider/model + config.toml token 查询并渲染", () => {
  const { env, dir } = setup(0, OK_JSON);
  const state = {
    thread: {
      model: { id: "deepseek-v4.1-flash-economy", display_name: "deepseek-v4.1-flash-economy", provider: "arkcli-agent-plan-med" },
      workspace: { cwd: "/tmp" },
    },
  };
  const out = rpc(
    [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri: "ui://qg-statusline/footer", _meta: { "com.openai/codex-statusline-state": state } },
      },
    ],
    env,
  );
  const content = out[0].result.contents[0];
  assert.equal(content.mimeType, "application/json");
  const tree = JSON.parse(content.text);
  assert.equal(tree.type, "row");
  assert.equal(tree.children[0].children[0], "QG 5h 23% (2351/10000) · wk 22% · mo 15%");

  const envLines = fs.readFileSync(path.join(dir, "env.log"), "utf8").trim().split("\n");
  assert.deepEqual(envLines, [
    "arkcli-agent-plan-med",
    "deepseek-v4.1-flash-economy",
    "ark-medium-key",
    "https://ark.cn-beijing.volces.com/api/plan/v3",
  ]);
});

test("codex statusline provider: hard/soft 颜色、无限制清空、查询失败 QG ?", () => {
  const hard = setup(
    3,
    `cat <<'JSON'\n${JSON.stringify({
      snapshot: { periods: { fiveHour: { label: "5h", used: 9600, total: 10000, percent: 96 }, weekly: null, monthly: null } },
      policy: { level: "hard", reasons: ["5h>=hard"], activeWindows: ["fiveHour"] },
    })}\nJSON`,
  );
  const state = { thread: { model: { provider: "arkcli-agent-plan-med", id: "m" } } };
  const read = (s, env) =>
    rpc(
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "resources/read",
          params: { uri: "ui://qg-statusline/footer", _meta: { "com.openai/codex-statusline-state": s } },
        },
      ],
      env,
    )[0].result.contents[0].text;
  const hardTree = JSON.parse(read(state, hard.env));
  assert.equal(hardTree.children[0].children[0], "QG 5h 96% (9600/10000) [hard]");
  assert.equal(hardTree.children[0].props.color, "red");

  const none = setup(
    0,
    `cat <<'JSON'\n${JSON.stringify({
      snapshot: { periods: { fiveHour: null, weekly: null, monthly: null } },
      policy: { level: "ok", reasons: [], activeWindows: [], unlimited: true },
    })}\nJSON`,
  );
  assert.equal(read(state, none.env), "null");

  const fail = setup(1, "echo 'does not match any arkcli profile' >&2");
  const failTree = JSON.parse(read(state, fail.env));
  assert.equal(failTree.children[0].children[0], "QG ?");
});
