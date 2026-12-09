# pi agent 配置包（换机器用）

本目录是 pi coding agent 的**可移植配置**，从本机 `~/.pi/agent` 整理而来。目标：新机器上新建会话默认 `thinking=high`、模型指向正确的 provider，并复用 Claude Code 侧的 skills 与全局指令。

本机现状：`~/.pi` 是 `D:\docs\github_repo\LLM\.pi` 的 symlinkd，即 `~/.pi/agent` 与 `D:\docs\github_repo\LLM\.pi\agent` 是同一目录（历史遗留，新机器不要照抄整目录 junction）。

## 文档索引

| 文档 | 内容 |
|---|---|
| [`deployment.md`](deployment.md) | **先读这个**：主机目录映射、link / copy 判定、建链接与回滚、端到端部署步骤 |
| [`reasoning-and-models.md`](reasoning-and-models.md) | 思考强度、provider / model、优先级、静默失效的坑、验证 |
| [`claude-code-to-pi-migration.md`](claude-code-to-pi-migration.md) | 从 Claude Code 迁移 skills / prompts / agents / MCP / hooks 的对照清单 |
| [`mcp-oauth-windows.md`](mcp-oauth-windows.md) | Windows 上 MCP OAuth 登录失败：chrlauncher 把授权 URL 截断到 385 字符，用 DCR 短 client_id 修复 |
| [`subagent-setup.md`](subagent-setup.md) | pi-subagents 选型与落地：内置 agent、FleetView、Z: 盘 EISDIR 坑、开发态改用本地源码 |
| [`myge-agent.md`](myge-agent.md) | 自定义 agent `myge`：触发方式、skill / MCP / 扩展能力边界、变动维护矩阵 |
| [`desktop-notify-setup.md`](desktop-notify-setup.md) | 桌面通知弹窗：为何放弃 Windows toast、实现与样式、四类验证 |
| [`gateway-model-discovery.md`](gateway-model-discovery.md) | 网关模型自动发现扩展：`refreshModels`、`modelOverrides` 坑、`thinkingLevelMap` |
| [`billion-context-setup.md`](billion-context-setup.md) | 上下文压缩层 `billion-context`：三档提示词、五档触发、压缩对前缀缓存的代价 |
| [`billion-context-cleanup.md`](billion-context-cleanup.md) | 从 bili 迁到 pi-vcc：卸载、数据归档、残留清理、验证 |
| [`session-prune.md`](session-prune.md) | 会话文件死分叉清理脚本的用法与上游 issue |
| [`keybindings.md`](keybindings.md) | 清空输入框改为 `alt+c` 单键单行为，去掉内置 `ctrl+c` 连按退出 |

| 资产 | 说明 |
|---|---|
| `settings.example.json` | 在用 `settings.json` 的样例（`skills` 指向本仓 `.claude/skills`，换机器改路径） |
| `models.example.json` | `local-cpa` provider + `modelOverrides` 样例 |
| `billion-context.example.json` | `bili` 配置样例 |
| `pi-vcc-config.json` | pi-vcc 压缩扩展配置（接管 compaction），symlink 到 `~/.pi/agent/pi-vcc-config.json` |
| `extensions/` | `claude-hud.ts`（多行 footer + Claude 式流式状态行）、`notify.ts` + `notify-popup.py`（置顶弹窗）、`gateway-discovery.ts`（网关模型发现）、`clear-editor.ts`（`alt+c` 清空输入框）、`rtk.ts`（bash 命令转 `rtk rewrite`） |
| `keybindings.json` | 键位覆盖（禁用内置 `app.clear` 的连按退出） |
| `rtk/` | rtk 全局配置：`config.toml` + `filters.toml`（6 条自定义 filter：powershell / flutter / adb / ssh.exe / ssh-adb / ssh-flutter） |
| `subagents/` | `config.json`（pi-subagents 配置）+ `agents/<name>.md`（自定义 agent） |
| `scripts/` | `probe-gateway-models.mjs`（探测网关模型能力）、`pi-session-prune.mjs`（清死分叉） |

## 起步

1. 按 [`deployment.md`](deployment.md) 建目录、拷模板、把成品符号链接到主机路径。
2. 配 provider 凭据（`/login`，或 `<agent-dir>/models.json` 里的 `apiKey`），重启 `pi`。
3. 要改思考强度 / 换模型，读 [`reasoning-and-models.md`](reasoning-and-models.md)；可选组件按上表进各自的文档。

## 约定

- **单一真源**：每个事实只在一个文档里写一次，其它地方给链接。README 只做索引与最短路，不重复命令、清单和坑。
- 仓库里的成品一律符号链接到主机，只有 `*.example.json` 模板才拷贝（判定理由见 [`deployment.md`](deployment.md) 第二节）。
