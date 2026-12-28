# quotaguard

AI 订阅配额守卫（Quota Guard）：统一查看 Agent Plan 等订阅的多窗口配额（如 5h / weekly / monthly），
在达到 soft / hard 阈值时向 Claude Code、Codex、Pi 等 Agent 注入停工交接约束。

- 仓库：<https://github.com/vince6799/quotaguard>
- 默认 CLI：`qg`（零依赖，Node.js 20+）
- 当前 Provider：`volcengine-agent-plan`（封装 `arkcli usage plan --product agent-plan --format json`），架构预留多订阅扩展
- 状态栏示例：`QG 5h 24% · wk 91% [soft]`

详细设计与分阶段计划见 `docs/PLAN.md`。

## 快速开始

### 方式一：直接从 GitHub 安装（无需先 clone）

```bash
# 单行安装：自动把仓库拉取到 ~/.local/share/quotaguard 并安装 CLI + Agent 适配器
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash

# 带参数（如指定目标 Agent / 软链接 / 项目级）
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh \
  | bash -s -- --target pi,claude --symlink
```

可用 env 覆盖：`QG_HOME`（默认 `~/.local/share/quotaguard`）、`QG_REF`（默认 `main`）、
`QG_REPO_URL`（git 地址）、`QG_TARBALL_URL`（tar.gz 地址）、`QG_PREFER_TARBALL=1`（强制 tarball 下载）。

### 方式二：git clone / npm 安装

```bash
git clone https://github.com/vince6799/quotaguard.git
cd quotaguard && ./scripts/install.sh

# 或通过 npm 从 GitHub 全局安装 qg CLI（仅 CLI；随后执行一次安装器安装适配器并写入安装记录）
npm install -g github:vince6799/quotaguard
bash "$(npm root -g)/quotaguard/scripts/install.sh"
# 或直接运行（不安装）
npx -y github:vince6799/quotaguard check
```

### 使用

```bash
# 安装（自动检测已安装的 Agent；默认 copy、global 作用域）
./scripts/install.sh

# 查看当前配额与判定
qg status
qg check            # exit 0=ok, 2=soft, 3=hard, 1=error

# 项目管理命令
qg providers
qg config           # 查看生效的 provider / 缓存 / 阈值配置
qg handover         # 生成/刷新 HANDOVER.md
qg init-rules       # 写入 AGENT_RULES.md / HANDOVER.md 模板

# 测试（无需联网 / arkcli）
npm test
```

## 阈值与退出码

| 级别 | 5h 窗口（默认） | weekly 窗口（默认） | monthly 窗口（默认） | 动作 |
| :--- | :--- | :--- | :--- | :--- |
| soft | ≥ 75% | ≥ 88% | ≥ 98.5% | 完成当前微任务到干净可提交状态，不再开新微任务 |
| hard | ≥ 85% | ≥ 95% | ≥ 99% | 立即停止，写 HANDOVER，结束本轮 |

- 环境变量覆盖（每个窗口的 soft / hard **独立**配置，**`0` 表示不限制**）：
  - 5h：`QG_SOFT` / `QG_HARD`
  - weekly：`QG_WEEKLY_SOFT` / `QG_WEEKLY_HARD`
  - monthly：`QG_MONTHLY_SOFT` / `QG_MONTHLY_HARD`（别名 `QG_MONTH_SOFT` / `QG_MONTH_HARD`；默认 `98.5/99`，设为 `0/0` 可关闭）
  - 兼容旧 `AFP_*` 变量名
- 自适应护栏：`QG_BUFFER`（默认 `8`），当前 5h 百分比 + 缓冲 ≥ hard 时判定为 soft
- **按限制展示**：只有「快照里存在且配置了非 0 阈值」的窗口才会出现在状态栏（5h / wk / mo）；
  如果全部窗口都无限制，或当前账号没有配额限制（普通 API / 无 quota 订阅）→ **不显示任何状态**（`qg check` 退出码 0、无输出）
- 退出码：`0 = ok`、`2 = soft`、`3 = hard`、`1 = error`
  - 任一已启用窗口（5h / weekly / monthly）达到 hard → `3`；任一达到 soft（且未 hard）→ `2`；均未触发或无限制 → `0`
- 缓存：上游查询结果默认缓存 30s（配置文件 `cacheTtlSeconds` 或 `QG_CACHE_TTL` 秒覆盖，`0` 关闭）

## 配置

`~/.config/quotaguard/config.json`（或 `QG_CONFIG` 指定路径）：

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
    "agent-plan-mid": { "profile": "agent-plan-medium", "limits": { "fiveHour": { "total": 10000 } } }
  }
}
```

- `thresholds` 中 `0` 表示不限制（该窗口不判定也不展示）；env 优先于配置文件
- `limits` 覆盖 Provider 返回的窗口总上限（如实际订阅 1w AFP 而 arkcli 返回 2000），会按 `used / 新 total` 重算百分比；env：`QG_5H_TOTAL` / `QG_WEEKLY_TOTAL` / `QG_MONTHLY_TOTAL`（别名 `QG_*_LIMIT`）
- **按实际模型/Provider 解析配额来源**：qg 会读取 Pi 的 `models.json`（或 env `QG_MODEL_PROVIDER` / `QG_MODEL` / `QG_MODEL_API_KEY`）找到当前模型实际使用的 API Key，并与 `~/.arkcli/config.yaml` 中 profile 的 `api_key`/`available_api_keys` 匹配，使用对应 `arkcli usage plan --profile <name>`；匹配不到时不会误用默认 profile 的额度（报错并隐藏状态栏），可在 `models` 中指定 `profile`（或 `allowDefault: true`）。Pi 适配器会在 `model_select`（切换模型）时自动刷新。
- monthly 默认启用 `98.5/99`；如需关闭可设为 `{ "soft": 0, "hard": 0 }`（也可使用键名 `month`）
- Provider 可用：`volcengine-agent-plan`（别名 `volcengine`）；新 Provider 可调用 `registerProvider()` 扩展
- 优先级：env `QG_PROVIDER` > 配置文件 `provider` > 默认 `volcengine-agent-plan`
- `qg config` 可查看当前生效配置

## 目录结构

```text
src/cli.js                # qg CLI: status | check | handover | providers | config | init-rules
src/core/schema.js        # 数据结构
src/core/policy.js        # 阈值判定 / 自适应护栏 / 退出码
src/core/handover.js      # HANDOVER.md 模板与状态摘要
src/core/config.js        # 配置文件读取
src/core/cache.js         # 上游查询短缓存
src/providers/interface.js# Provider 接口与注册表
src/providers/volcengine.js
adapters/pi/quotaguard.ts # Pi footer 扩展
adapters/claude/          # statusline.sh + hooks/qg-gate.cjs + rules-snippet.md
adapters/codex/           # agents-snippet.md + qg-check.sh
templates/                # AGENT_RULES.md / HANDOVER.md 模板
scripts/install.sh        # 跨 Agent 安装/卸载
test/                     # 单元测试与 mock 数据
```

## 开发规则

开发协作规则见 `templates/AGENT_RULES.md`（`qg init-rules` 可注入当前仓库）。

## License

MIT

## 阈值配置命令

```bash
qg thresholds                                  # 查看当前生效阈值（env 优先于配置文件）
qg thresholds --format json                    # 机器可读输出

# 设置 soft / hard（窗口别名：5h | weekly/wk | monthly/mo）
qg thresholds set 5h 70 80                     # 5h soft=70% hard=80%
qg thresholds set wk 85 92 mo 98.5 99          # 可一次设置多个窗口
qg thresholds set mo 0 0                       # 0/0 表示不限制/关闭该窗口展示
qg thresholds set 5h 65 75                     # 0 表示某一级别不限制 (如 soft 0 hard 80)

qg thresholds reset                            # 恢复全部默认（5h 75/85、weekly 88/95、monthly 98.5/99）
qg thresholds reset mo                         # 仅重置某个窗口为默认
```

- 写入 `~/.config/quotaguard/config.json` 的 `thresholds`（保留 provider/cacheTtlSeconds/limits/models 等其他字段）
- 写入时会提示当前覆盖该窗口的 `QG_*` / `AFP_*` env 变量（env 优先于配置文件）
- `qg config` 也会展示当前生效阈值与 `limits`/模型上下文

## 更新

安装过 quotaguard 后，可通过以下方式更新（更新代码 + 重新安装适配器）：

```bash
# 推荐：适用于通过 GitHub 安装（curl bootstrap / git clone 到 ~/.local/share/quotaguard）
qg update              # git pull 最新 main，并按上次安装记录重新安装适配器
qg update --check      # 只检查有多少个新 commit

# 或者直接重跑 GitHub 安装命令（会拉取最新 main 并重新安装/更新文件）
curl -fsSL https://raw.githubusercontent.com/vince6799/quotaguard/main/scripts/install.sh | bash

# 本地 git clone 安装：
cd quotaguard && ./scripts/install.sh --update     # 拉取最新并沿用本次参数重装
# 或 git pull && ./scripts/install.sh

# npm 全局安装：
npm install -g github:vince6799/quotaguard
```

- 安装时会把参数记录到 `~/.config/quotaguard/install.json`（targets/mode/scope/projectDir/binDir/withRules/mergeSettings），`qg update` 据此自动重新安装。
- npm 全局安装（`npm install -g github:vince6799/quotaguard`）只安装 qg CLI；需执行一次 `bash "$(npm root -g)/quotaguard/scripts/install.sh"` 安装适配器并写入安装记录，之后 `qg update` 会自动通过 npm 更新并重装适配器。`qg update` 在 npm 全局安装且未找到安装记录时会提示重新运行安装命令。
  （不在 package.json 里提供 `postinstall`：npm 10 安装 git 依赖时会先在临时 clone 里执行一次 npm 并触发全局重装，导致 `uv_cwd` 报错与安装失败。）
- 适配器按 `--symlink` 安装时随仓库更新自动生效；`--copy` 模式由 `qg update`/重跑安装命令重新复制。
- 状态栏包装脚本重复安装只更新，不会重复追加 QG 行；卸载 `./scripts/install.sh --uninstall` 会清理安装记录。

## 卸载

分两步执行（卸载适配器 + 卸载 CLI 包）：

```bash
# 1. 卸载适配器：删除 pi/claude/codex 适配器、恢复 Claude 原有 statusLine、
#    移除 QG hook、清理 ~/.config/quotaguard/install.json 与托管的 ~/.local/bin/qg 符号链接
./scripts/install.sh --uninstall

# 全局安装（curl bootstrap / npm 全局包）可直接用仓库内脚本路径：
bash ~/.local/share/quotaguard/scripts/install.sh --uninstall             # curl bootstrap 安装
bash "$(npm root -g)/quotaguard/scripts/install.sh" --uninstall           # npm 全局安装

# 明确指定目标（默认自动探测 pi/claude/codex）：
./scripts/install.sh --uninstall --target pi,claude,codex

# 若当初是项目级安装，请在对应项目目录执行并加 --project：
./scripts/install.sh --uninstall --project --target pi,claude,codex

# 2. 卸载 CLI：
npm uninstall -g quotaguard                  # npm 全局安装
# 或（curl bootstrap / 手动 clone）：删除对应仓库目录与 ~/.local/bin/qg
rm -rf ~/.local/share/quotaguard            # curl bootstrap 默认目录
```

- 可选清理：`rm -rf ~/.config/quotaguard`（配置/阈值/安装记录）、`~/.claude/settings.json.bak` 备份文件。
- Claude Code 卸载后自动恢复原有 `statusLine`（来自 `quotaguard-statusline.orig`），其他 hooks 保留。
- Pi 中执行 `/reload` 使扩展卸载生效。
- 只卸载 CLI 保留适配器：跳过第 2 步（注意适配器会因缺少 `qg` 而查询失败）；只卸载适配器保留 CLI：只做第 1 步。

## 状态栏共存说明

- **Claude Code**：安装（`--merge-settings`）不会覆盖你已有的 `statusLine`。
  若检测到已有 statusLine，会把它保存到 `quotaguard-statusline.orig` 并生成 `quotaguard-statusline.sh` 包装脚本：
  每次显示时先输出原有状态栏内容，再把 `QG ...` 作为**新的一行追加**（无配额限制时不追加）。
  **重复安装只是更新 wrapper，不会重复追加 QG 行**；卸载时自动恢复原有 `statusLine` 命令并清理 wrapper/orig 与 QG hook（保留其他 hook）。同时写入 `settings.json.bak`。
- **Pi**：扩展使用独立的 `qg` 状态键（`ctx.ui.setStatus("qg", ...)`），不会改动其他扩展的状态栏项；
  无配额限制时清除自己的状态项。
- **Codex**：包装脚本/规则片段独立，不修改 AGENTS.md 里已有规则（`--with-rules` 仅追加带标记的片段）。
