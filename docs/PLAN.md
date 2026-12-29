# quotaguard 开发计划

> **仓库**：<https://github.com/vince6799/quotaguard>（public，默认分支 `main`，SSH：`git@github.com:vince6799/quotaguard.git`）
>
> **目标**：将 `passwdCask` 中已验证的 Volcengine Agent Plan（AFP）双窗口配额监控、软/硬阈值交接（soft/hard handover）与开发流程约束机制，抽离为独立、跨 Agent（Claude Code / Codex / Pi）的开源扩展。当前仅支持 **Volcengine Agent Plan**，架构预留扩展至其他 AI 订阅（如 Claude Pro/Max、ChatGPT Plus/Pro、Cursor 等）。

---

## 〇、 仓库状态与验证记录

| 检查项 | 结果 |
| :--- | :--- |
| 远端仓库 `vince6799/quotaguard` | 已存在，`private: false`，`default_branch: main` |
| 远端当前内容 | 空仓库（`size: 0`，无 refs；`git ls-remote` 无输出） |
| 本地工作目录 `/Users/vince_ding/project/vince/quotaguard` | 仅有 `docs/PLAN.md`，**尚未** `git init`、未配置 `origin` |
| 源仓库 `passwdCask` 既有实现 | `scripts/afp.sh`、`scripts/pi/afp-status.ts`、`docs/AGENT_RULES.md` 均存在，阈值/退出码/`arkcli usage plan --product agent-plan --format json` 与本计划一致 |

**Phase 0：仓库初始化（预计 5 分钟，开发前置）**
- `git init -b main` + `git remote add origin git@github.com:vince6799/quotaguard.git`。
- 写入 `.gitignore`（`node_modules/`、`dist/`、`*.log`）、`LICENSE`（建议 MIT，与公开开源扩展定位一致）、基础 `README.md`。
- 首次提交：`docs/PLAN.md`、`.gitignore`、`LICENSE`、`README.md`，`git push -u origin main`。
- 后续微任务沿用 `passwdCask/docs/AGENT_RULES.md` 的提交约定（每微任务干净可提交并勾选 `TASKS.md`）。

---

## 一、 扩展命名建议

命名原则：**去厂商化**（避免 `afp` / `ark`），同时体现 **配额/预算** 与 **开发节奏/护栏（Pacing / Guard / Gate）** 两个核心职责。

| 类别 | 推荐名称 | 缩写/CLI | 特点与寓意 |
| :--- | :--- | :--- | :--- |
| **护栏/门禁感（最推荐）** | **quotaguard** | `qg` | 直观表达“配额守卫”，既看用量又做 soft/hard 停工拦截，CLI 敲起来顺手。 |
| **节奏/配速感** | **tokenpace** | `tp` | 强调在 5h/weekly 窗口内控制开发节奏（pacing），风格偏工程化、克制。 |
| **门闩/交接感** | **agent-gate** | `ag` | 突出“微任务准入门禁”和“交接闸门”的概念，与 `AGENT_RULES` 契合度高。 |
| **极简中性** | **subquota** | `sq` | 明确针对 AI Subscription Quota（订阅制配额），与按量计费 API 区分开。 |

- **默认选型**：仓库名 `quotaguard`，全局 CLI 命令 `qg`，状态栏前缀 `QG 5h 24% · wk 91% [soft]`。

---

## 二、 架构设计：核心与适配层解耦

采用 **“核心 CLI + 规则引擎 + 薄宿主适配器”** 的三层结构，避免为不同 Agent 重复编写查询和阈值判定代码。

### 1. Core 层（`quotaguard` 核心 CLI / 库）
- **Provider 接口**：统一输出标准化的多窗口结构（如 `5h`、`weekly`、`monthly`，含 `used`、`total`、`percent`、`reset_at`）。
  - 首个实现：`volcengine-agent-plan`（封装 `arkcli usage plan --product agent-plan --format json`，保留 `ARKCLI_NO_UPDATE_NOTIFIER=1`、`ARKCLI_CALLER_TYPE=ai_agent`、`ARKCLI_CALLER_NAME`、`ARKCLI_SKILL_NAME=arkcli-usage` 等归因环境变量）。
- **Policy 引擎**：
  - 默认阈值：5h 窗口 `soft=75` / `hard=85`，weekly 窗口 `soft=88` / `hard=95`。
  - 支持环境变量覆盖（`QG_SOFT` / `QG_HARD` / `QG_WEEKLY_SOFT` / `QG_WEEKLY_HARD`，兼容旧的 `AFP_*` 变量名）。
  - **自适应护栏**：当前 5h 百分比 + 预估微任务消耗缓冲（默认 `8%`）≥ hard 时，直接判定为 `soft`，禁止开启新微任务。
  - **统一退出码**：`0 = ok`、`2 = soft`、`3 = hard`、`1 = error`。
- **Handover 模板生成器**：提供命令自动生成/刷新 `HANDOVER.md` 骨架，避免每次由模型手写导致格式漂移。

### 2. Adapter 层（各 Agent 薄封装）
- **Pi Extension**：通过 `pi.exec` 调用 `quotaguard` 核心，在 footer 渲染状态（颜色区分 `accent` / `warning` / `error`），注册 `/qg` 命令强制刷新并展示明细。
- **Claude Code**：
  - **Statusline 脚本**：单行展示实时配额，查询失败时降级显示 `QG ?`。
  - **Hooks**（如 `UserPromptSubmit` / `Stop`）：触发 `soft`/`hard` 时向模型注入警告或阻断新任务。
  - **Rules 片段**：供 `CLAUDE.md` 引用的开发约束规范。
- **Codex**：
  - `AGENTS.md` 规则片段 + Hook/CLI 包装脚本，在会话启动与微任务收尾时强制执行 `qg check`。

### 3. Install 层（统一安装脚本 `scripts/install.sh`）
- 自动检测本地已安装的 Agent。
- 支持按需安装（`--target pi,claude,codex`）、软链接开发模式（`--symlink`）、作用域切换（`--project` / `--global`）、规则模板注入（`--with-rules`）与一键卸载（`--uninstall`）。

---

## 三、 推荐目录结构

```text
quotaguard/
├── package.json                  # TypeScript (Node 20+) 或单一零依赖脚本构建
├── src/
│   ├── cli.ts                    # 统一 CLI: qg status | check | handover | providers | init-rules
│   ├── core/
│   │   ├── schema.ts             # 统一配额数据结构 (QuotaSnapshot, Period, PolicyResult)
│   │   ├── policy.ts             # 阈值判定、自适应护栏、exit code 逻辑
│   │   └── handover.ts           # HANDOVER.md 模板与状态摘要生成
│   └── providers/
│       ├── interface.ts          # QuotaProvider 接口定义
│       └── volcengine.ts         # 迁自 afp.sh / afp-status.ts 的 arkcli 实现
├── adapters/
│   ├── pi/
│   │   └── quotaguard.ts         # Pi footer 扩展（仅做 UI 渲染与事件节流）
│   ├── claude/
│   │   ├── statusline.sh         # Claude Code 状态栏脚本
│   │   ├── hooks/                # 准入/收尾 Hook 脚本
│   │   └── rules-snippet.md      # 供 CLAUDE.md 引用的开发规范片段
│   └── codex/
│       └── agents-snippet.md     # 供 AGENTS.md 引用的开发规范片段
├── templates/
│   ├── AGENT_RULES.md            # 通用化后的开发协作规则模板
│   └── HANDOVER.md               # 交接文档模板
├── scripts/
│   └── install.sh                # 统一跨 Agent 安装/卸载脚本
└── test/                         # mock JSON 与 policy 单元测试
```

---

## 四、 分阶段开发计划

### Phase 1：抽离 Core 与 Volcengine Provider（MVP，预计 2–3 小时）
- **目标**：统一 `scripts/afp.sh` 与 `scripts/pi/afp-status.ts` 的解析和阈值判定逻辑，消除 Shell (`jq`) 和 TS 两处维护不一致的问题。
- **微任务清单**：
  1. **T1.1**：定义 `QuotaSnapshot`、`Period`、`PolicyResult` 类型与 `QuotaProvider` 接口。
  2. **T1.2**：实现 `providers/volcengine.ts`（含 `ARKCLI_ENV` 归因前缀、二进制路径自动解析与 15s 超时控制）。
  3. **T1.3**：实现 `core/policy.ts`（支持 `QG_*` 及旧 `AFP_*` 环境变量覆盖、自适应护栏 `+8%` 缓冲及 `0/1/2/3` 退出码）。
  4. **T1.4**：实现 `qg check --format json|line` 与 `qg init-rules`（写入通用 `AGENT_RULES.md` / `HANDOVER.md` 模板）。
- **验收标准**：使用 mock JSON 跑通单元测试（覆盖 `ok` / `soft` / `hard` / 解析失败 / 缺失 `weekly` 字段）。

### Phase 2：Pi 适配器迁移（预计 1 小时）
- **目标**：将现有 `afp-status.ts` 改造为调用 Core 的薄适配器，保持使用体验不变。
- **微任务清单**：
  1. **T2.1**：实现 `adapters/pi/quotaguard.ts`，保留 `session_start`、`turn_end`、`agent_settled`、`tool_execution_end`（8s 节流）及 60s 定时器刷新逻辑。
  2. **T2.2**：注册 `/qg` 命令强制刷新并展示明细，footer 颜色严格按 `accent` / `warning` / `error` 区分。
- **验收标准**：在 Pi 中执行 `/reload` 后状态栏正常刷新，无额外模型 token 消耗。

### Phase 3：Claude Code 与 Codex 适配（预计 2 小时）
- **目标**：让 Claude Code 和 Codex 也能无感查看配额并在触发阈值时收到强约束。
- **微任务清单**：
  1. **T3.1**：编写 `adapters/claude/statusline.sh`（调用 `qg check --format line` 输出单行，失败时优雅降级为 `QG ?`）。
  2. **T3.2**：编写 Claude Code Hook 脚本，在 `hard` 时返回阻断/警告上下文，提示 Agent 立即执行 handover 并停止开新任务。
  3. **T3.3**：编写 `adapters/claude/rules-snippet.md` 和 `adapters/codex/agents-snippet.md`，浓缩微任务切分、验收命令、git 恢复与交接规则。
- **验收标准**：在测试目录模拟 `soft` / `hard` 环境变量，验证 Hook 与状态栏输出符合预期。

### Phase 4：统一跨 Agent 安装脚本 `scripts/install.sh`（预计 1–1.5 小时）
- **目标**：一条命令完成核心 CLI、各 Agent 扩展及可选规则模板的安装/更新/卸载。
- **命令交互设计**：
  ```bash
  # 自动检测已安装的 Agent 并安装（默认 copy 模式、global 作用域）
  ./scripts/install.sh

  # 指定目标 Agent，使用软链接方便随 git pull 自动更新
  ./scripts/install.sh --target pi,claude --symlink

  # 项目级安装（安装到当前仓库的 .pi/extensions、.claude/ 等）
  ./scripts/install.sh --project

  # 同时引导注入开发规则模板到当前仓库
  ./scripts/install.sh --project --with-rules

  # 卸载
  ./scripts/install.sh --uninstall --target pi,claude
  ```
- **关键工程细节**：
  - **环境检查**：只警告不中断（检测 `arkcli`、Node 版本等）。
  - **幂等性**：重复执行覆盖或更新软链接，不破坏用户原有的 `~/.claude/settings.json`（如需自动合并配置，先生成 `.bak` 备份，或打印可粘贴的 JSON 片段）。
  - **装后指引**：末尾输出各 Agent 的下一步操作（如 Pi 执行 `/reload`、Claude Code 重启会话）。

### Phase 5：预留多订阅扩展能力（后续演进）
- **Provider 注册表**：支持通过 `~/.config/quotaguard/config.json` 切换 `provider: "volcengine" | "anthropic" | "openai"` 或同时展示多个订阅。
- **降级与缓存**：为网络抖动/API 限流增加本地短缓存（如 30s TTL），避免多个 Agent 窗口同时打开时重复请求上游接口。

---

## 六、 实施记录（2026-12-28）

按 Phase 0 → Phase 5 完成首版交付，`npm test` 全部通过（无网络 / 无 arkcli 依赖，使用 mock fixture）：

| Phase | 状态 | 产物 |
| :--- | :--- | :--- |
| Phase 0 仓库初始化 | ✅ | `git init -b main`、`origin`→ GitHub、`.gitignore`、`LICENSE`（MIT）、`README.md` |
| Phase 1 Core + Volcengine Provider | ✅ | `src/core/{schema,policy,handover}.js`、`src/providers/{interface,volcengine}.js`、`src/cli.js`、`bin/qg.js`、`test/{policy,volcengine,cli}.test.js` |
| Phase 2 Pi 适配器 | ✅ | `adapters/pi/quotaguard.ts`（调用 `qg check --format json`，保留 4 事件 + 8s 节流 + 60s 定时 + `/qg`） |
| Phase 3 Claude Code / Codex 适配 | ✅ | `adapters/claude/statusline.sh`、`adapters/claude/hooks/qg-gate.cjs`、`rules-snippet.md`、`adapters/codex/{agents-snippet.md,qg-check.sh}`、`test/adapters.test.js` |
| Phase 4 统一安装脚本 | ✅ | `scripts/install.sh`（自动检测 / `--target` / `--symlink` / `--project` / `--with-rules` / `--merge-settings` / `--uninstall`）、`test/install.test.js` |
| Phase 5 多订阅扩展 | ✅（部分） | `src/core/config.js`（`~/.config/quotaguard/config.json`）、`src/core/cache.js`（30s TTL 缓存，`QG_CACHE_TTL` 可关）、`qg config` 命令、`test/config-cache.test.js`；新 Provider 通过 `registerProvider()` 扩展 |

说明：
- 语言选型采用**零依赖 ESM JavaScript（Node 20+）**，无需构建步骤（符合计划中「单一零依赖脚本构建」选项）。
- 自适应护栏默认 `buffer=8`；在默认阈值 75/85 下它不会单独触发（5h 已在 soft 区间），仅在自定义阈值（如 `QG_SOFT=80 QG_HARD=85`）或缓冲调大时生效——与 `passwdCask/docs/AGENT_RULES.md:39` 语义一致。
- 未完成（后续）：计划中的 Provider（claude-code-subscription / codex-subscription / google-ai-subscription，详见 `docs/PROVIDERS.md`）实现、同步发布到 npm。

### 补充变更（按限制展示 + 每窗口阈值可配置 0=不限制）

- **只展示有限制的窗口**：`PolicyResult` 新增 `activeWindows` / `unlimited`；状态行只拼接「快照中存在且 soft/hard 非全 0」的窗口（`5h` / `wk` / `mo`）。
- **0 = 不限制**：每个窗口 soft/hard 独立配置，`0` 关闭该级别；两级别均为 0 则窗口整体关闭（不判定、不展示）。
  env：`QG_SOFT/QG_HARD`、`QG_WEEKLY_SOFT/QG_WEEKLY_HARD`、`QG_MONTHLY_SOFT/QG_MONTHLY_HARD`（兼容 `AFP_*`），也可写入 `config.json` 的 `thresholds`（env 优先）。monthly 默认 `0/0`。
- **无配额环境不显示**：Volcengine Provider 对合法 JSON 但无 agent-plan personal 项返回空快照（不再视为解析错误）；`qg check --format line` 无输出且 exit 0；Pi 扩展 `setStatus(undefined)` 隐藏、Claude statusline 输出空串、Codex 包装脚本静默退出 0；查询失败仍保留 `QG ?` 降级。
- 测试更新：新增 no-quota 快照、0 阈值关闭窗口、monthly 启用判定、适配器隐藏行为用例，`npm test` 57/57 通过。

### 补充变更（month 阈值配置文档与别名）

- README「阈值与退出码」表增加 monthly 列与退出码判定说明（任一已启用窗口 hard→3 / soft→2 / 无限制→0）。
- monthly 阈值 env 支持 `QG_MONTHLY_SOFT/QG_MONTHLY_HARD` 及别名 `QG_MONTH_SOFT/QG_MONTH_HARD`（兼容 `AFP_*`）；config.json 的 `thresholds` 支持键名 `monthly` 或 `month`。
- 模板与 Claude/Codex 规则片段同步 monthly 配置说明；测试补充别名用例，`npm test` 57/57 通过。

### 补充变更（支持通过 GitHub 仓库直接安装）

- `scripts/install.sh` 新增远程 bootstrap：当脚本脱离仓库单独运行（如 `curl -fsSL .../scripts/install.sh | bash`）时，
  自动将仓库拉取到 `${QG_HOME:-~/.local/share/quotaguard}`（优先 `git clone --depth 1`，无 git 或 `QG_PREFER_TARBALL=1` 时用 GitHub archive tar.gz），
  再执行安装；支持 `QG_REF` / `QG_REPO_URL` / `QG_TARBALL_URL` / `QG_HOME` 覆盖（支持镜像与离线包）。
- 其他安装方式：`git clone` 后执行 `./scripts/install.sh`；`npm install -g github:vince6799/quotaguard`（已验证 `npm pack` 产物可全局安装并运行 `qg`）；`npx -y github:vince6799/quotaguard check`。
- 测试新增 bootstrap clone 与 tarball 回退路径用例，`npm test` 59/59 通过；真实 `git clone https://github.com/vince6799/quotaguard.git` 验证可运行 `qg --version`。

### 补充变更（不覆盖原有状态栏，仅追加）

- Claude Code `--merge-settings`：检测到已有 `statusLine` 时不再覆盖，改为生成 `quotaguard-statusline.sh` 包装脚本，
  保留原有命令输出并将 `QG ...` 作为新行追加（无限制时不追加）；已由 quotaguard 包装时幂等；原有命令不修改；卸载时一并清理 wrapper。
- Pi 扩展使用独立状态键 `qg`，不改动其他扩展状态栏；Codex 仅追加带标记规则片段。
- 测试新增「已有 statusLine 保留并追加」及幂等用例，`npm test` 60/60 通过。

### 补充变更（重复安装仅更新，不重复追加）

- Claude Code 包装逻辑改为保存原始命令到 `quotaguard-statusline.orig`，`quotaguard-statusline.sh` 运行时读取该文件并追加单行 QG；
  重复安装通过标记（`quotaguard-statusline-wrapper` / `quotaguard-statusline-direct`）识别并**只更新 wrapper/配置**，不重复追加、不嵌套包装；即使旧路径的 direct/wrapper 也能识别。
- `--uninstall`：自动恢复 `settings.json` 中原有 `statusLine`（从 `.orig`），清理本工具 hook 项与 wrapper/orig 文件，保留用户其他 hook（先备份 `.bak`）。
- 测试补充「连续 3 次安装后状态栏仍为 1 行原信息 + 1 行 QG」、「卸载恢复原有 statusLine 且保留用户 hook」，`npm test` 60/60 通过。

### 补充变更（按实际模型/Provider 获取配额 + limits 上限覆盖）

- **实际模型上下文**：新增 `src/core/model-context.js`，从 CLI/env（`QG_MODEL_PROVIDER/QG_MODEL/QG_MODEL_API_KEY/QG_MODEL_BASE_URL`）、Pi（`PI_PROVIDER/PI_MODEL` + `~/.pi/agent/models.json`）与 `config.json.models` 解析当前模型使用的 provider 与 API Key；与 `~/.arkcli/config.yaml` 中 profile 的 `api_key`/`available_api_keys` 匹配，匹配到则用 `arkcli usage plan --profile <name>` 查询该订阅（缓存 key 也按 profile 隔离）。
- **避免错误订阅**：实际模型 Provider 的 Key 匹配不到任何 arkcli profile 且未配置映射时，`qg check` 报错（exit 1）并隐藏状态栏，不再用默认 profile 的额度（此前会把 small: 2000 的 99% 显示成 medium/1w 模型的额度）；可在 `models` 映射中指定 `profile` 或 `allowDefault: true`。
- **Pi 适配器**：刷新时传入 `ctx.model.provider/id`（及 provider auth 的 apiKey/baseUrl），并监听 `model_select` 切换模型后立即重新解析。
- **limits 上限覆盖**：新增 `src/core/limits.js`，支持 `config.json.limits` / `models.<provider>.limits` 与 env `QG_5H_TOTAL/QG_WEEKLY_TOTAL/QG_MONTHLY_TOTAL`（别名 `QG_*_LIMIT`），按 `used/新 total` 重算 percent（如 1740/10000=17.4%）；`qg config` 展示 limits 与 modelContext（含 unmatched 状态）。
- 测试新增 `test/model-context.test.js`（profile 匹配、unmatched、映射、limits 重算、含 profile 参数、CLI 集成），`npm test` 68/68 通过。

### 补充变更（qg update / --update 更新机制）

- install.sh 安装成功后写入 `~/.config/quotaguard/install.json`（targets/mode/scope/projectDir/binDir/withRules/mergeSettings），卸载时删除。
- `qg update [--check]`（`src/core/update.js`）：对 git 仓库执行 `git pull --ff-only`（`--check` 只 fetch 并报告落后 commit 数），随后按安装记录自动重装适配器（copy 模式文件同步更新、wrapper 幂等、symlink 自动生效）；非 git 安装（npm）给出重新安装命令提示。
- install.sh 新增 `--update`：拉取最新 main 并用相同参数重跑安装；GitHub curl 管道安装每次重跑本就会 fetch 最新并重装。
- 测试新增 `test/update.test.js`（state 写入、按记录重装、无记录提示），`npm test` 71/71 通过。

### 修复（Pi 适配器失败后仍显示旧配额）

- Pi 适配器在查询失败/解析失败/异常时清空 `latest`（此前保留上次成功结果，导致模型匹配失败后仍显示旧订阅的 `QG 5h 99% (1992/2000)`）；`model_select` 时先清空旧模型显示再强制刷新。

### 补充变更（无匹配 Key 自动启动 SSO）

- Pi 适配器检测到 `未匹配到任何 arkcli profile` 时自动启动火山 SSO 两段式：Phase 1 `arkcli auth login volc-sso --no-browser`（输出 authorize_url 后退出），通过 widget/notify 展示 URL，`ctx.ui.input` 收集 base64 授权码，Phase 2 `arkcli auth login --no-browser --code <code>` 完成登录并自动重新查询配额；每个 provider/model 每会话只尝试一次（`QG_AUTO_SSO=0` 可关闭），`model_select` 时重置。
- 实测：完成 medium 账号（`2136897171`）SSO 后，arkcli profile `agent-plan_cn-beijing_personal` 为 `plan_tier: medium`，key 末尾 `d022` 与 Pi provider `agent-plan-mid` 匹配，`qg check --format line` → `QG 5h 33% (3312/10000) · wk 9%`，exit 0。

### 补充变更（monthly 默认启用，soft 98.5% / hard 99%）

- monthly 窗口默认阈值从 `0/0（关闭）` 调整为 `soft 98.5% / hard 99%`，默认展示 `mo X%` 并参与退出码判定（0=ok/2=soft/3=hard）；仍可通过 `QG_MONTHLY_SOFT/QG_MONTHLY_HARD`（或别名 `QG_MONTH_SOFT/QG_MONTH_HARD`、config `thresholds.monthly`/`month`）覆盖，设为 `0/0` 关闭该窗口。
- 同步更新 README、AGENT_RULES 模板、Claude/Codex 规则片段、CLI help 示例与测试（新增 98.7%→soft、99.2%→hard 边界用例）；`npm test` 71/71 通过。

### 补充变更（阈值配置命令 qg thresholds）

- 新增 `qg thresholds` 子命令：
  - `qg thresholds [--format json]`：展示生效阈值（env > config > 默认）与配置路径，并提示 env 覆盖。
  - `qg thresholds set <win> <soft> <hard> [...]`：窗口别名 `5h|fiveHour`、`weekly|wk|week`、`monthly|mo|month`，支持一次多组；校验非负数字；`0` 表示不限制（soft/hard 均 0 关闭该窗口）；写入 `config.json` 的 `thresholds` 并保留其他字段；env 覆盖时 stderr 警告。
  - `qg thresholds reset [win ...]`：按窗口或全部恢复默认（5h 75/85、weekly 88/95、monthly 98.5/99）。
- `src/core/config.js` 增加 `readRawConfig` / `writeRawConfig` / `updateConfig`（无损保留未知字段）。
- 测试新增 `test/thresholds.test.js`（设置/别名/0 关闭/show/env 覆盖警告/非法参数/reset/保留字段），`npm test` 75/75 通过。

### 路线图（后续 Provider：Claude / Codex / Google AI 订阅）

- 目标：在同一 `QuotaSnapshot` + Policy 引擎 + Agent 适配器上支持更多订阅，通过 `registerProvider({ id, label, query({env, profile}) })` 插拔（详见 `docs/PROVIDERS.md`）。
- 计划 Provider：
  - `claude-code-subscription`（仅 Claude Code Pro / Max 订阅，不含 Anthropic API 计费或 claude.ai 网页版）：5h session + weekly 窗口；数据源候选：Claude Code 本地用量/限流元数据或认证后的账号用量接口。
  - `codex-subscription`（OpenAI Codex / ChatGPT Plus/Pro）：5h + weekly rate limits；数据源候选：Codex 本地会话 rate_limits 快照或账号用量接口。
  - `google-ai-subscription`（Google AI / Gemini 订阅）：配额窗口可能为 daily/per-model，需要映射到 5h/weekly/monthly 或扩展窗口定义；数据源候选：Gemini CLI / Code Assist 认证与配额接口。限制：Google AI 订阅目前不支持接入其他 agent（仅 Google AI Ultra plan 例外），其他 plan 应 fail-closed，不得回退 API key 或 Vertex/ADC 计费配额。
- 实现要点：新增 `src/providers/<name>.js`，在 `src/providers/interface.js` 注册别名；扩展 `src/core/model-context.js` 将当前 Pi/CLI 模型 provider（anthropic/openai/google）映射到对应账号/凭据；加 mock fixture 与单测；同步 `qg providers`、README、PLAN。
- 多订阅同时展示仍属 Phase 5 的独立演进；当前缓存按 provider/profile 隔离，策略评估可复用。

### 补充变更（omp 适配、Provider 识别与 SSO 交互）

- **omp（Oh My Pi）适配**：`scripts/install.sh` 新增 `omp` 目标/自动探测/项目级/卸载，尊重 `PI_CONFIG_DIR`、`OMP_PROFILE`/`PI_PROFILE`、`PI_CODING_AGENT_DIR`；新增 `adapters/omp/quotaguard.ts`（Pi 兼容扩展 API，`/qg`、`/qg-sso`、footer 状态；omp 无 `model_select` 事件，改为在刷新触发时检测模型变化；认证解析优先 omp registry 的 `getApiKeyForProvider`/`getProviderCredential...`/`getProviderBaseUrl`，回退 `models.yml`）；`src/core/model-context.js` 支持解析 omp `models.yml`/`models.yaml`/`models.json`（`providers.<id>.apiKey` 环境变量引用与 `baseUrl`）。
- **Provider/订阅识别**：新增 `src/core/credential-detect.js`，按运行时模型上下文 + baseUrl host/path + 本地凭据存储（arkcli、Claude Code、Codex、Gemini/gcloud ADC）分层检测，`qg config` 输出 `detectedProvider` 行/JSON 字段；文档见 `docs/PROVIDERS.md`（含路线图：Claude Code / Codex / Google AI 订阅计划）。
- **SSO 交互**：链接提示包含当前 provider/model；`QG_AUTO_SSO=0` 手动 copy、`=1` 自动打开浏览器（失败回退手动 copy）、`=auto`（默认/未设置）认证时弹出两个选项（1 自动/2 手动），无选择器或被取消时回退输入 `1`/`2`；新增 `/qg-sso` 重新登录命令；SSO 失败/未粘贴授权码后下次刷新可重新触发；Pi/omp 均通过 `env KEY=VALUE` 包装（`pi.exec` 不支持 `env` 选项）。
- **输出语言/文档/Pages**：所有 CLI/脚本/适配器/模板输出改为英文；README 提供英文（`README.md`）与简体中文（`README.zh-CN.md`）；GitHub Pages 中英文（`docs/index.html`、`docs/zh-CN/index.html`，`peaceiris/actions-gh-pages` 发布到 `gh-pages` 分支，需在仓库 Settings → Pages 选择 `gh-pages` / root）。
- 测试：`npm test` 93/93 通过（新增 omp 安装/模型解析、credential-detect、SSO 模式相关用例）。

### 补充变更（Claude Code Ark 状态与配置位置）

- `src/core/model-context.js` 支持 Claude Code 的 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL`：Ark 地址或 `ark-` Key → 匹配 arkcli profile 查询；非 Ark 网关（公司代理 JWT / 普通 API）→ `arkRelevant=false`，CLI 返回空快照（exit 0 无输出、不显示、不触发 SSO/报错）。
- 文档补充 Claude Code 配置文件位置（`CLAUDE_CONFIG_DIR`、项目 `.claude/settings.json`、`--settings <file>`、managed settings）与 qg 配置覆盖（`QG_CONFIG` / `QG_BIN`）以及 Ark `settings` 示例。
- 测试新增 Claude env 识别、非 Ark 网关隐藏用例（`test/model-context.test.js` 10/10）。

### 补充变更（可指定/修改 Claude Code 配置目录）

- `scripts/install.sh` 新增 `--claude-dir <dir>`（及 `--claude-dir=<dir>`、env `QG_CLAUDE_DIR`）：优先级 `--claude-dir` > `QG_CLAUDE_DIR` > `CLAUDE_CONFIG_DIR` > `~/.claude`（project 模式默认 `$PWD/.claude`）；相对路径会按当前目录规范化；状态栏/包装脚本/hooks/settings 均写入该目录；`install.json` 记录 `claudeDir`。
- `qg update` 自动复用记录的 `claudeDir`；新增 `qg update --claude-dir <dir>` 修改目录并重新安装（同步更新 `install.json`）。
- 测试新增 `test/update.test.js` 用例（自定义目录、`QG_CLAUDE_DIR`、`qg update` 复用、`qg update --claude-dir` 迁移），全套 `npm test` 通过。

### 补充变更（Claude Code QG ? / Ark 识别 / 自动 SSO）

- `adapters/claude/statusline.sh`：增强 qg/node 解析兜底（`QG_BIN`、PATH、`~/.local/bin/qg`、`/usr/local/bin/qg`、`/opt/homebrew/bin/qg`、repo-relative；node 走 PATH/`QG_NODE`/`NVM_BIN`/`~/.nvm/versions/node/*/bin/node` 等）；读取 Claude stdin JSON 提取 `model.id` 传入 `QG_MODEL`；查询失败仍降级 `QG ?`，无限制/非 Ark 返回空。
- 包装脚本（`install.sh` 生成）修正：一次捕获 stdin 存临时文件并同时喂给原 statusline（claude-hud）与 qg statusline，避免原命令消费 stdin 后 qg 拿不到 session JSON。
- `src/core/claude-settings.js`：读取 `${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json` 及项目 `.claude/settings{,.local}.json` 的 `env`；`model-context.js` 在进程 env 缺失 `ANTHROPIC_*` 时回退读取（进程 env 优先）；`config.js` 的 `QG_CONFIG` 也可从 Claude settings env 回退。
- `qg sso [--format json]` / `qg sso --code <code>`（`src/core/sso.js`）：封装火山 SSO 两段式；Claude `qg-gate.cjs` 在未匹配 profile 时自动启动 SSO 并输出授权 URL（缓存 8 分钟不重复提示）；`qg-gate.cjs` 亦增强 qg 路径/node 兜底。
- 测试新增 `test/sso.test.js`、Claude settings env 回退、statusline 无 PATH 兜底、hook 自动 SSO 提示用例；`npm test` 103/103 通过。

### 补充变更（Codex 自定义 MCP 状态栏）

- 新增 `adapters/codex/qg-statusline.py`：Codex TUI 自定义 statusline MCP provider（URI `ui://qg-statusline/footer`，工具 `statusline`，title `quotaguard quota`），实现 initialize/ping/tools/list/tools/call/resources/list/resources/read；从 `com.openai/codex-statusline-state` 取当前 thread 的 provider/model/cwd，读取 `$CODEX_HOME/config.toml` 的 `model_providers.<provider>` 解析 base_url / experimental_bearer_token / env_key 传给 `qg check --format json`，渲染 row/text UI（soft 黄、hard 红、ok status-limit；无限制/非 Ark 输出 null 清空；失败显示 `QG ?`）。
- `scripts/install.sh`：codex 目标安装 `qg-statusline.py` 并自动执行 `codex mcp add qg-statusline -- python3 -u $CODEX_DIR/qg-statusline.py`（可用 `QG_SKIP_CODEX_MCP=1` 跳过）；卸载时清理文件并 `codex mcp remove`；README 增加 `/statusline` 选择说明与 `[tui] status_line_provider` 配置示例。
- `src/core/model-context.js`：显式 provider（如 Codex `arkcli-agent-plan-med` / `rdsec`）也按 baseUrl/key 判断 `arkRelevant`，非 Ark 网关隐藏；测试新增 `test/codex-statusline.test.js`（协议、env 传递、渲染颜色/清空/失败），`npm test` 106/106 通过。
