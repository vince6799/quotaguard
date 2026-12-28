# quotaguard

AI 订阅配额守卫（Quota Guard）：统一查看 Agent Plan 等订阅的多窗口配额（如 5h / weekly / monthly），
在达到 soft / hard 阈值时向 Claude Code、Codex、Pi 等 Agent 注入停工交接约束。

- 仓库：<https://github.com/vince6799/quotaguard>
- 默认 CLI：`qg`（零依赖，Node.js 20+）
- 当前 Provider：`volcengine-agent-plan`（封装 `arkcli usage plan --product agent-plan --format json`），架构预留多订阅扩展
- 状态栏示例：`QG 5h 24% · wk 91% [soft]`

详细设计与分阶段计划见 `docs/PLAN.md`。

## 快速开始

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

| 级别 | 5h 窗口 | weekly 窗口 | 动作 |
| :--- | :--- | :--- | :--- |
| soft | ≥ 75% | ≥ 88% | 完成当前微任务到干净可提交状态，不再开新微任务 |
| hard | ≥ 85% | ≥ 95% | 立即停止，写 HANDOVER，结束本轮 |

- 环境变量覆盖：`QG_SOFT` / `QG_HARD` / `QG_WEEKLY_SOFT` / `QG_WEEKLY_HARD`（兼容旧 `AFP_*` 变量名）
- 自适应护栏：`QG_BUFFER`（默认 `8`），当前 5h 百分比 + 缓冲 ≥ hard 时判定为 soft
- 退出码：`0 = ok`、`2 = soft`、`3 = hard`、`1 = error`
- 缓存：上游查询结果默认缓存 30s（配置文件 `cacheTtlSeconds` 或 `QG_CACHE_TTL` 秒覆盖，`0` 关闭）

## 配置

`~/.config/quotaguard/config.json`（或 `QG_CONFIG` 指定路径）：

```json
{
  "provider": "volcengine",
  "cacheTtlSeconds": 30
}
```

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
