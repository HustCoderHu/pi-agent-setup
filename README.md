# pi agent 配置包（换机器用）

本目录是 pi coding agent 的**可移植配置**，从 `~/.pi/agent` 整理而来（旧机器上 `~/.pi/agent` 是 `D:\docs\github_repo\LLM\.pi\agent` 的 junction；新机器用真实目录即可，不要照抄 junction）。目标是让新机器上**新建会话默认 `thinking=high`**、模型指向正确的 provider，并复用 Claude Code 侧的 skills 与全局指令。

| 文件 | 用途 | 新机器放到哪里 |
|---|---|---|
| `reasoning-and-models.md` | 完整配置文档：思考强度、provider/model、优先级、坑、验证 | 只读参考，不用拷 |
| `settings.example.json` | 当前在用的 `settings.json` 全量副本（含 `skills` 指向本仓 `.claude/skills`，换机器改路径；未装插件故 `packages: []`） | `~/.pi/agent/settings.json` |
| `extensions/claude-hud.ts` | 可选：多行 footer（`think high` / 绝对上下文 token / 工具统计 / 缓存） | `~/.pi/agent/extensions/claude-hud.ts` |
| `extensions/notify.ts` | 可选：桌面通知（任务完成 / 子代理结束 / 工具失败 / 需要人确认）。自绘置顶弹窗，不依赖 Windows toast，全屏终端前台下也可见 | `~/.pi/agent/extensions/notify.ts` |
| `extensions/notify-popup.py` | 可选：上面那个弹窗本体（Python 标准库 + 原生 Win32 窗口，置顶卡片 + 系统通知音 + 标题取终端窗口名 + 不抢前台焦点） | `~/.pi/agent/extensions/notify-popup.py` |
| `desktop-notify-setup.md` | 桌面通知完整记录：为什么放弃 Windows toast（全屏前台横幅被系统压制）、popup 实现与样式、Claude Code hooks、四类验证脚本、资源实测、坑 | 只读参考，不用拷 |
| `claude-code-to-pi-migration.md` | 从 Claude Code 迁移哪些组件（skills / commands / agents / MCP / hooks）的对照清单 | 只读参考，不用拷 |
| `subagent-setup.md` | subagent 落地记录：为何放弃自建、选型依据、安装配置、内置 agent、FleetView 与 steer、Z: 盘 EISDIR 坑与验证 | 只读参考，不用拷 |
| `subagents/config.json` | `npm:pi-subagents` 的可移植配置（关掉 under-editor async widget，只留 FleetView） | `~/.pi/agent/extensions/subagent/config.json` |
| `gateway-model-discovery.md` | 网关模型自动发现完整记录：为何 `/model` 看不到 amdev/nvidia、pi 的模型数据源、`refreshModels` 扩展实现、`modelOverrides` 坑、`thinkingLevelMap` 默认映射表、网关模型实测 | 只读参考，不用拷 |
| `extensions/gateway-discovery.ts` | 把网关 `/v1/models` 的模型自动注册给 pi（带缓存回退） | `~/.pi/agent/extensions/gateway-discovery.ts` |
| `models.example.json` | `models.json` 样例：`local-cpa` provider + 16 条 `modelOverrides`（仅 `contextWindow` / `maxTokens`；reasoning 与图片能力由发现扩展的默认值 + 否定清单决定） | `~/.pi/agent/models.json` |
| `scripts/probe-gateway-models.mjs` | 探测网关每个模型的能力（chat / thinking / tool_use；设 `PI_CPA_PROBE_IMAGE=1` 加测图片输入），带限流重试 | 只读参考，放到哪里都能跑 |
| `scripts/pi-session-prune.mjs` | 清理会话文件里的死分叉：Escape 回退重发会在同一个 jsonl 里留下旁支，pi 没有删除 API，这个脚本按当前 leaf 重写文件（默认 dry-run，`--write` 前自动备份） | 只读参考，`node scripts/pi-session-prune.mjs <session.jsonl\|目录>` |
| `billion-context-setup.md` | 上下文压缩层 `billion-context`（`bili`）的安装配置记录：内联模式、三档提示词成本、参数单位（比例/token/字符/字节）、五档压缩触发、压缩阈值调优、压缩对前缀缓存的代价、存储迁移到别的盘、gc 与 WAL、资源实测、坑 | 只读参考，不用拷 |
| `billion-context.example.json` | `bili` 配置样例：64 槽 + `residentMaxBytes` 4 GiB + `hardMaxBytes` 256 MiB + `promptPack: lean` + `sessions.gc` 28 天 + `nudgeGrowthTokens: 80000` + `maxContextLimit` 18.2% + `emergencyThresholdPercent` 30% + `minPressureBenefitTokens` 30000 + `ccr` + WAL 上限 64 MiB + 存储迁到 D 盘 | `~/.config/billion-context/billion-context.json`（`logFile` / `sessions.dir` 两行改成自己机器的路径） |

## 三步起效

```bash
# 1) 建目录（新机器上不要用 junction）
mkdir -p ~/.pi/agent/extensions

# 2) 拷配置
cp settings.example.json ~/.pi/agent/settings.json
cp extensions/claude-hud.ts ~/.pi/agent/extensions/claude-hud.ts
```

3. 配好 provider 凭据（`/login`，或 `<agent-dir>/models.json` 里的 `apiKey`），然后重启 `pi`。

### 复用 Claude Code 的全局指令与 skills

pi **不读** `~/.claude/CLAUDE.md`，两个方向二选一：

```bash
# 方式 A: 符号链接 (Windows 需开发者模式或管理员; 从 C:\Windows\System32 调 mklink 以避免 bash 路径转换坑)
mklink C:\Users\<你>\.pi\agent\CLAUDE.md C:\Users\<你>\.claude\CLAUDE.md

# 方式 B: 直接拷一份 (改了一边另一边不会同步)
cp ~/.claude/CLAUDE.md ~/.pi/agent/CLAUDE.md
```

skills 用 `settings.json` 的参数指定扫描目录（**不要用目录 symlink**），把 `.claude/skills` 直接指过去：

```json
{ "skills": ["E:/docs/github_repo/LLM/.claude/skills", "!paseo*", "!find-skills", "!database-migrations", "!api-design", "!python-pro", "!git-workflow", "!golang-testing", "!docker-patterns", "!django-patterns", "!python-patterns", "!golang-patterns", "!python-testing", "!backend-patterns"] }
```

要点：

- 目录扫描只认 `<子目录>/SKILL.md`；单文件 md（如 `v2ex-fetch.md`）不会被扫到，要单独加路径。
- 无需额外拷贝，`.claude/skills` 一改 pi 跟着变（`/reload` 重载）。
- `!paseo*` 是排除规则：按 skill 目录名匹配，同时命中显式 `.claude/skills/paseo*` 与自动发现的 `~/.agents/skills/paseo*`，彻底禁用全部 paseo skill。若只想消除同名 collision、保留 paseo 可用，才用带 `skills/` 前缀的相对模式 `!skills/paseo*`（它只命中 `~/.agents` 那份，不误伤显式 `.claude` 根）。上游问题见 getpaseo/paseo#8437。
- 本机另外用一组显式 `!name` 停用了 12 个 skill：`!find-skills`、`!database-migrations`、`!api-design`、`!python-pro`、`!git-workflow`、`!golang-testing`、`!docker-patterns`、`!django-patterns`、`!python-patterns`、`!golang-patterns`、`!python-testing`、`!backend-patterns`。它们只是不在 pi 加载，磁盘文件保留，Claude Code 仍可用。
- 用 SDK 自查：`loadSkills({ agentDir, cwd, skillPaths: [...] }).skills.length` 应为 12（禁用 paseo* 及上述 12 个后），`diagnostics` 为 0。

可选：要桌面通知，再补一份（细节见 [`desktop-notify-setup.md`](desktop-notify-setup.md)）：

```bash
# 先确认 python 可用（popup 后端用它画弹窗）
python -c "import ctypes; print('popup ok')"
cp extensions/notify.ts ~/.pi/agent/extensions/notify.ts
cp extensions/notify-popup.py ~/.pi/agent/extensions/notify-popup.py
```

可选：要 subagent 能力，装现成包（不要用官方示例自建，理由见 [`subagent-setup.md`](subagent-setup.md)）：

```bash
pi install npm:pi-subagents
# 已有 HUD footer 的话，再关掉 under-editor widget
mkdir -p ~/.pi/agent/extensions/subagent
cp subagents/config.json ~/.pi/agent/extensions/subagent/config.json
```

Windows 上还需设 `PI_SUBAGENTS_TEMP_ROOT` 指向常规盘（TEMP 落在 RAM 盘等 `realpathSync.native` 会抛 EISDIR 的盘上时，子 agent 会跑成功但被判 failed，详见文档第七节）。

可选：要让 `/model` 自动列出网关（如 `http://localhost:8317`）上的全部模型（细节见 [`gateway-model-discovery.md`](gateway-model-discovery.md)）：

```bash
cp extensions/gateway-discovery.ts ~/.pi/agent/extensions/gateway-discovery.ts
cp models.example.json ~/.pi/agent/models.json   # 有现成 models.json 的话，只抄 modelOverrides 部分
pi --list-models | grep -c '^local-cpa'          # 期望 31 (网关现有 34 个, 减去 3 个非 chat; 死模型也在列)
```

注意三点：扩展注册的模型会**整片替换**该 provider 的模型，所以原有模型元数据必须写在 `modelOverrides` 而不是 `models`；扩展默认把发现的所有模型标为 reasoning 且支持图片，`off` 写成 `"none"` 才会在选 `off` 时显式发 `thinking: { type: "disabled" }`（写成 `null` 则该档不出现、也没有显式关闭）；例外模型用扩展的 `PI_CPA_NON_REASONING` / `PI_CPA_TEXT_ONLY` 排除，不再往 `models.json` 里逐条写能力字段。

可选：要让长会话可逆压缩（块可逆、按增量折叠、支持 `decompress` 取回原文，细节见 [`billion-context-setup.md`](billion-context-setup.md)）：

```bash
npm install -g billion-context      # 需要 Node >= 22.5，走内置 node:sqlite
bili plugin install pi              # 往 settings.json 的 packages 加 npm:billion-context
mkdir -p ~/.config/billion-context
cp billion-context.example.json ~/.config/billion-context/billion-context.json
```

三处要注意：它是 **inline 插件**，不起代理进程（所以 8787 / 18787 不适用，`bili doctor` 报 `processes: none` 属正常）；配置改动需要**重启 pi**，热重载只对 web UI 里改字段生效；装了它之后建议把 `settings.json` 里的 `compaction.enabled` 置 `true` 当兜底 —— bili 会取消 pi 的自动压缩，两者不是二选一。
## 验证

```bash
pi --print --tools bash 'run: echo LEVEL=$PI_REASONING_LEVEL P=$PI_PROVIDER M=$PI_MODEL'
# 期望：LEVEL=high P=local-cpa M=zz-dsv41f
```

界面里确认：HUD 第二段显示 `think high`；内置 footer 右侧显示 `<model> • high`。

skills 生效：会话里 `/` 能见 `/skill:xxx`；或按 README 上文用 SDK `loadSkills` 数出 30 个、`diagnostics` 为空。

配了网关自动发现的话，再确认：`/model` 能搜到 `amdev` / `nvidia` 前缀的模型，且 `/thinking` 里**没有** `off` 档（原因见 [`gateway-model-discovery.md`](gateway-model-discovery.md) 第 6 节）。

## 两条必读

- **`enabledModels` 非空时 `defaultModel` 被忽略**，启动用的是列表里第一个模型，并从 `modelThinkingLevels` 取等级 —— 所以目标模型必须排在第一位，或整个删掉 `enabledModels`。
- **`settings.json` 只在进程启动时读取**，`/reload` 不会重读；已有会话会恢复记录里的等级，需 `/new` 或重启。

细节、优先级表、`provider/modelId` 键拼接规则、常见静默失效原因，见 [`reasoning-and-models.md`](reasoning-and-models.md)。

## 清理会话里的死分叉

Escape 回退消息再重发、`/tree` 里换分支，都会在**同一个** jsonl 里留下旁支（`id`/`parentId` 树）。pi 1.7.0 的 `SessionManager` 只有 `branch()`/`resetLeaf()`，源码注释写明条目「cannot be modified or deleted」，所以没有内置清理命令。

用脚本按当前 leaf 重写文件：

```bash
# 先看报告（默认 dry-run，不改文件）
node scripts/pi-session-prune.mjs ~/.pi/agent/sessions/--D--docs-github_repo-LLM--

# 确认后真改（自动备份为 <文件>.bak.<时间戳>）
node scripts/pi-session-prune.mjs ~/.pi/agent/sessions/--D--docs-github_repo-LLM-- --write

# 只清小的：保留条目数 > 10 的废弃大分支
node scripts/pi-session-prune.mjs <会话目录> --max-dead 10 --write

# 指定停在哪个条目（默认文件最后一行，也是 pi 加载时的 leaf）
node scripts/pi-session-prune.mjs <file.jsonl> --keep <entryId> --write
```

要点：

- 模型上下文只走当前分支，死分叉本来就不进上下文 —— 实测 19 个真实会话裁剪前后 `buildSessionContext()` 输出逐字节相同，**不改变模型看到的历史**，省的是文件体积（实测 1.25 MB / 13.8%）和 `/tree` 的清爽度。
- 改写前先关掉正在用该会话的 pi 进程，否则内存里的旧树会写回去。
- 保留条目按原始行写回；`compaction.firstKeptEntryId` 落在待删分支上时会拒绝改写；指向被删条目的 `context_edit`/`label` 会被丢弃并在报告里列出。

上游为什么一直没有这个功能（1.7.0 仍然 `CURRENT_SESSION_VERSION = 3`，`dist/` 里搜不到 `tombstone` / `deleteBranch` / `pop`）：

- issue [#5366](https://github.com/earendil-works/pi/issues/5366) Support delete branches in session tree —— 维护者 badlogic 2026-06-04 回：可以用 tombstone 方案，但当时在重构、不想动 session 格式，"possibly in the future"，之后再无下文
- issue [#10420](https://github.com/earendil-works/pi/issues/10420) Add leaf-only `pop` to sessions —— 提出只删无子节点的 leaf，正是 Escape 回退的场景
- PR [#9615](https://github.com/earendil-works/pi/pull/9615) `/forget ... --hard` —— 思路与本脚本一致（把会话重写为保留路径），未合并
- issue [#8883](https://github.com/earendil-works/pi/issues/8883) 中文同诉求，被标 duplicate

这些都被项目"新贡献者 issue/PR 自动关闭"策略关掉了，所以 status 是 `closed` 而非"已实现"。
