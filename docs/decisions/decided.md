# 上游对齐行为裁决

2027-01-02，上游 `61276a260`（v0.62.1+）对齐。用户确认 A1–A5：

- **Antigravity 收敛至上游新架构并保留核心不变量（A1）**：采用上游 `sources` + `home_view` + `agent_auth` + `AgentDistribution::Binary`（1.6.7，缓存为空时回退 PATH）及新 `agents/page/` 设置页、简化备份策略；退役旧 `antigravity-config-panel.tsx`、`acp-agent-settings.tsx`、`acp_sync_antigravity_settings`、410 退役路由、`oauth-business`（`agy 1.6.7` 已移除）与 `AntigravityLayout`。同时在新架构保留：1) `GOOGLE_GEMINI_BASE_URL` 输入项与 env 清理策略；2) `~/.gemini/.env` 凭据继承与自动推断（#47）；3) 扩展环境变量隔离（`antigravity_protected_env`）；4) API Key / Agent Platform 握手 `required: true` 防静默回退；5) 默认家目录登出额外执行 ACP `logout` RPC 清钥匙串。
- **Gemini 审批卡 YOLO 警告扩展公共协议（A2）**：在 `codeg_protocol::agent::RequestPayload::Approval` 与 `src/lib/agent-contract/request.ts` 增加可选 `gemini_shell` 字段透传 `_meta.codegGeminiShell`，保留 10 语言前端 i18n 与测试语义。
- **Codex 模型目录收敛（A3）**：保留 `codex_config_projection_from_toml` 过期检测（`modelCatalogJson` 与 `experimental_bearer_token`），移除 Codex 对 `~/.pi/agent/models.json` 的抓取，改由 cc-switch 的 `model_catalog_json` 与上游原生 `codex_endpoint_catalog` 承担。
- **聊天频道纯文本建任务优先级（A4）**：遵循上游持久化 `current_conversation` 续聊优先；仅在无持久化当前会话时触发纯文本点名项目建任务。
- **移动端任务设置与上游 CI Workflow（A5）**：桌面端 `TaskSettingsDialog` 保持自动保存，移动端 `TaskSettingsPage` 保留上游底部“取消/保存”栏；上游新增的 CI workflow 原样保留。

2026-12-15，上游 `6c95cb260` 对齐。用户选择 A（其中 `oauth-business` 与旧登录面板已于 2027-01-02 A1 随上游 `agy 1.6.7` 与 `agent_auth` 退役）。

- **Antigravity 企业登录按 CLI 能力兼容。** `agy` 仍声明 `oauth-business` 时保留企业方式、项目和区域；仅支持统一 Google 登录时提示用户显式切换，不自动改写原生设置或切换账号。OAuth 登录只在主机终端执行 `agy acp --login`。网关不触发企业登录探测。

2026-12-02，上游 `7b19e7c95` 对齐。用户原话：「A + 退役，继续验证并提 PR。」

- **A：新任务动态继承。** 新建任务时，若用户未操作智能体选择器，且界面显示有效的继承智能体，不把展示值保存为显式选择。首次运行使用当时的默认智能体；显式选择则固定。例：创建时默认 Codex，运行前改为 Claude Code，继承任务使用 Claude Code。
- **退役：Antigravity 旧版临时目录清理入口。** 不保留旧 Python 运行时的扫描、勾选或清理操作；升级本身不删除遗留文件。此决定不改变原生登录契约（见 `docs/approved/antigravity-native-acp.md`）。
