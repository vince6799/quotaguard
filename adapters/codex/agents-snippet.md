# quotaguard 规则片段（Codex · 供 AGENTS.md 引用）

<!-- quotaguard-rules -->
会话启动与每完成一个微任务后运行 `qg check`（或项目包装脚本 `./.codex/qg-check.sh`；exit 0=ok / 2=soft / 3=hard / 1=error）：

- 默认阈值：5h 75%/85%、weekly 88%/95%、monthly 不限制（`0`，可用 `QG_MONTHLY_SOFT/QG_MONTHLY_HARD` 或 `QG_MONTH_SOFT/QG_MONTH_HARD` 启用，配置文件中 `thresholds.monthly`/`month`）；`0` 表示不限制。
- **soft**（5h ≥ 75% 或 weekly ≥ 88% 或已启用的 monthly 达到其 soft，含自适应护栏 5h+8% ≥ hard）：把**当前**微任务做到干净可提交状态，**不再开新微任务**；刷新 `docs/HANDOVER.md`；结束本轮回复。
- **hard**（5h ≥ 85% 或 weekly ≥ 95% 或已启用的 monthly 达到其 hard）：**立即停止**；不开始/不继续新工作；写 `docs/HANDOVER.md` → commit+push → 结束本轮回复。
- **查询失败**：重试 1 次；仍失败则标注「配额未知」，继续当前微任务但不开新 Epic；连续 2 次失败则每个微任务后更新交接并暂停。
- 阈值可按窗口单独配置（5h/weekly/monthly），`0` 表示不限制；仅有限制的窗口会显示，全部无限制或无配额时不显示状态。
- 状态栏/单行提示使用 `qg status --format line`（仅提示），**停工判定以 `qg check` 退出码为准**。
- 交接文档必须包含：配额快照（5h/weekly 百分比与 reset_at）、本轮完成（微任务 ID + commit）、git 状态、下一个微任务（ID + 验收命令 + 第一步文件）、进行中、未决问题、环境备注；新内容在上，保留最近 3 次。
- 完整规则见 `docs/AGENT_RULES.md`。
