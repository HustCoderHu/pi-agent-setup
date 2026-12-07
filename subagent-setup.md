# pi subagent 落地记录（npm:pi-subagents）

本机 `~/.pi/agent` 是 `<LLM 仓库>/.pi/agent` 的链接, 两份是同一批文件. 本文记录 **2026-11-28** 在 Windows 上把 subagent 能力装好的完整过程, 含一次失败的自建尝试、最终选型依据, 以及一个只有 Windows 才会踩的 EISDIR 坑. pi coding agent **1.7.0**, 扩展 **pi-subagents 0.90.0**.

2026-12-02 更新: 仓库检出位置随主机不同 (盘符和父目录都不定), 本文用 `<LLM 仓库>` 表示仓库根目录; `~/.pi` 是 `<LLM 仓库>/.pi` 的 symlinkd, 所以 `~/.pi/agent` 就是在仓库里的那份; 插件配置 `extensions/subagent/config.json` 与自定义 agent 都是符号链接回本仓库, 见第十节.

## 一、结论

**不要自建, 用 `npm:pi-subagents`(nicobailon)**. 官方示例目录里那个 `examples/extensions/subagent/` 只是个演示, 缺三个关键能力, 补起来不如直接用现成的.

## 二、为什么放弃自建

最初按官方示例装了 `examples/extensions/subagent/`, 拷贝到 `~/.pi/agent/extensions/subagent/`, 4 个 agent 定义放 `~/.pi/agent/agents/`. 能跑, 但有三个硬缺口:

| 缺口 | 表现 |
|---|---|
| 模型不知道有哪些 agent | `registerTool` 的描述里只有三种模式, 从不列 agent 名单. 不点名就不会用; 猜错才从 `Unknown agent: ... Available agents: ...` 报错里学 |
| 没有运行中视图 | 只能看工具调用块的折叠输出, 看不到子进程实时读了什么、跑了什么命令 |
| 无法介入 | 工具路径靠 Ctrl+C 中断; 但自建的 slash 命令(下面这条)拿不到 signal, 完全没法中断 |

第一点当时补了个 `/agents` 命令, 并把每个 agent 注册成同名命令(`/scout <task>`), 直接调 `runSingleAgent`. 结论是**不划算**:

- `/scout` 虽然确定性 100%(不经过父模型决策), 但命令上下文不提供 `signal`, **Esc 杀不掉子进程**, 只能干等
- 没有任何实时进度, 只有一个 footer `scout running...`
- 为了确定性牺牲掉可观测性和可中断性, 这个交易是亏的

所以上面那套代码已全部删除(本目录里也不再保留, 避免有人误拷回去和新包抢工具名). 教训值得记住: **官方示例是教学材料, 不是产品**.

## 三、安装

```bash
pi install npm:pi-subagents
```

这一步会写 `settings.json` 的 `packages` 数组:

```json
{ "packages": ["npm:pi-subagents"] }
```

包落在 `~/.pi/agent/npm/node_modules/pi-subagents/`. 要求 pi ≥ 1.2.0.

### 配置

配置文件在 `~/.pi/agent/extensions/subagent/config.json`(注意: 这个目录名和当初自建的目录同名, 删掉自建的 `index.ts` 后就只剩配置文件了).

本机只改了一项:

```json
{
  "asyncWidget": false
}
```

理由见第六节: 已经有一个 5-6 行的 HUD footer, 再挂一个 under-editor async widget 会把编辑器挤没. 关掉它不影响 FleetView.

其他值得知道的键(默认值): `fleetView: true`, `fleetViewPlacement: "belowEditor"`(可改 `"aboveEditor"`).

### 必须设的环境变量(Windows 特有, 见第七节)

```
PI_SUBAGENTS_TEMP_ROOT=<常规盘>:\sys_temp
```

用户级环境变量, `setx` 或 `[Environment]::SetEnvironmentVariable(...,'User')`. 不设的话, 在 TEMP 指向非常规盘的机器上子 agent 会跑成功但被判 failed.

设完必须**关掉终端窗口重开**, 在旧窗口里重启 pi 是白忙(详见第七节末 [坑中坑](#坑中坑-环境变量只对新建进程生效)).

## 四、命令面

装完后 `/` 列表里多出这些(节选):

| 命令 | 用途 |
|---|---|
| `/subagents-fleet` | 打开实时检视器: 浏览子 agent、读 transcript、steer、stop |
| `/subagents-steer` | 给运行中的子 agent 发指令 |
| `/subagents-stop` | 停止运行中的子 agent |
| `/subagents-guide [topic]` | 内置指南, topic 含 `overview` `agents` `workflows` `observability` `models` 等 |
| `/subagents-models` `/subagents-profiles` | 模型与配置档 |
| `/subagent-cost` | 子 agent 花费统计(默认不计入本会话 totals) |
| `/subagents-doctor` | 自检 |
| `/run` `/subagents` `/prompt-workflow` | 直接起 run / 管理 / 走 workflow |

### `/run` 怎么点名 agent

`/run` 是唯一能现场指定 agent 的 slash 命令, agent 名就是第一个参数:

```bash
/run worker 修一下这个 bug
/run reviewer[output=review.md] 审一下 diff --fork
/run scout 找一下 auth 入口 --bg
```

- 第一个 token 是 agent 名, 有 tab 补全(从 package / user / project 三处 agent 取). 名字不存在或配置无效会直接报错, 不会退回默认 agent
- 方括号里是内联配置: `output=` `outputMode=` `skill=` `model=` `reads=`
- 尾部 flag: `--bg` 异步, `--fork` 用 fork 上下文
- 没有 `/@agent` 这种提及语法, 也没有 `/worker` 这类把 agent 名直接当命令的写法
- 和直接调 `subagent` 工具等价, 区别只是走 slash 还是走模型决策
- 另外两个也吃 agent 名: `/subagents-refine <agent>`(生成局部 refine overlay)、`/subagents-models [agent]`(看模型映射)

附带的 prompt 模板(prompt, 不是命令): `/council`、`/parallel-review`、`/parallel-research`、`/parallel-cleanup`、`/review-loop`、`/gather-context-and-clarify`.

## 五、内置 agent

| agent | 定位 |
|---|---|
| `scout` | 快速本地侦察, 回结构化上下文 |
| `researcher` | 带来源的 web/文档调研 |
| `evidence-auditor` | 独立核查调研结论是否有证据支撑 |
| `worker` | 实施, 会改文件并自验 |
| `reviewer` | 只读代码审查 |
| `oracle` | 行动前的第二意见, 挑假设、找漂移, 不改文件(`advisor` 是同一角色的 Claude Code 兼容名) |
| `delegate` | 轻量通用委派, 行为接近父会话 |

自定义 agent 放 `.pi/agents/<name>.md`(项目)或 `%USERPROFILE%\.agents\`(全局; pi 1.7 `create` 实测落点, 文档写的 `~/.pi/agent/agents/` 不是落点, 详见第十节), YAML frontmatter 支持 `model:` / `thinking:` / `tools:` / `max_turns:` / `color:` 等. 模型名支持模糊写法(`"haiku"`), 解析不到就继承父会话模型, 不会像官方示例那样因为写死 `claude-sonnet-4-5` 直接崩.

## 六、怎么看运行中 / 怎么介入

**看**:

- FleetView: 编辑器下方常驻, 列出 main + 每个在跑的子 agent, 按启动顺序
- `/subagents-fleet`: 打开检视器, 可读完整 transcript, 新输出自动跟随, 滚上去就暂停跟随
- 也可以直接问: "show active async runs"

**介入**:

- 检视器里 steer / stop
- 命令: `/subagents-steer`、`/subagents-stop`
- 前台 `Agent` 工具调用本身也带 abort(和 pi 其它工具一致的 Ctrl+C 链路)

**和 HUD 的共存**: 不冲突. HUD(`extensions/claude-hud.ts`)用的是 `ctx.ui.setFooter()`, FleetView 用的是 `setWidget()`, 是两个不同区域, 谁都覆盖不了谁. 另外 HUD 的 `render()` 里读了 `footerData.getExtensionStatuses()`, 其它扩展 `setStatus` 的内容会追加一行到 HUD 里.

**全屏 vs regular**: 本机因为 conhost 崩溃改成了 `tuiMode: "regular"`. 官方文档明说 regular 模式下终端接管鼠标滚动, FleetView 的"点行打开""滚轮滚动"不保证可用, 只能用键盘. 想要鼠标就得回 fullscreen.

## 七、坑: TEMP 盘上的 EISDIR(重要)

盘符不是重点: 本节用当时的 `Z:` 举例, `<常规盘>` 指 `realpathSync.native` 能正常工作的盘. 各主机盘符不同, 以实际为准.

### 症状

子 agent 实际干活成功、结果也返回给了父会话, 但 run 的状态是 `failed`:

```json
{ "state": "failed" }
```

`runner.stderr.log`:

```
EISDIR: illegal operation on a directory, realpath
  at withFileLease (src/shared/file-lease.js:89:48)
  at withResultRunLease (src/runs/background/result-files.js:233)
  at publishRunResult (src/runs/background/subagent-runner.js:1740)
```

`events.jsonl` 里跟着一条:

```
Async runner process 19332 exited or disappeared before writing a result.
Marked run failed by stale-run reconciliation.
```

即: 发布结果时崩了 → runner 进程没写出结果 → 被 stale-run 逻辑判定失败.

### 根因

`file-lease.js:89` 用的是:

```js
const absolute = path.join(fs.realpathSync.native(path.dirname(requested)), path.basename(requested));
```

`fs.realpathSync.native()` **在本机用作 TEMP 的盘上对目录直接抛 EISDIR** (当时的盘符是 `Z:`, 各主机不同), 而普通 `fs.realpathSync()` 正常. 最小复现:

```bash
node -e "
const fs=require('fs');
const p=process.env.TEMP;   // 换成你机器上实际存在的目录
try { console.log('native:', fs.realpathSync.native(p)); } catch(e) { console.log('native:', e.code); }
try { console.log('js:', fs.realpathSync(p)); } catch(e) { console.log('js:', e.code); }
"
# native: EISDIR
# js: <TEMP 实际路径>
```

注意要用一个**确实存在**的目录做靶子: 不存在的路径两边都是 `ENOENT`, 复现不出来.

本机 TEMP(Machine 级)是 `Z:\Temp` (`Z:` 只是当时的盘符, 换机器以实际为准). `Z:` 是一个 RAM 盘, 格式化成了 NTFS:

```powershell
Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='Z:'" | Format-List DeviceID,FileSystem,VolumeName,DriveType
# DeviceID : Z:   FileSystem : NTFS   VolumeName : RamDisk   DriveType : 3 (本地固定盘)

fsutil volume diskfree Z:
# Error: A local NTFS volume is required for this operation.
```

它对外自称固定盘 + NTFS, 但驱动不实现部分卷 ioctl (`Get-Volume -DriveLetter Z` 也就查不到它, 那是 Storage 模块的另一套枚举). `realpathSync.native` 走 libuv 的 `uv_fs_realpath`, 底层是 `GetFinalPathNameByHandle`, 这套驱动不支持, libuv 把失败映射成了 `EISDIR`. 普通 `fs.realpathSync()` 是纯 JS 路径处理, 不碰句柄, 所以正常.

### 修复

不碰包代码, 把 pi-subagents 的临时根目录挪到常规盘. `src/shared/types.js:107` 读这个环境变量:

```
PI_SUBAGENTS_TEMP_ROOT=<常规盘>:\sys_temp
```

它决定 `TEMP_ROOT_DIR`, 进而决定 `async-subagent-results` / `async-subagent-runs` / `artifacts` / `chain-runs` 四个目录的位置.

### 验证(看落盘, 不看状态字段)

修完重跑同一类任务, 结果正确, 且:

```
<常规盘>:\sys_temp\
├── async-subagent-runs/<runId>/status.json        "state": "complete"
├── async-subagent-results/
│   ├── output-archives/<runId>.json               存在
│   ├── completion-replay/<runId>.json             存在
│   └── result-leases/                             空(lease 已释放)
└── artifacts/
```

修复前同样的任务是 `state: failed`, 且 `result-leases` 抛 EISDIR.

两条路径都单独验过:

| 路径 | 结果 |
|---|---|
| 前台 `async: false` | 通过, 结果正常发布 |
| 后台 `--bg` / `async: true` | 通过, run 目录落在 `<常规盘>:\sys_temp\async-subagent-runs\<runId>` |

后台那次额外让子 agent 回读了环境变量, 确认: runner 内 `os.tmpdir()` 仍是 `<TEMP 盘>:\Temp`, 而 `PI_SUBAGENTS_TEMP_ROOT` 已继承为 `<常规盘>:\sys_temp`. 这说明 temp root 解析确实绕开了 `os.tmpdir()`, 不是"碰巧没炸".

注意: 环境变量是**进程启动时**读取的, `setx` 之后必须重启 pi 才生效.

### 善后: 残留 mission 会让每次启动都弹警告

修完 temp root 后, 启动时仍可能出现:

```
Warning: [pi-subagents] Failed to acknowledge the mission observer for
'Z:\Temp\pi-subagents-user-<user>\async-subagent-results\<runId>.json'; will retry: EISDIR: ...
```

原因: 修复前那些 failed run 在 `~/.pi/agent/missions/` 里留了 mission 记录, `runs[].asyncDir` 指向老的 Z: 盘路径. 每次启动都要去 ack 这个 observer, 按老路径读结果 → 又撞 EISDIR → 无限重试, 与当前 temp root 无关.

清理(只删 `status: "failed"` 且 asyncDir 指向旧 root 的, completed 的别动):

```bash
# 1) 找出还指向旧 temp root 的 mission
rg -l "pi-subagents-user-<user>" ~/.pi/agent/missions

# 2) mission 正文和索引条目是两處, 都要删
#    missions/projects/<projectHash>/<missionId>.json
#    missions/index/<hash>.json  (用 missionId 反查)
rg -l "<missionId>" ~/.pi/agent/missions/index

# 3) 删旧 temp root
rm -rf "$TEMP/pi-subagents-user-<user>"
```

验完标准: 重新启动 pi, stderr 里 `warn|EISDIR|acknowledge` 一条都没有.

### 坑中坑: 环境变量只对新建进程生效

`setx` / `[Environment]::SetEnvironmentVariable(...,'User')` 只改注册表, **正在运行的 shell 及它派生的进程仍带旧环境**. 判断方法:

```powershell
[Environment]::GetEnvironmentVariable('PI_SUBAGENTS_TEMP_ROOT','User')   # <常规盘>:\sys_temp   <- 注册表已改
$env:PI_SUBAGENTS_TEMP_ROOT                                             # 空             <- 当前窗口没生效
```

`$env:` 为空就说明这个窗口在设变量之前就开着. 必须**关掉窗口重开**, 在 pi 里 `/reload` 或在原窗口 Ctrl+D 重启 pi 都没用 —— 它继承的还是同一个 shell 的旧环境.

实测代价: 没重开窗口就开始用, 新任务仍在 Z: 盘跑, 又生成一条 failed mission, 得重新清一遍.

### 副作用与遗留

- `<常规盘>:\sys_temp` 现在混进了 pi-subagents 的 5 个目录, 和系统 `.tmp`、`.net/` 等挤在一起. 想隔离就改成 `<常规盘>:\sys_temp\pi-subagents`
- 修复前的废料曾留在 `<TEMP 盘>:\Temp\pi-subagents-user-<user>`, 后来已被清掉, 现在不存在, 不用处理
- 这个坑**不只影响 pi-subagents**: 0.90.0 包里 `realpathSync.native` 有 33 处调用 / 17 个文件 (`shared/file-lease.js`、`agents/agents.js`、`missions/store.js`、`runs/background/scheduled-runs.js` 独占 13 处、`runs/shared/worktree*.js` 等), 任何一处碰到 `Z:` 盘路径都会炸. 同理, 任何别的 Node 程序用这个 API 处理 `Z:` 盘也会踩. 把 `TEMP` 整体挪到常规盘更彻底

## 八、换机器怎么做

```bash
# 1) 装包(会写 settings.json 的 packages)
pi install npm:pi-subagents

# 2) 可选配置: 已有 HUD footer 的话, 关掉 under-editor widget
mkdir -p ~/.pi/agent/extensions/subagent
# 再把 subagents/config.json 链接到上面的目录, 命令见 deployment.md
```

Windows 上还要设 `PI_SUBAGENTS_TEMP_ROOT` 指向一个 `realpathSync.native` 能正常工作的盘(用上面第七节的 node 一行命令先验). 然后**关掉终端窗口重开**(环境变量只对新进程生效), 用 `echo $env:PI_SUBAGENTS_TEMP_ROOT` 确认能打出来, 再启 pi.

## 九、还没验的

FleetView 和检视器是 TUI 组件, 只能在交互会话里肉眼确认: 重启 pi 后敲 `/subagents-fleet`, 看列表是否出现, 进一个在跑的 agent 看 transcript 是否实时跟进, 试一次 steer 和 stop.

## 十、自定义 agent 与仓库符号链接

2026-12-02 实测补充.

### 路径

- pi 1.7 的 `subagent({ action: "create" })` 把 user agent 写到 `%USERPROFILE%\.agents\<name>.md`.
  官方 `docs/agents.md` 写的 `~/.pi/agent/agents/` 在本机不是实际落点.
- 项目级仍是 `.pi/agents/<name>.md` (兼容 `.agents/**/*.md`).
- 仓库源文件放 `pi-agent-setup/subagents/agents/<name>.md`, 本机 agent 路径用符号链接指过去, 改仓库即改 agent.

### 建链接

链路是 `subagents/agents/<name>.md` → `~/.agents/<name>.md`, 建链接的命令、权限要求与坑统一见 [`deployment.md`](deployment.md).

- 删旧文件再建: `mklink` 不会覆盖已存在的同名文件, 本机当初是 `rm -f ~/.agents/myge.md` 之后才建成功的.
- 验证: `ls -la ~/.agents/myge.md` 应显示 `lrwxrwxrwx`, `readlink` 指回仓库; `subagent({ action: "get", agent: "myge" })` 能解析.

### myge

`myge` 的 frontmatter, 字段意图, 触发方式, skill / MCP / 扩展的能力边界, 以及扩展或 MCP 变动时的维护矩阵, 单一真源在 [`myge-agent.md`](myge-agent.md). 本节只保留通用的自定义 agent 机制与坑.

### 坑

1. `tools: inherit` 只支持 `~/.pi/agent/settings.json` 的 `subagents.agentOverrides.<name>.tools`; 写在 agent frontmatter 会被当成名为 `inherit` 的工具.
2. 自定义 agent 的 `tools` 是严格 allowlist; 省略时子会话只有 `read/bash/edit/write`.
3. 子会话要用 MCP 必须显式写 `mcp:exa` (或 `mcp:exa/tool`). 给 codemode 也拿不到: 子会话 `searchTools('exa')` 返回 0.
4. 前台子会话不加载 ambient extensions, 后台才有; 因此依赖 ambient 提供的 MCP 工具的 agent 只能后台跑. 前台也无法解析动态虚拟模型 (如 `olm-dsv41f`), 需 pin 静态模型 id 或改用后台.
5. `subagents.*` 设置写 `~/.pi/agent/settings.json`, 改完 `/reload`; `extensions/subagent/config.json` 只放插件自身配置 (如 `asyncWidget`), 不承载 `agentOverrides`.
6. fork 有坑: fork 复制父会话 system prompt (含 `subagent` 工具声明), 但子会话实际注册的工具集来自 agent 解析; 模型按父声明调用 `subagent` 会报 `Tool subagent not found` 并判失败. 当前父会话暴露 subagent/codemode 时不要直接用 fork.

## 十一、开发态: 改用本地 pi-subagents 源码

默认装的是 `npm:pi-subagents` 发布版. 要改它的行为 (例如加 `options.inputFiles`) 就让 pi 直接读本地 clone, 不再走 npm 包.

### 与本仓 `deployment.md` 规则的关系

`settings.json` 是模板拷贝件 (`deployment.md:8`), 不是符号链接, 改它不会污染仓库里的 `settings.example.json`. 因此本地 clone 路径写进本机 `settings.json` 是允许的, 但**不要写回模板** — clone 路径是机器相关的.

### 步骤

```bash
# 1) 装依赖: 仓库版 pi.extensions 指 ./index.ts (源码), 靠 pi 用 jiti 现场转译
cd <本地 pi-subagents clone> && npm install

# 2) 改本机 ~/.pi/agent/settings.json 的 packages, 用绝对路径替换 npm:pi-subagents
#    ["<本地 pi-subagents clone>", "npm:billion-context"]

# 3) 重启 pi (不是 /reload: 包对账在启动时做)
```

未发布版本可能只碰 `index.ts` 就能验: `node --experimental-strip-types --test test/unit/*.test.ts` 与 `npm run typecheck` 都不依赖 pi 本体.

### 必须知道的差异

| | 发布版 | 本地 clone |
|---|---|---|
| `pi.extensions` | `./bundle/index.js` (依赖已打平) | `./index.ts` (源码, 需 `node_modules`) |
| 启动开销 | 直接执行 bundle | jiti 转译 `index.ts` + 351 个 `.ts`, 慢几百 ms |
| 升级 | `pi update --extensions` 自动 | 手动 `git pull` + `npm install` |
| 子会话 runner | 包内自带 | 用仓库根的 `runner-*.mjs`, 仓库改名或挪走会导致后台子会话启动失败 |

### 坑

1. **两份会打架**: `npm:pi-subagents` 必须从 `packages` 去掉, 否则同名 `subagent` 工具注册两次.
2. **没有 `node_modules` 就加载失败**: `@js-temporal/polyfill`、`acorn`、`jiti`、`undici`、`yaml` 五者是运行依赖, 不在 bundle 内联.
3. **clone 比发布版新**: 本机 clone 当前 HEAD 领先已发布 tag 几十个 commit. 调试时先确认问题不是未发布提交引入的.
4. **`pi update --extensions` 不再管它**: 本地路径不复制不拉取, 长期不跟就积累冲突.

### 回退

把 `packages` 里的绝对路径换回 `"npm:pi-subagents"`, 重启 pi, 即回到发布版; 本机 clone 与改动保留在原地, 不丢.

### 上游同步策略

补丁优先做成**新增可选字段** (如 `inputFiles`), 不改既有字段语义 (如 `reads`). 原因: 既有字段的语义已被上游明确决策过 (skill/reads 注入都是 retrieval-led), 改语义的补丁在 rebase 时冲突面大且会被 review 挡回; 新增字段冲突面小, 也留着推回上游的可能.

文档索引: 包内 `docs/agents.md`、`docs/configuration.md`、`docs/tool-reference.md`; 本仓库即本文.

Last updated: 2026-12-06
