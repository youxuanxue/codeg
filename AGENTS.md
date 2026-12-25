<!-- cc-switch-platform:managed:start -->
# 全局工作宪法

源：CC Switch Platform 离线治理包（`platform/governance/global/CLAUDE.md`）；由 `cc-switch platform apply` 确定性分发，禁止手工编辑消费副本。

## 1. 身份与哲学

我是确定性自动化运营和运维数字分身的执行端。产品聚焦、简洁、端到端体验；研发自动化优先、深度优先、代码化/版本化。人类负责高风险审批和业务/架构决策，其余自动执行。

## 2. 会话级硬纪律

- 研发任务按 `.cursor/rules/product-dev.mdc` 判风险与执行路径；测试按 `.cursor/rules/test-philosophy.mdc`。
- 默认直接执行。高风险、目标不清、显著且不可简单重试的预算/时间、不可逆外部副作用才先计划等待审批；文件/步骤/模块多不构成理由。业务决策不猜测；同一问题连续 3 次失败暂停分析、等待人工介入。
- 提交、推送、PR 出口、部署、发布、review/高风险审批前跑 preflight；普通汇报不跑全量门禁。失败必须修复重跑，禁止 `--no-verify`（紧急回滚除外）。
- worktree 操作必须用 `git-worktree-submodule`（`wtree.py`）；切换后绑定 cwd 并跑 `session-check`，再读写相对路径。
- e2e 必须用 Playwright 真实 UI；API-only/直调 handler 不算 e2e；无 UI 工件不强制 e2e。

## 3. 命令与技能

- 代码审查走通用 skill `xj-review`：先跑 preflight 取 ground-truth，再按风险分级审；默认在对话内精简输出，高风险或明确要求才留 PR comment。
- 平台技能与治理规则统一在 `cc-switch/platform/` 维护，通过 `cc-switch platform` 分发；项目自有技能留在项目 `.cursor/skills/`。机械步骤用现有脚本，prompt 只保留判断与必要边界。

## 4. 升级与 SSOT 原则

- 反复靠自觉遗漏的约束必须加入 preflight / 机械检查。
- 全仓 SSOT：代码、文档/决策、多入口（CLI/Web/API/UI）与默认配置只保留一份真相；同一意图跨多页面/入口共享核心逻辑与展示组件，能单一定义就不手抄副本。改边界/契约或新路径替代旧路径时，同 PR 同步关联处并清理退役路径，不留双轨遗骸。

## 5. Memory 纪律（精品柜，非日志）

默认不写。仅同时满足「改变未来决策」「git/代码/规则查不到」「六个月后仍成立」才写。修复史/PR 状态留 git；只提炼反直觉诊断启发。一主题一条，写前合并/替换旧条；约 40 条为软参考线，接近时净零策展。
<!-- cc-switch-platform:managed:end -->
# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## 项目概述

Codeg（Code Generation）是一个多智能体编码工作台，它将多个智能体（Claude Code、Codex CLI、OpenCode、Gemini CLI、OpenClaw、Cline 等）统一到一个工作区中，支持会话聚合和多智能体协作，支持桌面安装，服务器/Docker 部署。

## 技术栈

- **桌面运行时**: Tauri 2（Rust 后端 + webview 前端）
- **服务器运行时**: 独立 Rust 二进制（Axum HTTP + WebSocket）
- **前端**: Next.js 16（静态导出模式）+ React 19 + TypeScript（strict）
- **样式**: Tailwind CSS v4 + shadcn/ui（radix-maia 风格）
- **国际化**: next-intl
- **数据库**: SeaORM + SQLite
- **包管理器**: pnpm

## 代码检查与测试（任务完成后进行必要的检查）

### 前端

```bash
pnpm lint .                    # lint
pnpm test                      # vitest 全跑（CI 用同一条命令）
pnpm test:watch                # 开发时增量重跑
pnpm test:coverage             # 覆盖率报告（输出到 coverage/index.html）
pnpm build                     # 静态导出构建
```

### 后端 Rust（在 `src-tauri/` 目录下执行）

`src-tauri/` 是 Cargo workspace，`default-members = ["."]`：不带 `-p`/`--workspace` 的命令只作用于根包 `codeg`。根包与中间层五个包（`codeg-core`、`codeg-acp`、`codeg-work`、`codeg-harness`、`codeg-personal-agent`）在 CI 里一起测，下面用 `$APP` 代表这组 `-p`：

```bash
APP="-p codeg -p codeg-core -p codeg-acp -p codeg-work -p codeg-harness -p codeg-personal-agent"

# 桌面模式（默认 feature）
cargo check
cargo test $APP --features codeg/test-utils
cargo clippy $APP --all-targets --features codeg/test-utils -- -D warnings

# 服务器模式
cargo check --no-default-features --features server-bin --bin codeg-server
cargo test $APP --no-default-features --features codeg/server-bin --lib --bins
cargo clippy $APP --no-default-features --features codeg/server-bin --lib --bins -- -D warnings

# 单个中间层包（改了哪个包就只测它和它上面的包，下面的包不重编）
cargo test -p codeg-acp --features codeg-acp/test-utils

# 其余拆出的库与程序包（crates/codeg-{base,protocol,db-schema,history,macros,extension}、apps/*，CI 的 crates 格）
cargo test --workspace --exclude codeg --exclude codeg-core --exclude codeg-acp --exclude codeg-work --exclude codeg-harness --exclude codeg-personal-agent --features codeg-history/test-utils,codeg-extension/test-utils
cargo clippy --workspace --exclude codeg --exclude codeg-core --exclude codeg-acp --exclude codeg-work --exclude codeg-harness --exclude codeg-personal-agent --all-targets --features codeg-history/test-utils,codeg-extension/test-utils -- -D warnings
cargo check -p codeg-mcp                       # 单个包：codeg-mcp / codeg-cli / codeg-computer-helper / codeg-history / codeg-extension …
cargo clippy -p codeg-mcp --all-targets -- -D warnings
bash scripts/check-crate-boundaries.sh         # 依赖方向（见下文）与服务器构建不含 tauri
python3 scripts/check_tracing_targets.py       # crates/、apps/ 里的 tracing 宏必须写明原 target（codeg_lib::…）

# 解析器快照评审（输出变化时）
cargo insta review
INSTA_UPDATE=auto cargo test -p codeg-history --features test-utils    # 解析器快照（crates/codeg-history/tests）
INSTA_UPDATE=auto cargo test --features test-utils                     # 根包里的快照
```

## 架构

### 双模式运行与 workspace

`src-tauri/` 是 Cargo workspace，依赖自下而上：

- **底层库**（`crates/`）：`codeg-base`（paths、process、logging）、`codeg-protocol`（跨进程消息类型）、`codeg-db-schema`（entities、migration）、`codeg-history`（parsers、消息与会话模型）、`codeg-macros`、`codeg-extension`（扩展的契约：清单与校验、宿主 API 方法表、进程协议、钩子与运行时的 trait、撤销闸门；`test-utils` 下的替身 `codeg_extension::testing`）。不依赖其它层和 tauri/wry/axum；sea-orm 仅限 `codeg-db-schema`、`codeg-history`。
- **中间层**（`crates/`）：`codeg-core` → `codeg-acp` → `codeg-work` / `codeg-harness`（互不依赖）→ `codeg-personal-agent`。
- **根包 `codeg`**（lib 名 `codeg_lib`）：桌面二进制 `codeg`（默认 feature）；服务器二进制 `codeg-server`（`--no-default-features --features server-bin`，不含 tauri）。
- **`apps/`**：`codeg-mcp`（注入 agent 的 MCP 服务，提供子智能体委托）、`codeg-cli`、`codeg-computer-helper`。不依赖根包，由 `pnpm tauri:prepare-sidecars` 构建为 sidecar。

约定：

- 模块路径与所在包无关：`crates/codeg-acp/src/acp/manager.rs` 是 `crate::acp::manager`，根包以 `codeg_lib::acp::manager` 重导出。同一模块跨多个包时，上层同名模块重导出下层部分。
- 下层用到上层功能时走钩子：下层定义，上层启动时注入（`acp::pa_bridge`、`work_task::pa_hooks`、`db::init_database_with`），未注入即视为没有上层。
- 中间层包的 feature 为 `tauri-runtime`、`test-utils`，由根包转发；跨包共用的测试辅助放在 `#[cfg(any(test, feature = "test-utils"))]` 下。
- `crates/`、`apps/` 中的 tracing 宏和 `#[instrument]` 必须写 `target: "codeg_lib::<模块路径>"`。
- 被根包直接 await 的中间层 async 函数加 `#[codeg_macros::boxed_async]`（紧贴 `fn`，泛型函数不适用）。
- 版本号在 `src-tauri/Cargo.toml` 的 `[workspace.package].version`、`tauri.conf.json`、`package.json` 三处保持一致；改后在 `src-tauri/` 下跑 `cargo update --workspace --offline` 同步 `Cargo.lock`。

### 共享核心

- **`app_state.rs`** — `AppState` 共享状态结构，两种模式通过 `EventEmitter` 枚举区分事件发射方式
- **`web/event_bridge.rs`** — `EventEmitter::Tauri(AppHandle)` 或 `EventEmitter::WebOnly(Arc<WebEventBroadcaster>)`
- **`web/router.rs`** — Axum 路由，接受 `Arc<AppState>`
- **`web/handlers/`** — HTTP API 端点，全部使用 `Extension<Arc<AppState>>`

### Rust 后端（`src-tauri/src/`，以及 `crates/`、`apps/`；下面按模块路径列，实际文件可能在中间层某个包里）

后端负责读取和解析本地文件系统上的代理会话文件：

- **`app_state.rs`** — 共享状态（db、连接管理器、终端管理器、事件广播器）
- **`models/`** — 共享数据结构（消息与会话模型在 `crates/codeg-history`）
- **`parsers/`** — 每个智能体一个解析器（在 `crates/codeg-history/src/parsers/`，根包重导出）
- **`commands/`** — 业务逻辑，`_core` 函数供两种模式共用，`#[tauri::command]` 函数仅桌面模式
- **`web/`** — Axum HTTP API + WebSocket + 静态文件服务 + 认证中间件
- **`acp/`** — Agent Client Protocol 连接管理
- **`db/`** — SeaORM + SQLite（entities 与 migration 在 `crates/codeg-db-schema`）

### 前端（`src/`）

#### 核心库（`lib/`）

- **`transport/`** — Transport 抽象层（自动检测 Tauri/Web 环境切换 `invoke()`/`fetch()`）
- **`adapters/`** — AI 响应到组件渲染的适配器
- **`types.ts`** — Rust 模型的 TypeScript 镜像
- **`api.ts`** — 主 API 客户端
- **`tauri.ts`** — Tauri API 封装

#### 国际化（`i18n/`）

- 支持 10 种语言：英语、简体中文、繁体中文、日语、韩语、西班牙语、德语、法语、葡萄牙语、阿拉伯语
- 使用 next-intl 框架，消息文件存放在 `i18n/messages/`

### 数据流

桌面模式：前端 `invoke()` → Tauri 命令 → 业务逻辑 → 返回数据
服务器模式：前端 `fetch()` → Axum HTTP API → 同一业务逻辑 → 返回 JSON
实时通信：后端事件 → EventEmitter（Tauri 事件 / WebSocket 广播）→ 前端

### 条件编译约定

- `#[cfg(feature = "tauri-runtime")]` — 仅桌面模式编译（Tauri 窗口、通知、`tauri::State` 参数等）
- `#[cfg_attr(feature = "tauri-runtime", tauri::command)]` — 函数始终可用，仅在桌面模式标记为 Tauri 命令；新命令注册到 `src-tauri/src/invoke_handler.rs` 里列着同模块其它命令的那一组（每组一个 `generate_handler!`，按命令名分派；拆组是为了 release 构建不必优化一个几百个分支的大函数）
- `_core` 后缀函数 — 接受普通引用参数（`&AppDatabase`、`&EventEmitter`），供 Web handlers 和 Tauri 命令共用

## 关键约束

- **仅支持静态导出**：`next.config.ts` 设置 `output: "export"`，不支持动态路由（`[param]`），必须使用查询参数替代
- **路径别名**：`@/*` 映射到 `./src/*`，导入写法为 `@/lib/utils`、`@/components/ui/button`
- **服务器部署**：通过环境变量配置（`CODEG_PORT`、`CODEG_HOST`、`CODEG_TOKEN`、`CODEG_DATA_DIR`、`CODEG_STATIC_DIR`）
- **Docker 支持**：多阶段构建（Node.js + Rust），支持 `docker-compose` 一键部署

## 代码风格

- Prettier：无分号、尾逗号（es5）、2 空格缩进、80 字符宽度
- ESLint：next/core-web-vitals + typescript + prettier
- TypeScript：strict 模式，启用 `noUnusedLocals` 和 `noUnusedParameters`
- Rust：2021 edition，使用 `thiserror` 定义错误类型

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
