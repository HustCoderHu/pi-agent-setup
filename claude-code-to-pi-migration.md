# Claude Code → pi agent 组件迁移对照

本机 `~/.claude` 软链到 `D:/docs/github_repo/LLM/.claude`，pi 的 agent dir 是 `D:/docs/github_repo/LLM/.pi/agent`（即 `~/.pi/agent`，同一个 junction）。本文是**哪些 Claude Code 组件能搬、怎么搬、搬完放哪**的清单，2026-11-28 基于本机实际内容整理。

结论先行：不是"复制整个 `.claude`"，而是分三档——**直接拷 / 小改 / 只能重写成扩展**。

## 总览

| Claude Code 组件 | Pi 对应物 | 可移植性 |
|---|---|---|
| `.claude/skills/*/SKILL.md` | `~/.pi/agent/skills/`、`.agents/skills/`（原生）、或 settings `skills` | ✅ 同一套 Agent Skills 规范，直接拷 |
| `.claude/commands/*.md` | `~/.pi/agent/prompts/*.md`（prompt templates） | ✅ 近零改动 |
| `.claude/agents/*.md`（subagent） | 装 `npm:pi-subagents`，agent 定义放 `~/.pi/agent/agents/` 或 `.pi/agents/` | ⚠️ frontmatter 基本同构，要映射工具名 |
| `.claude.json` → `mcpServers` / `.mcp.json` | `~/.pi/agent/mcp.json` / `.pi/mcp.json` | ✅ schema 相同（仅 http/stdio） |
| `CLAUDE.md` | pi 原生也读 `CLAUDE.md`，更推荐 `AGENTS.md` | ✅ |
| `hooks`（`settings.json`） | 扩展事件 `tool_call` / `agent_settled` | ⚠️ 必须重写为 TS 扩展 |
| `statusLine`（claude-hud 插件） | 扩展 `setFooter` / `setStatus` | 已迁为 `extensions/claude-hud.ts` |
| `permissions.allow` / `defaultMode` | 无此模型（用 project trust + `permission-gate.ts`） | ❌ 概念不同 |
| `settings.json` 的 `env.ANTHROPIC_*` 代理 | `models.json` / custom provider 扩展 | ⚠️ 换机制 |
| plugins marketplace、teams、sessions、`.credentials.json`、`history.jsonl` | — | ❌ 不迁 |

## 1. Skills — 最值得迁

**源**：`.claude/skills/*/SKILL.md`（目录内含 `SKILL.md`，可带 `scripts/` `references/` `assets/`）
**目标**（任选，结构原样保留）：
- `~/.pi/agent/skills/`（用户级）
- `.agents/skills/`（pi 原生支持的 Agent Skills 位置，项目级还会向上找仓库根）
- 或 settings 里用绝对路径指过去，见第 6 节

**frontmatter 兼容性**：pi 只认 Agent Skills 规范字段 `name` / `description` / `license` / `compatibility` / `metadata` / `allowed-tools`（实验性）/ `disable-model-invocation`。Claude 专有的 `hidden: true` 无效；`grill-me` 这类正文里写"调用 Skill tool 'grilling'"的要改成 `/skill:grilling`。

**本机现状（2026-11-30）**：`.claude/skills` 32 个目录（30 个含 `SKILL.md`，`bin/` 无、`v2ex-fetch.md` 为单文件）。已用 `settings.json` 的 `skills` 参数直接指向该目录，pi 加载到 12 个（已排除 paseo* 及 12 个显式停用的 skill）、0 诊断，**不再依赖 `.agents/skills` 或拷贝**：

```json
{ "skills": ["E:/docs/github_repo/LLM/.claude/skills", "!paseo*", "!find-skills", "!database-migrations", "!api-design", "!python-pro", "!git-workflow", "!golang-testing", "!docker-patterns", "!django-patterns", "!python-patterns", "!golang-patterns", "!python-testing", "!backend-patterns"] }
```

`!paseo*` 按 skill 目录名匹配，彻底排除全部 paseo skill（同时命中显式 `.claude/skills/paseo*` 与 `~/.agents/skills/paseo*`）。注意：若写成 `!skills/paseo*`（带 `skills/` 前缀），只会命中 `~/.agents` 那份重复副本、不影响显式 `.claude` 根，paseo 仍会被加载。

本机还额外用一组显式 `!name`（`!find-skills`、`!database-migrations`、`!api-design`、`!python-pro`、`!git-workflow`、`!golang-testing`、`!docker-patterns`、`!django-patterns`、`!python-patterns`、`!golang-patterns`、`!python-testing`、`!backend-patterns`）把 12 个 skill 从 pi 停用（磁盘保留，Claude Code 仍可用）。

`v2ex-fetch.md` 是单文件 skill，目录扫描（只认 `SKILL.md`）扫不到，要另加文件路径。

**插件缓存里还有一批没用过的 skill 源**（只挑 skill 目录，别整插件搬）：

| 路径 | 值得拿的 |
|---|---|
| `plugins/cache/claude-plugins-official/superpowers/5.0.7/skills/` | `test-driven-development`、`systematic-debugging`、`brainstorming`、`executing-plans`、`dispatching-parallel-agents`、`using-git-worktrees`、`receiving-code-review`、`requesting-code-review` |
| `plugins/cache/ui-ux-pro-max-skill/ui-ux-pro-max/2.5.0/.claude/skills/` | UI/UX 设计类 |
| `plugins/cache/humanizer/humanizer/3.1.0/` | 去 AI 味改写 |
| `plugins/cache/last30days-skill/last30days/2.9.5/skills/` | 时效性检索 |

> 注：`.claude/settings.json` 里 `skillOverrides` 关掉了 `grilling`、`to-prd`、`request-refactor-plan` 等。pi 没有 skillOverrides，想关就用 `/settings` 的 `enableSkillCommands` 或 `disable-model-invocation`，或干脆不拷。

## 2. Commands → prompt templates

**源**：`.claude/commands/*.md` → **目标**：`~/.pi/agent/prompts/*.md`

frontmatter 里 `description`、`argument-hint` 与正文 `$1` / `$ARGUMENTS` / `${1:-default}` 语法**与 pi 完全一致**，所以是近零改动。需要丢掉 Claude 专有的 `allowed-tools`、`model` 字段（pi 忽略，但会告警）。

本机 `.claude/commands` 是空的，但插件里有：`superpowers/5.0.7/commands/{brainstorm,write-plan,execute-plan}.md`、`openai-codex/codex/1.0.6/commands/`、`cloudflare/cloudflare/1.0.0/commands/`。

## 3. Subagents — 格式几乎一致，需装扩展

pi **没有内置 subagent 工具**，但 `npm:pi-subagents` 的 agent 定义用的是同一套 frontmatter（`name` / `description` / `tools` / `model`，另支持 `thinking` / `max_turns` / `color`），所以 `.claude/agents/*.md` 基本能直接落盘，只需换工具名：

| Claude | pi |
|---|---|
| `Read` | `read` |
| `Grep` | `grep` |
| `Glob` | `find` |
| `LS` | `ls` |
| `Bash` | `bash` |
| `Edit` / `MultiEdit` | `edit` |
| `Write` | `write` |
| `WebFetch` | `fetch` |

`model: inherit` 删掉（不写就继承父会话模型）；`model: sonnet/opus` 换成实际 `provider/modelId`，或懒一点写成 fuzzy 名（`haiku` / `sonnet`），解析不到会自动继承父模型。

**安装**（不要用官方 `examples/extensions/subagent/` 自建，理由见 [`subagent-setup.md`](subagent-setup.md)）：

```bash
pi install npm:pi-subagents

# agent 定义
mkdir -p ~/.pi/agent/agents
cp .claude/agents/my-agents/my-ge.md ~/.pi/agent/agents/   # 改好 tools 名后
```

Windows 上还要设 `PI_SUBAGENTS_TEMP_ROOT` 指向常规盘，否则子 agent 可能跑成功但被判 failed（详见 [`subagent-setup.md`](subagent-setup.md) 第七节）。

用法：内置 agent 有 `scout` / `researcher` / `evidence-auditor` / `worker` / `reviewer` / `oracle` / `delegate`；直接说“用 scout 看一下认证代码”即可，并行/编排交给它自己决定，确定性编排用 `SubagentWorkflow` 脚本。运行中用 `/subagents-fleet` 看进度、`/subagents-steer` 改方向、`/subagents-stop` 停。

## 4. MCP — 直接抄

`.claude.json` 的 `mcpServers` 与 pi 的 `mcp.json` schema 相同，键名一致（`command`/`args`/`env`/`cwd` 或 `url`/`headers`）。

本机 `.claude.json` 里只有一个 `context7`（http + `CONTEXT7_API_KEY` header），原样加进 `~/.pi/agent/mcp.json` 即可（现有 `exa` 就是同一个写法）。

差异点：
- **不支持 sse**（`type: "sse"` 会被拒），`type` 只能是 `stdio` / `http` / `streamable-http`
- OAuth 服务用 `pi mcp add --url ...` 或会话内 `/mcp` 登录，别手写 token
- 支持 `enabled: false`、`exposure` / `toolExposure`、`timeout`、`description`（进系统提示 + tool search 排序）

## 5. 上下文文件 / 规则

| Claude Code | Pi |
|---|---|
| `CLAUDE.md`（用户级/项目级） | pi 原生也识别 `CLAUDE.md`、`CLAUDE.MD`、`AGENTS.md`、`AGENTS.MD`；`AGENTS.override.md` 只覆盖同目录。**但不读 `~/.claude/CLAUDE.md`**，需在 `<agent-dir>/CLAUDE.md` 建符号链接指向它（本机已建），或拷一份 |
| `@import` 之类引用 | 直接写文件内容，或用 `claude-rules.ts` 扩展扫 `.claude/rules/` 并在系统提示里列出来 |
| 全局追加规则 | `<agent-dir>/APPEND_SYSTEM.md`（追加到系统提示）、`SYSTEM.md`（整段替换） |
| 项目专属 | `.pi/APPEND_SYSTEM.md`（需 project trust，优先级高于 agent dir） |

## 6. Hooks — 只能重写成扩展

pi 的扩展事件对应关系：

| Claude hook | pi 扩展事件 |
|---|---|
| `PreToolUse` | `on("tool_call")`（可拦截/改参数） |
| `PostToolUse` | `on("tool_result")` |
| `UserPromptSubmit` | `on("input")` |
| `SessionStart` | `on("session_start")` |
| `Stop` | `on("agent_settled")` |
| `SubagentStop` | 无直接对应（子代理是独立 pi 进程） |

**本机已有等价物，勿重复配**：
- `PreToolUse Bash → rtk hook claude` 已由 `extensions/rtk.ts` 实现（`rtk rewrite` 才是唯一真源），`settings.json` 里那条可弃
- `statusLine → claude-hud` 已由 `extensions/claude-hud.ts` 实现
- 4 条 toast（Notification / Stop / SubagentStop / PostToolUseFailure）→ 已由 `extensions/notify.ts` 实现（`on("agent_settled")` 等），现在是自绘置顶弹窗（`notify-popup.py`），不再依赖 BurntToast 模块也不再走 Windows toast 通道；完整配置与验证见 [`desktop-notify-setup.md`](desktop-notify-setup.md)

## 7. 不要迁的东西

| 项 | 原因 |
|---|---|
| `permissions.allow` / `defaultMode: bypassPermissions` | pi 无命令白名单模型；靠 project trust + `permission-gate.ts` / `protected-paths.ts` 表达 |
| `settings.json` 的 `env.ANTHROPIC_BASE_URL` / `*_MODEL` | pi 走 `models.json` 兼容端点或 `custom-provider-*` 扩展，见 `reasoning-and-models.md` |
| `env.OTEL_*` / `DISABLE_TELEMETRY` / autoUpdate 开关 | pi 有自己的一套（`enableAnalytics`、`collapseChangelog`…） |
| `teams/`、`sessions/`、`history.jsonl`、`projects/`、`shell-snapshots/` | 会话格式不同，不可互导 |
| `.credentials.json`、`mcp-needs-auth-cache.json` | 凭据格式不同，重新 `/login` / `/mcp` 登录 |
| 整个 `plugins/*`（marketplace 机制、`enabledPlugins`） | pi 用 Pi Packages（npm/git）分发 skill/prompt/extension；从 cache 里挑文件即可 |
| `worktree`、`statusLine`、`effortLevel`、`alwaysThinkingEnabled` | 换成 `thinkingLevel` / `defaultThinkingLevel`（见 `reasoning-and-models.md`） |

## 8. 懒人方案：零拷贝直连

pi 的 `skills` / `prompts` / `extensions` 支持绝对路径与 `~`，可以直接指向 Claude 目录，不拷文件：

```json
{
  "skills": ["D:/docs/github_repo/LLM/.claude/skills"],
  "prompts": ["D:/docs/github_repo/LLM/.claude/commands"]
}
```

然后在会话里 `/reload`（新增 skill/prompt 生效；`settings.json` 本身改了要重启）。

代价：Claude 专有 frontmatter（`hidden`、`model`、`allowed-tools`）会告警；插件 cache 里的深层 skill 不会被扫到；`.claude` 一改 pi 跟着变，两套配置互相牵制。**长期还是建议实拷到 `~/.pi/agent/{skills,prompts,agents}`。**

## 9. 建议执行顺序

1. 全局指令：`mklink <agent-dir>\CLAUDE.md %USERPROFILE%\.claude\CLAUDE.md`（或拷一份）
2. skills：settings 加 `"skills": ["<repo>/.claude/skills"]`，重启后 `loadSkills` 应为 30、0 诊断
3. `notify.ts` + `notify-popup.py` 进 `extensions/`
4. `pi install npm:pi-subagents` + 迁 `my-ge.md`（先做工具名映射）
5. 从 superpowers 挑 3 个模板到 `~/.pi/agent/prompts/`
6. 挑 superpowers 的 TDD / systematic-debugging / brainstorming 三个 skill
7. 想删旧 hook 就从 `.claude/settings.json` 去掉 `rtk hook claude`（不影响 pi，只是避免两边重复）；toast 那 4 条在两侧都已换成置顶弹窗，见 [`desktop-notify-setup.md`](desktop-notify-setup.md)
