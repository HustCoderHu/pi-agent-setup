# myge 子代理: 触发, 能力边界, 变动维护

`myge` 是本机唯一的自定义 pi-subagents agent: 独立执行的通用后台子代理, 不继承父会话对话历史, 禁止再嵌套子代理, 其余能力 (读写文件, bash, codemode, MCP, skills) 保留.

本文只写 myge 自身的事实. pi-subagents 的通用机制, 路径落点与建链接手法见 [`subagent-setup.md`](subagent-setup.md) 第十节; 目录映射与部署见 [`deployment.md`](deployment.md).

Last updated: 2026-12-07

## 一, 文件链路

| 层 | 路径 | 说明 |
|---|---|---|
| 仓库源 | `<LLM 仓库>/pi-agent-setup/subagents/agents/myge.md` | 唯一真源, 改这里 |
| 用户级 | `%USERPROFILE%/.agents/myge.md` | symlink 指回仓库源 |

`<LLM 仓库>` 指本仓库根目录: 检出位置随主机变化, 盘符和父目录都不固定, 只有仓库内的相对目录名 (`pi-agent-setup/subagents/agents/`) 是固定的.

`%USERPROFILE%` 是 Windows 环境变量: cmd 原样写, PowerShell 用 `$env:USERPROFILE`, bash/Git Bash 用 `~`.

myge 只装用户级, 不建项目级链接. 当前没有任何项目级定义, 因此 `subagent({ action: "get", agent: "myge" })` 无论 cwd 在哪都解析到 user 级.

改完不需要同步任何东西, 但必须 `/reload`: agent 目录快照只在会话启动或 reload 时刷新.

## 二, 定义

定义文件就是 `subagents/agents/myge.md`, 本文不复制其 frontmatter, 避免两处漂移. 这里只说字段意图:

- `defaultContext: fresh`: 不带父会话历史, 任务描述必须自足.
- `tools: read, bash, edit, write, grep, find, ls, codemode, mcp:exa`: 严格 allowlist. 省略 `tools` 时子会话只有 `read/bash/edit/write`, 且 `grep/find/ls` 不在默认集里.
- `excludeTools: subagent, subagents_enable, subagent_supervisor`: 与 allowlist 不冲突, 属于双保险, 防止 allowlist 将来被放宽后冒出嵌套能力.
- `async: true`: 只有后台子会话才加载 ambient 扩展与 MCP, 前台会直接失败 (见第四节).
- `inheritGlobalContext: true` 必须配合 `inheritProjectContext: true` 才生效.
- `inheritSkills: true`: 注入 skill 目录 (name/description/location), 不内联全文.

## 三, 触发

没有专用的启动 slash 命令 (`/subagents-*` 全是 stop/steer/inspect/refine/guide 这类管理命令). 三种触发方式都是父会话调用 `subagent` 工具:

1. **自然语言**: 对主 agent 说 "让 myge 去做 X" / "用 myge 跑 Y". pi-subagents 的约束是只有用户明确要求才委派, 含糊地问"这活谁合适"不会自动派.
2. **显式调用**:

```js
subagent({ agent: "myge", task: "任务描述", label: "两三个词" })
```

frontmatter 的 `async: true` 让默认走后台, 完成后以通知唤醒父会话. 不要用 `async: false`: 前台子会话不加载 ambient 扩展, `mcp:exa` 会让它启动即失败.

3. **workflow step**: `subagent({ workflow: true })` 内的 `runs.run({ agent: "myge", task: "..." })`, 多子代理并行/串联时用.

因为 `defaultContext: fresh`, `task` 里必须写全必要路径与背景, 不能指望子会话记得上文.

## 四, skill / mcp / ext 能力

| 资源 | 前台 (`async: false`) | 后台 (默认) | 依据 |
|---|---|---|---|
| skills 目录 | 有 | 有 | `inheritSkills: true`, 只给目录, 用时自读 `SKILL.md` |
| `mcp:exa` | 启动即失败 | 有 | MCP 来自 ambient adapter, 前台不加载 ambient 扩展 |
| ambient 扩展 (rtk/notify/hud 等) | 无 | 有 | 未写 `extensions`, 后台子会话全量加载 |
| codemode | 有 | 有 | Pi 内置, native child 注册 host SDK 官方 factory |

细化:

- **MCP**: `mcp:exa` 是直连工具选择器, 解析成 `mcp__exa__web_search_exa` / `mcp__exa__web_fetch_exa` / `mcp__exa__agent_run` / `mcp__exa__agent_run_status`, 服务来自 `%USERPROFILE%/.pi/agent/mcp.json`. 写 `mcp:exa` 拿整台 server 的全部工具, 写 `mcp:exa/<tool>` 只拿单个.
- **codemode 拿不到 MCP**: 子会话 `searchTools('exa')` 返回 0. exa 只能走直连工具, 不要试图在 codemode 里调.
- **扩展**: frontmatter 里没有 `extensions` 键 = 加载全部正常扩展. 想收窄写 `extensions: []` 或列路径; 想加只在子会话生效的扩展写 `subagentOnlyExtensions`.
- **skill 规模**: `%USERPROFILE%/.agents/skills` 下的数量随主机和插件不同, 不写死, 以实际 `ls` 为准.

## 五, 变动维护矩阵

判断标准只有一条: `tools` 是严格 allowlist, `extensions` 是"没写就全给". 变动时看的是"新工具名要不要进白名单".

| 变动 | 要不要改 myge.md | 原因 |
|---|---|---|
| 增删 skill | 不用 | `inheritSkills` 每次读 Pi 发现的目录, 自动跟随 |
| 只想给它部分 skill | 可选 | 加 `skills:` 或 `skillPath:`, 现状等于全给 |
| 新增 MCP server 且要用 | **必须** | 白名单没有 `mcp:<server>` 就永远拿不到; 加完**重启 Pi** (adapter 启动时缓存元数据) |
| 删除 MCP server | **必须** | 残留的 mcp 选择器会让 launch 直接失败 (unknown server / no matching cached tools), 是硬报错 |
| 已有 server 新增 tool | 看粒度 | 用 `mcp:exa` 自动包含; 若写成 `mcp:exa/<tool>` 才需补, 同样要重启刷新缓存 |
| 新增 ambient 扩展且其工具要用 | **必须** | 扩展会自动加载进后台子会话, 但工具名不在白名单里就不会出现在模型面前 |
| 删除扩展 | 建议清理 | 留着的失效工具名只会静默缺失, 不报错但误导 |
| 扩展改变子会话工具面 | **必须** | 子会话首个请求前就失败, 报 allowlisted tools left out; 解法 `extensions: []`, 列明扩展, 或不写 `tools` |
| 出现新的子代理/嵌套类工具 | 建议补进 `excludeTools` | 双保险, 与 allowlist 不冲突 |

### 改后的验证流程

1. `/reload`.
2. `subagent({ action: "get", agent: "myge" })`: 确认 frontmatter 解析结果.
3. 派一个探测任务, 让它打出自己 system prompt 的 `sections` 与 `tools`: 这是真值, `get` 只回显配置.
4. 探测结果过期后不要留在文档里当范例, 直接删掉或换成当次结果.
