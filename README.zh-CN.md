# quotaguard

[English](./README.md) | **简体中文** · Online docs: [English](https://vince6799.github.io/quotaguard/) | [简体中文](https://vince6799.github.io/quotaguard/zh-CN/)

AI 订阅配额守卫（Quota Guard）：统一查看 Agent Plan 等订阅的多窗口配额（如 5h / weekly / monthly），
在达到 soft / hard 阈值时向 Claude Code、Codex、Pi 等 Agent 注入停工交接约束。

- 仓库：<https://github.com/vince6799/quotaguard>
- 默认 CLI：`qg`（零运行时依赖，Node.js >= 20）
- 当前 Provider：`volcengine-agent-plan`（别名 `volcengine`，只读封装 `arkcli usage plan --product agent-plan --format json`）
- 状态栏示例：`QG 5h 24% (494/2000) · wk 91% [soft]`

详细设计与分阶段计划见 `docs/PLAN.md`。


## Provider 路线图

当前内置：`volcengine-agent-plan`（别名 `volcengine`）。计划在同一个 `QuotaSnapshot` / 策略引擎 / 适配器上继续支持：

| 计划 Provider | 订阅 | 窗口 | 候选数据源 |
| :--- | :--- | :--- | :--- |
| `claude-code-subscription` | Claude Code Pro / Max 订阅（仅 Claude Code，不含 Anthropic API 计费或 claude.ai 网页版） | 5h + weekly | Claude Code 本地用量/限流元数据，或认证后的账号用量接口 |
| `codex-subscription` | OpenAI Codex（ChatGPT Plus / Pro） | 5h + weekly | Codex 本地会话 rate_limits 快照，或账号用量接口 |
| `google-ai-subscription` | Google AI / Gemini 订阅 — **目前不支持接入其他 agent（Google AI Ultra plan 除外）** | Gemini CLI / Code Assist 的配额窗口（映射到 5h/weekly/monthly） | Gemini CLI / Code Assist 认证 + 配额接口（仅 Ultra plan 跨 agent 启用，其他 plan fail-closed） |

Provider 通过 `registerProvider()` 插拔（`{ id, label, query({ env, profile }) -> QuotaSnapshot }`）。契约、分层识别（baseUrl + 本地凭据/认证存储）、认证/模型上下文规则与实现清单见 [`docs/PROVIDERS.md`](https://github.com/vince6799/quotaguard/blob/main/docs/PROVIDERS.md)。`qg config` 已支持输出 `detectedProvider` 行与 JSON 字段：读取本地凭据存储 `~/.arkcli/config.yaml`、`~/.claude/.credentials.json` / `~/.claude.json`、`~/.codex/auth.json` / `config.toml`、`~/.gemini/oauth_creds.json` / `settings.json` 与 gcloud ADC，结合 baseUrl 模式识别订阅。

## 快速开始

### 方式一：从 GitHub 直接安装（curl bootstrap，无需先 clone）

```bash
# 自动把仓库拉取到 ~/.local/share/quotaguard，安装 qg CLI + Agent 适配器
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash

# 带参数（指定目标 Agent / 软链接 / 项目级 / 自动合并 Claude 设置）
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh \
  | bash -s -- --target pi,claude --symlink --merge-settings
```

bootstrap 规则（`scripts/install.sh` 开头）：

- 仓库目录：`QG_HOME`（默认 `~/.local/share/quotaguard`）
- 有 git 且未设置 `QG_PREFER_TARBALL=1`：`git clone --depth 1 --branch $QG_REF`；已存在 git 仓库时 `fetch` + `checkout FETCH_HEAD`
- 否则下载 `${QG_TARBALL_URL}`（默认 `https://github.com/vince6799/quotaguard/archive/refs/heads/${QG_REF}.tar.gz`）
- 可用 env：`QG_HOME`、`QG_REF`（默认 `main`）、`QG_REPO_URL`（默认 `https://github.com/vince6799/quotaguard.git`）、
  `QG_TARBALL_URL`、`QG_PREFER_TARBALL=1`

### 方式二：git clone / 本地使用

```bash
git clone https://github.com/vince6799/quotaguard.git
cd quotaguard
./scripts/install.sh            # 安装 CLI + 适配器（自动探测 Agent；默认 copy、global）
npm test                        # 单元测试（无需联网 / arkcli）
```

`install.sh` 选项（`--help` 可查看）：

| 选项 | 说明 |
| :--- | :--- |
| `--target <list>` | 目标 Agent，逗号分隔或重复指定：`pi`、`claude`、`codex`、`omp`；不传时自动探测（`~/.pi/agent`/`pi`、`~/.claude`/`claude`、`~/.codex`/`codex`、`~/.omp/agent`/`omp`），都未探测到时默认 `pi,claude,codex,omp` |
| `--copy` | 适配器复制模式（默认） |
| `--symlink` | 适配器软链接到仓库文件（仓库更新后自动生效） |
| `--global` | 全局作用域（默认）：写入 `~/.pi/agent/extensions/`、`~/.claude/`、`~/.codex/` |
| `--project` | 项目级作用域：写入当前目录 `.pi/extensions/`、`.claude/`、`.codex/`（CLI 仍安装到 `--bin-dir`） |
| `--with-rules` | 额外执行 `qg init-rules --dir $PWD`（写 `docs/AGENT_RULES.md`、`docs/HANDOVER.md`，已存在则跳过）；若目标含 claude/codex 且 `CLAUDE.md`/`AGENTS.md` 存在，则追加带 `<!-- quotaguard-rules -->` 标记的规则片段 |
| `--merge-settings` | 仅对 claude 目标：备份 `settings.json` 为 `settings.json.bak` 并自动合并 `statusLine` 与 `UserPromptSubmit` hook（不传时只打印配置片段，不修改 settings.json） |
| `--bin-dir <dir>` | qg CLI 软链接目录，默认 `${QG_BIN_DIR:-$HOME/.local/bin}` |
| `--uninstall` | 卸载适配器、恢复 Claude 设置、清理安装记录（详见[卸载与完全删除](#卸载与完全删除)） |
| `--update` | 若当前仓库是 git 仓库则 `git pull --ff-only`，然后用本次参数去掉 `--update` 重新执行安装 |

安装行为：

- 始终创建 CLI 软链接：`$BIN_DIR/qg -> <仓库>/bin/qg.js`（`$BIN_DIR` 默认 `~/.local/bin`）
- 适配器路径（global）：`~/.pi/agent/extensions/quotaguard.ts`、`~/.claude/statusline.sh`、`~/.claude/hooks/qg-gate.cjs`、`~/.codex/qg-check.sh`、`~/.omp/agent/extensions/quotaguard.ts`（omp agent 目录尊重 `PI_CONFIG_DIR`、命名 profile 与 `PI_CODING_AGENT_DIR`）
- 适配器路径（project）：`$PWD/.pi/extensions/quotaguard.ts`、`$PWD/.claude/statusline.sh`、`$PWD/.claude/hooks/qg-gate.cjs`、`$PWD/.codex/qg-check.sh`、`$PWD/.omp/extensions/quotaguard.ts`
- 安装参数保存到 `~/.config/quotaguard/install.json`（尊重 `XDG_CONFIG_HOME`）：`targets`、`mode`、`scope`、`projectDir`（仅 project）、`binDir`、`withRules`、`mergeSettings`，供 `qg update` 复用
- 结束时会检查并告警：Node < 20、缺少 `arkcli`、`$BIN_DIR` 不在 `PATH`（需加入 PATH 或设置 `QG_BIN=$BIN_DIR/qg`）；`jq` 可选（qg 自身解析 JSON）
- 安装器不会自动登录 `arkcli`；首次使用前先在终端完成 `arkcli auth login`（Pi 适配器在 key 未匹配到 profile 时可自动触发 SSO，见下文）

### 方式三：npm 全局安装（只安装 CLI）

```bash
# github: 简写（npm 需要 git ls-remote/clone，较慢）
npm install -g github:vince6799/quotaguard
# 或直接安装 main tarball（更快，推荐）：
npm install -g https://github.com/vince6799/quotaguard/archive/refs/heads/main.tar.gz

# npm 只安装 qg CLI；随后执行一次安装器以安装适配器并写入 install.json（之后 qg update 可自动重装）
bash "$(npm root -g)/quotaguard/scripts/install.sh"
```

- `package.json` 不带 `postinstall`：npm 10 安装 git 依赖时会先在临时 clone 中执行一次 npm 全局重装，触发 `postinstall` 会导致 `uv_cwd` 错误与安装失败，因此适配器由 `install.sh` 单独安装
- 也可以直接用 `npx` 运行而不安装：`npx -y github:vince6799/quotaguard check`

### 使用

```bash
# 查看当前配额与判定（默认 details；查询失败输出 QG ?，退出码恒为 0）
qg status
qg status --format line       # QG 5h 24% (494/2000) · wk 91% [soft]
qg status --format json

qg check                      # 单行摘要；exit 0=ok / 2=soft / 3=hard / 1=error
qg check --format json
qg check --model-provider <pi-provider> --model <model-id>

qg providers                  # 列出可用 Provider
qg config                     # 查看生效配置（provider/缓存/阈值/limits/模型上下文）
qg thresholds                 # 查看当前生效阈值
qg handover                   # 生成/刷新 <cwd>/docs/HANDOVER.md
qg init-rules                 # 写入 <cwd>/docs/AGENT_RULES.md 与 HANDOVER.md
qg update                     # 更新代码并按 install.json 重装适配器
```

## 阈值、判定与退出码

默认阈值（每个窗口的 soft / hard 独立配置，`0` 表示该级别不限制；`soft=0 && hard=0` 表示关闭该窗口）：

| 级别 | 5h 窗口（默认） | weekly 窗口（默认） | monthly 窗口（默认） | 动作 |
| :--- | :--- | :--- | :--- | :--- |
| soft | ≥ 75% | ≥ 88% | ≥ 98.5% | 完成当前微任务到干净可提交状态，不再开新微任务 |
| hard | ≥ 85% | ≥ 95% | ≥ 99% | 立即停止，写 HANDOVER，结束本轮 |

- 环境变量覆盖（env 优先于配置文件；兼容旧 `AFP_*` 变量名）：
  - 5h：`QG_SOFT` / `QG_HARD`（旧 `AFP_SOFT` / `AFP_HARD`）
  - weekly：`QG_WEEKLY_SOFT` / `QG_WEEKLY_HARD`（旧 `AFP_WEEKLY_SOFT` / `AFP_WEEKLY_HARD`）
  - monthly：`QG_MONTHLY_SOFT` / `QG_MONTHLY_HARD`（别名 `QG_MONTH_SOFT` / `QG_MONTH_HARD`；旧 `AFP_*` 同名兼容；默认 `98.5/99`）
  - 自适应护栏缓冲：`QG_BUFFER`（默认 `8`；旧 `AFP_BUFFER`）
- 自适应护栏：仅当当前级别为 `ok` 且有 5h 窗口、5h hard > 0、buffer > 0 时，若 `5h percent + buffer >= 5h hard` → 判定为 soft，reason 为 `5h+buffer>=hard`
- 判定顺序：任一已启用窗口达到 hard → `hard`；否则任一达到 soft 或触发护栏 → `soft`；否则 `ok`
- **按限制展示**：只有「快照中存在该窗口」且「该窗口 soft 或 hard 任一 > 0」才参与判定与展示（5h / wk / mo 顺序）。如果全部窗口都无限制，或账号无配额限制（普通 API / 无 quota 订阅，空快照）→ 不显示任何状态，`qg check` 退出码 0
- 退出码：`0 = ok`、`2 = soft`、`3 = hard`、`1 = error`（`qg status` 恒返回 0；`qg check` 查询/解析失败返回 1）
- 查询失败：`qg status` 输出 `QG ?` 且退出 0；`qg check` 向 stderr 输出错误且退出 1
- 缓存：上游查询结果默认缓存 30s，路径 `$QG_CACHE_DIR` 或 `${XDG_CACHE_HOME:-~/.cache}/quotaguard/<provider>[:profile].json`；`cacheTtlSeconds`（配置）/ `QG_CACHE_TTL`（秒，env 优先）可调，`0` 关闭

## 配置

配置文件：`$QG_CONFIG` 或 `${XDG_CONFIG_HOME:-~/.config}/quotaguard/config.json`（不存在时使用默认值与 env）：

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

- `provider`：Provider 名称（注册名 `volcengine-agent-plan`，别名 `volcengine`）；优先级 env `QG_PROVIDER` / `AFP_PROVIDER` > 配置 `provider` > 默认 `volcengine-agent-plan`
- `cacheTtlSeconds`：`>= 0` 的数字；否则回退默认 30。env `QG_CACHE_TTL`（秒）优先
- `thresholds`：按窗口 `fiveHour` / `weekly` / `monthly`（monthly 也接受键名 `month`）配置 `{soft, hard}`；值为 0 的含义见上节；`qg thresholds set` 写入时保留配置文件中其他字段
- `limits`：覆盖 Provider 返回的窗口 `total`，按 `used / total` 重算百分比（无 `used` 时用旧百分比 × 旧 total 推算）；窗口键接受 `fiveHour`/`5h`/`five_hour`、`weekly`/`week`、`monthly`/`month`，值可为数字或 `{ "total": n }`（也接受 `limit`/`value`）。env 对应：
  - 5h：`QG_5H_TOTAL`（别名 `QG_5H_LIMIT`、`QG_FIVE_HOUR_TOTAL`、`AFP_5H_TOTAL`）
  - weekly：`QG_WEEKLY_TOTAL`（别名 `QG_WEEKLY_LIMIT`、`AFP_WEEKLY_TOTAL`）
  - monthly：`QG_MONTHLY_TOTAL`（别名 `QG_MONTHLY_LIMIT`、`QG_MONTH_TOTAL`、`AFP_MONTHLY_TOTAL`）
  - 优先级：env > 模型映射 `models.*.limits` > 配置 `limits` > Provider 返回值
- `models`：按当前实际模型/Provider 解析配额 profile 与 limits。查找键顺序：`provider/model` → `provider` → `model`；值可含 `profile`、`limits`、`allowDefault`
- **模型上下文解析**（避免展示错订阅的额度）：
  1. 模型 Provider / 模型 ID 来源：CLI `--model-provider` / `--model` > env `QG_MODEL_PROVIDER` / `QG_MODEL` > env `PI_PROVIDER` / `PI_MODEL`
  2. API Key 来源：env `QG_MODEL_API_KEY` > Pi 配置（`$QG_PI_MODELS` 或 `${PI_AGENT_DIR:-~/.pi/agent}/models.json` 中 `providers[provider].apiKey`）；baseUrl 同理取 `QG_MODEL_BASE_URL` > Pi 配置。支持 Pi models.json 的 `$NAME` / `${NAME}` / `$!` / `$$` 插值与 `!command`（5s 超时）
  3. 用 API Key 匹配 arkcli 配置（`$QG_ARKCLI_CONFIG` 或 `~/.arkcli/config.yaml`）里 profiles 的 `api_key` 或 `available_api_keys`；匹配到则查询时带 `--profile <name>`
  4. API Key 未匹配到 profile 时，若 `models` 映射配置了 `profile` 则使用该 `profile`
  5. 对 `volcengine-agent-plan`：若存在 providerName 但无法解析 API Key（`missingApiKey`）或 API Key 未匹配到任何 profile，且映射未配置 `profile` 也未配置 `allowDefault: true`，CLI 会报错并隐藏状态栏（不会回退默认 profile 误用其他订阅的额度）；设置为 `allowDefault: true` 可使用默认 profile
  6. 无 providerName（未识别当前模型）时使用 arkcli 默认 profile
- 其他 env：`QG_PROVIDER`、`QG_ARKCLI_BIN` / `ARKCLI_BIN`、`QG_CALLER_NAME`（默认 `quotaguard`，兼容 `AFP_CALLER_NAME`）、`QG_CACHE_DIR`、`QG_CACHE_TTL`、`QG_CONFIG`、`QG_PI_MODELS`、`QG_ARKCLI_CONFIG`
- `qg config` 展示：配置路径、生效 provider、cacheTtlSeconds、阈值（含 buffer）、limits、模型上下文（provider/model/profile/tier/unmatched/API Key 后 4 位及未匹配原因）以及 `detectedProvider`（来自本地凭据存储的 provider/family/subscription/confidence/auth source，见 `docs/PROVIDERS.md`）；在 Pi 外无 `PI_PROVIDER`/`QG_MODEL_PROVIDER` 时仍会输出一行提示（使用 arkcli 默认 profile）；`--format json` 输出结构化结果（含 `missingApiKey`/`unmatchedReason` 与 `detectedProvider`）

### Volcengine Provider 查询命令

`qg` 内部等价执行（只读，不消耗模型额度）：

```bash
ARKCLI_NO_UPDATE_NOTIFIER=1 ARKCLI_CALLER_TYPE=ai_agent ARKCLI_CALLER_NAME=quotaguard \
  ARKCLI_SKILL_NAME=arkcli-usage \
  arkcli usage plan --product agent-plan --format json [--profile <name>]
```

- 解析 `items[]` 中 `product=="agent-plan" && edition=="personal"` 的 `periods`（label：`5h` / `weekly` / `monthly`）
- 合法 JSON 但无该条目（普通 API / 无 quota 订阅）返回空快照，按“无限制/无显示”处理
- 合法 JSON 且缺少 5h 不报错，该窗口为 null；非法 JSON / 非 items 结构 / arkcli 非 0 退出 → 查询失败
- `arkcli` 查找顺序：`QG_ARKCLI_BIN` > `ARKCLI_BIN` > `~/.nvm/versions/node/<node-version>/bin/arkcli` > `/usr/local/bin/arkcli` > `/opt/homebrew/bin/arkcli` > `PATH` 中 `arkcli`
- 超时 15s

### 阈值配置命令

```bash
qg thresholds                                  # 查看当前生效阈值（env 优先于配置文件）
qg thresholds show
qg thresholds --format json                    # 机器可读输出（含阈值与原始配置）

# 设置 soft / hard（窗口别名：5h|fivehour|five_hour；weekly|wk|week；monthly|mo|month）
qg thresholds set 5h 70 80                     # 5h soft=70% hard=80%
qg thresholds set wk 85 92 mo 98.5 99          # 可一次设置多个窗口
qg thresholds set mo 0 0                       # 0/0 表示不限制/关闭该窗口展示
qg thresholds set 5h 65 75                     # 单级别 0 表示该级别不限制

qg thresholds reset                            # 删除全部 thresholds 配置，恢复默认
qg thresholds reset mo                         # 仅删除某个窗口的 thresholds 配置
```

- 写入 `~/.config/quotaguard/config.json` 的 `thresholds`（无损保留 provider/cacheTtlSeconds/limits/models 等其他字段）
- 设置时若 `QG_*` / `AFP_*` env 正覆盖该窗口，会向 stderr 输出 WARN；查看时列出当前生效的 env 变量

## Agent 适配器

安装后在各 Agent 中的行为：

- **Pi**：`~/.pi/agent/extensions/quotaguard.ts`（global）或项目 `.pi/extensions/quotaguard.ts`
  - 扩展命令 `/qg`：强制刷新并展示配额明细
  - 扩展命令 `/qg-sso`：为当前 provider 重新发起火山 SSO 登录（授权码粘贴错误/过期时使用）；SSO 失败或未输入授权码后，下次刷新也会重新触发自动提示
  - footer 状态键 `qg`：`QG 5h X% (used/total) · wk Y% [soft|hard]`，只展示有限制的窗口；无配额限制时清除显示
  - 刷新时机：`session_start`、`turn_end`、`agent_settled`、`tool_execution_end`（8s 节流）、每 60s，以及 `model_select`（先清旧显示再按新模型刷新）
  - 通过 `qg check --format json` 取数，并把当前 `ctx.model.provider/id` 与 `modelRegistry.getProviderAuth()` 解析出的 `auth.apiKey`/`auth.baseUrl` 以 `QG_MODEL_*` 传给 qg；切换模型/Provider 时若正在查询会排队并用新模型重新查询（丢弃旧结果）
  - **注意**：Pi 的 `pi.exec` 不支持 `env` 选项（子进程只继承宿主 `process.env`），适配器用 `env KEY=VALUE ... <cmd>` 包装命令注入 `QG_MODEL_*` / `QG_CALLER_NAME` / `ARKCLI_NO_UPDATE_NOTIFIER`；直接修改 `pi.exec` 的 `options.env` 不会生效
  - 切换模型/Provider 时主动检查该 provider 是否解析到 API Key：无认证或 qg 报 “does not match any arkcli profile” / “cannot resolve API key for active model provider” / arkcli 未登录（`NotLogin` / `arkcli auth login` / `not logged in`）时，默认自动启动火山 SSO 两段式登录：`arkcli auth login volc-sso --no-browser` 获取 URL，通过 widget + notify 直接给出认证链接（状态栏显示 `QG requires SSO: <provider> (see link)`），然后在 pi TUI 输入框粘贴 base64 授权码，再执行 `arkcli auth login --no-browser --code <code>`；SSO 提示会标出当前 provider/model；`QG_AUTO_SSO` 控制链接打开方式：`0` = 只能手动 copy（显示链接）；`1` = 自动用系统浏览器打开 SSO URL（`open` / `xdg-open` / `gio open` / `wslview` / `cmd start`），打开失败自动切换到手动 copy；`auto`（默认/未设置）= 认证时弹出两个选项（**1.** 自动打开，失败后自动切手动；**2.** 手动 copy/显示链接）；若选择器不可用或被取消，会回退为输入框输入 `1` 或 `2`（默认 2）；SSO 失败/未输入授权码后下次刷新可重新自动触发，也可随时用 `/qg-sso` 重新登录；切换模型/Provider 时重置尝试记录并重新触发（SSO 进行中切换时排队，完成后按最新 provider 重新触发）
  - 查询失败显示 `QG ? (query failed)`；安装后需在 pi 中执行 `/reload`
- **Claude Code**：`~/.claude/statusline.sh` + `~/.claude/hooks/qg-gate.cjs`（项目级为 `$PWD/.claude/...`）
  - 未加 `--merge-settings` 时 install.sh 只打印 `settings.json` 配置片段，需手动粘贴；加了则自动合并并备份 `settings.json.bak`
  - `statusline.sh` 执行 `qg check --format line`：查询失败输出 `QG ?`；无配额限制输出空字符串
  - `qg-gate.cjs` 作为 `UserPromptSubmit` hook：读取 stdin 事件，执行 `qg check --format json`，soft/hard 时通过 `hookSpecificOutput.additionalContext`（或 `systemMessage`）注入停工约束；查询失败静默退出 0；`QG_HOOK_BLOCK=1` 且 hard 时退出 2 阻断
  - 若原已有 `statusLine`：`--merge-settings` 会把原命令保存到 `quotaguard-statusline.orig`，生成 `quotaguard-statusline.sh` 包装脚本（先输出原内容，再以新行追加 QG 状态）；重复安装只更新 wrapper，不重复追加；卸载时恢复原 `statusLine`
- **omp（Oh My Pi）**：`~/.omp/agent/extensions/quotaguard.ts`（项目级 `$PWD/.omp/extensions/quotaguard.ts`；尊重 `PI_CONFIG_DIR`、`OMP_PROFILE`/`PI_PROFILE` 命名 profile 与 `PI_CODING_AGENT_DIR`）
  - 提供 `/qg` 与 `/qg-sso` 命令以及 footer 状态键 `qg`，显示规则同 Pi
  - 刷新时机：`session_start`、`session_switch`、`turn_end`、`tool_execution_end`、`agent_end`、每 60s；omp 没有 `model_select` 事件，适配器在刷新触发时检测模型/Provider 变化并立即按新模型重新查询
  - 通过 omp 的 model registry 解析认证（有 `getProviderAuth` 时用它，否则用 `getApiKeyForProvider` / `getApiKeyWithCredentialForProvider` 与 `getProviderBaseUrl`），并回退读取 omp `models.yml`（`providers.<id>.apiKey` 环境变量引用、`baseUrl`）解析模型上下文
  - 未认证时同样自动给出火山 SSO 认证链接（提示包含 provider/model；`QG_AUTO_SSO=0` 手动 copy、`1` 自动打开失败回退手动、`auto` 默认认证时弹出 1 自动/2 手动两个选项，无选择器时回退输入 `1`/`2`；失败后下次刷新可重试）；安装后在 omp 中执行 `/reload`
- **Codex**：`~/.codex/qg-check.sh`（项目级 `$PWD/.codex/qg-check.sh`）
  - 用法 `./.codex/qg-check.sh [--quiet]`：内部执行 `qg check --format line`，退出码同 `qg check`（0/2/3/1）
  - 正常输出一行 `QG ... (level=...)`；soft/hard 追加 ACTION 提示；查询失败输出 `QG ? (query failed)` 并退出 1（`--quiet` 静默）；无配额限制静默退出 0
  - 规则片段由 `--with-rules` 在 `AGENTS.md` 存在时追加（标记 `<!-- quotaguard-rules -->`）
- **规则模板**：`qg init-rules [--dir <dir>] [--force]` 在目标目录写入 `docs/AGENT_RULES.md` 与 `docs/HANDOVER.md`；已存在文件默认跳过，`--force` 覆盖

## 其他 CLI 命令

```bash
qg providers [--format line|json]             # 列出注册的 Provider（去重，输出 id + label）
qg config [--format line|json]                # 展示生效配置与模型上下文

qg handover [选项]                            # 生成/刷新 HANDOVER.md 骨架
  --path <file>                               # 目标文件（默认 <cwd>/docs/HANDOVER.md）
  --stdout                                    # 只打印新记录，不写文件
  --done <text> --next <text> --in-progress <text> --notes <text>
  # 已有文件时新记录插到最上方（保留最近 3 次）；查询失败时仍会写入 level=unknown 记录

qg init-rules [--dir <dir>] [--force]         # 写入 docs/AGENT_RULES.md 与 docs/HANDOVER.md
qg --version | -v
qg --help | -h
```

`qg status` / `qg check` 输出格式：

- `line`：`QG 5h 24% (494/2000) · wk 91% [soft]`（只有 active 窗口；无限制时为空）
- `details`（`status` 默认）：provider/tier/level/reasons、各窗口百分比与 used/total/reset、阈值、护栏行
- `json`：`{ snapshot, policy }` 完整 JSON。

## 更新

```bash
qg update              # 更新代码 + 按上次安装记录重装适配器
qg update --check      # git 安装：fetch 后显示落后多少 commit；npm 安装：仅提示将执行 npm install -g

# 或重跑 GitHub 安装命令（bootstrap 会拉取/刷新仓库并重新安装）
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash

# 本地 git clone 安装：
cd quotaguard && ./scripts/install.sh --update     # git pull --ff-only 后按本次参数重装
# 或 git pull && ./scripts/install.sh

# npm 全局安装：
npm install -g github:vince6799/quotaguard
# 或更快（tarball）：
npm install -g https://github.com/vince6799/quotaguard/archive/refs/heads/main.tar.gz
```

`qg update` 实际逻辑（`src/core/update.js`）：

- **git 仓库安装**（bootstrap 到 `~/.local/share/quotaguard` 或 `git clone`）：执行 `git pull --ff-only`（设置 `QG_UPDATE_NO_PULL=1` 可跳过拉取仅重装适配器）；pull 失败（本地改动/分叉）退出 1
- **npm 全局安装**（当前包目录被判定为 npm 全局包）：执行 `npm install -g --no-audit --no-fund https://github.com/vince6799/quotaguard/archive/refs/heads/main.tar.gz`，失败退出该 npm 退出码；`--check` 不做实际检查，仅输出提示
  - 更新慢主要来自 npm 走 `github:` 简写时的 git ls-remote/clone（常见 20s+）；改用 main tarball URL 后实测约 7s，`install.sh` 重装适配器本身 < 1s。仍慢时是 GitHub 网络耗时，与 qg 逻辑无关
- 其他安装方式：报错退出 1，并提示 git/npm 安装命令
- 更新代码后读取 `~/.config/quotaguard/install.json`：若存在且含 `targets`，用保存的 `targets/mode/scope/projectDir/binDir/withRules/mergeSettings` 重新执行当前包内的 `scripts/install.sh`（project 作用域会在 `projectDir` 下执行）；成功输出“更新完成”
- 找不到安装记录时：只更新代码并提示“请重新运行安装命令以更新适配器”，退出 0
- `install.sh --update` 与 `qg update` 不同：它不读取 `install.json`，而是用本次命令行传入的参数（去掉 `--update`）重装；非 git 仓库（如 bootstrap 用 tarball 下载）会跳过 pull

## 卸载与完全删除

### 第 1 步：卸载适配器与安装记录

`install.sh --uninstall` 会删除适配器文件、恢复 Claude 设置、清理状态文件与托管的 CLI 软链接。**注意：`--uninstall` 不读取 `install.json`**，作用域/目标/CLI 目录要与安装时一致（默认自动探测目标）。

```bash
# 本地 clone / 当前仓库
cd <quotaguard 仓库目录>
./scripts/install.sh --uninstall

# curl bootstrap 安装（默认目录；QG_HOME 自定义则替换路径）
bash "${QG_HOME:-$HOME/.local/share/quotaguard}/scripts/install.sh" --uninstall

# npm 全局安装：必须在 npm uninstall 之前执行，路径用 npm root -g 定位
bash "$(npm root -g)/quotaguard/scripts/install.sh" --uninstall

# 明确指定目标 / 自定义 bin 目录：
./scripts/install.sh --uninstall --target pi,claude,codex --bin-dir ~/.local/bin

# 项目级安装：在对应项目目录执行并加 --project
cd <项目目录>
./scripts/install.sh --uninstall --project --target pi,claude,codex
```

`--uninstall` 实际清理的内容：

- Pi：删除 `quotaguard.ts`（global `~/.pi/agent/extensions/` 或项目 `.pi/extensions/`）→ Pi 中执行 `/reload` 生效
- omp：删除 `quotaguard.ts`（global 当前 omp agent 目录 `extensions/`，默认 `~/.omp/agent/extensions/`，或项目 `.omp/extensions/`）→ omp 中执行 `/reload` 生效
- Claude：
  - 删除 `statusline.sh`、`quotaguard-statusline.sh`、`quotaguard-statusline.orig`、`hooks/qg-gate.cjs`
  - 若 `settings.json` 的 `statusLine.command` 正指向 `quotaguard-statusline.sh`：用 `quotaguard-statusline.orig` 里的原命令恢复；若指向 `statusline.sh`：删除 `statusLine` 字段
  - 从 `hooks.UserPromptSubmit` 中移除 command 为本 hook 的条目（保留其他 hook；空的 UserPromptSubmit/hooks 字段会删除）
  - 修改设置时写一份 `settings.json.bak`
- Codex：删除 `qg-check.sh`
- omp：适配器文件随 omp 目标一起删除（见上）
- 删除 `~/.config/quotaguard/install.json`（尊重 `XDG_CONFIG_HOME`）
- 若 `$BIN_DIR/qg` 是符号链接且指向当前仓库的 `bin/qg.js`（或 `bin/qg`），删除它；否则保留并提示 `kept ... (not managed by this repo)`（例如用了其他 `--bin-dir` 或已切换仓库路径）

**不会**被 `--uninstall` 清理的内容（见下一步手动删除）：`config.json`、缓存目录、项目 `docs/AGENT_RULES.md` / `docs/HANDOVER.md`、追加到 `CLAUDE.md` / `AGENTS.md` 的规则片段、`settings.json.bak` 备份、源码仓库本身、npm 全局包。

### 第 2 步：删除源码仓库 / CLI 包

```bash
# npm 全局安装（移除 npm 包与 npm 生成的全局 bin/qg）
npm uninstall -g quotaguard

# curl bootstrap 安装（默认 ~/.local/share/quotaguard；与 QG_HOME 一致）
rm -rf "${QG_HOME:-$HOME/.local/share/quotaguard}"

# git clone 本地目录
rm -rf <quotaguard 仓库目录>
```

### 第 3 步：手动清理残留（完全删除）

```bash
# 配置、阈值、可能的剩余安装记录目录（安装记录已由 uninstall 删除，但 config.json 等仍在）
rm -rf ~/.config/quotaguard
# 若使用过 XDG_CONFIG_HOME / QG_CONFIG 自定义路径，清理对应文件

# 上游查询缓存
rm -rf ~/.cache/quotaguard
# 或 $XDG_CACHE_HOME/quotaguard、$QG_CACHE_DIR

# CLI 软链接（若第 1 步提示 kept 或未删除）
rm -f ~/.local/bin/qg
# 或你使用的 --bin-dir 下的 qg（先 readlink 确认是本项目）

# Claude 设置备份（确认 settings.json 已恢复后再删）
rm -f ~/.claude/settings.json.bak        # 项目级则为 <项目>/.claude/settings.json.bak

# 项目中使用 qg init-rules / --with-rules 生成或追加的内容（按需手动处理）：
#   <项目>/docs/AGENT_RULES.md
#   <项目>/docs/HANDOVER.md
#   <项目>/CLAUDE.md 与 <项目>/AGENTS.md 中带 <!-- quotaguard-rules --> 的片段
# 手动编辑删除即可；HANDOVER.md 可能包含你的交接内容，删除前请确认。
```

其他可选清理：

- 环境变量：如果曾在 shell profile 设置 `QG_*` / `AFP_*`（`QG_BIN`、`QG_CONFIG`、`QG_CACHE_DIR`、阈值变量等），请自行从 `~/.zshrc` / `~/.bashrc` 删除
- `npx` 临时缓存：`~/.npm/_npx`、`npm cache clean --force`（会清整个 npm 缓存，可选）
- `arkcli` 本身及其配置（`~/.arkcli/`）、Pi 的 `models.json` 不归 quotaguard 管理，按需自行处理；卸载不会注销 arkcli 或修改模型配置
- `qg update` 的 npm 安装临时目录位于 `~/.npm/_cacache/tmp/git-clone*`，通常由 npm 自动清理

### 卸载后验证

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

以上均不存在即清理完成；在 Pi 与 omp 中执行 `/reload`，重启 Claude Code / Codex 会话以应用设置变更。

## 状态栏共存说明

- **Claude Code**：`--merge-settings` 不会覆盖已有 `statusLine`：保存原命令到 `quotaguard-statusline.orig`，生成 `quotaguard-statusline.sh` 包装脚本，先输出原 statusline 内容，再以新行追加 QG 状态（无配额限制时不追加）。重复安装只更新 wrapper，不重复追加 QG 行；卸载时恢复原命令并清理 wrapper/orig 与 QG hook（保留其他 hook）。
- **Pi**：扩展使用独立状态键 `qg`（`ctx.ui.setStatus("qg", ...)`），不会改动其他扩展的状态栏项；无配额限制或尚未取到数据时清除自己的状态项。
- **Codex**：`qg-check.sh` 包装脚本/规则片段独立；`--with-rules` 仅在 `AGENTS.md` 已存在时追加带 `<!-- quotaguard-rules -->` 标记的片段，不修改已有规则。

## 目录结构

```text
bin/qg.js                    # qg CLI 入口
src/cli.js                   # CLI 命令：status | check | thresholds | handover | providers | config | init-rules | update
src/core/schema.js           # 数据结构、退出码常量、periods 解析
src/core/policy.js           # 阈值解析/判定、自适应护栏、状态行与明细格式
src/core/config.js           # 配置文件读取/无损写入、provider/cache 配置解析
src/core/limits.js           # limits env/配置覆盖与百分比重算
src/core/model-context.js    # Pi/omp 模型配置（models.json / models.yml）、arkcli profile 与 models 映射解析
src/core/credential-detect.js# 本地凭据存储识别（Claude/Codex/Gemini/arkcli）+ baseUrl 分类
src/core/cache.js            # 上游查询短缓存
src/core/handover.js         # HANDOVER.md 模板合并与 git 摘要
src/core/update.js           # qg update：git pull / npm 重装 + 按 install.json 重装适配器
src/providers/interface.js   # Provider 注册表（volcengine-agent-plan + 别名 volcengine）
src/providers/volcengine.js  # arkcli usage plan 查询与解析
adapters/pi/quotaguard.ts    # Pi footer 扩展（/qg、自动 SSO）
adapters/claude/             # statusline.sh + hooks/qg-gate.cjs + rules-snippet.md
adapters/codex/              # agents-snippet.md + qg-check.sh
adapters/omp/quotaguard.ts   # omp（Oh My Pi）footer 扩展（/qg、/qg-sso、自动 SSO）
templates/                   # AGENT_RULES.md / HANDOVER.md 模板
scripts/install.sh           # 跨 Agent 安装/更新/卸载、bootstrap
test/                        # 单元测试与 mock 数据
docs/PLAN.md                 # 设计与分阶段计划
```

## 开发规则

开发协作规则见 `templates/AGENT_RULES.md`（`qg init-rules` 可注入当前仓库 `docs/AGENT_RULES.md` / `docs/HANDOVER.md`）。

## License

MIT


## Claude 目录指定

- 安装时：`./scripts/install.sh --target claude --claude-dir /path/to/.claude`（或 env `QG_CLAUDE_DIR`；优先级 `--claude-dir` > `QG_CLAUDE_DIR` > `CLAUDE_CONFIG_DIR` > `~/.claude`）
- 修改：`qg update --claude-dir /new/dir`（会重新安装并保存到 `~/.config/quotaguard/install.json` 的 `claudeDir`）
