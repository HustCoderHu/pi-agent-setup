# billion-context 配置记录（换机器用）

`billion-context`（包名与 CLI 都叫 `bili`）是 pi 上的上下文压缩层，内核 ACP（Active Context Pruning）。它把长会话按 `mNNNNN` 引用切成**可逆块**：原文折成摘要留在上下文里，需要细节时用 `decompress` 取回。本目录的这份文档记录本机从 0 装起来的完整过程、实测代价、以及踩过的坑。

实测环境：Windows + Node v24.16.0 + pi（provider `local-cpa`，模型 `ref-opg/deepseek-v4.1-flash`），bili `0.1.217`（commit `20f1e3c5f`）。

| 文件 | 用途 | 新机器放到哪里 |
|---|---|---|
| `billion-context-setup.md` | 本文档：安装、配置、三档提示词代价、触发时机、资源、验证、坑 | 只读参考，不用拷 |
| `billion-context.example.json` | 本机姿态的配置样例（限流 + `lean` 提示词包 + 压缩阈值 + 存储迁移到 D 盘） | `~/.config/billion-context/billion-context.json` |

## 1. 它是什么，不是什么

**是**：跑在 pi 进程内的插件。注入 4 个工具（`compress` / `decompress` / `search_context` / `acp_status`，另有 `acp_retrieve`；`acp_retire` / `acp_restore` / `acp_rewrite` 默认关），由模型自己决定何时压什么；历史只追加、块可逆、后来者按增量压。

**不是**：不是云服务。没有账号、没有 API key、没有遥测、没有定价。摘要由**你自己的模型**写，检索是**纯词法**（`search_context` 的重排也只是词项重叠，不是语义检索），存储是本地 SQLite。日志里的 `[exposure]` 是本机日志，不是上报。

出站请求只有几条 fail-open 的自检：npm registry 版本检查（`ACP_AUTO_UPDATE`，约 3 分钟一次）、advisories、release notes、`auto-update-policy.json`。

**与 pi 内置 compaction 的关系**：bili 挂 pi 的 `session_before_compact` 回调，主动**取消** pi 的 threshold / overflow 压缩，把触发权收回自己手里；手动 `/compact` 仍留给用户。所以两者不是二选一，是 bili 接管、pi 兜底。本机把 pi 的 `compaction.enabled` 打开了（原来为 `false`），作为 bili 之外的保险。

## 2. 安装（新 Windows 从 0）

前置：Node >= 22.5（满足则用内置 `node:sqlite`，不必下载 11MB 的 `better-sqlite3` 预编译包）、pi 已可用。

```bash
node -v                      # 期望 v22.5 以上
npm install -g billion-context
bili --version               # 期望 0.1.217 或更新
bili plugin install pi
```

`bili plugin install pi` 做的事是往 `~/.pi/agent/settings.json` 的 `packages` 里加一条 `npm:billion-context`，由 pi 在**下次启动**时 materialize。装完 `packages` 长这样：

```json
"packages": ["npm:pi-subagents", "npm:billion-context"]
```

维护命令：

```bash
bili plugin list pi                          # 看 lane 状态
bili plugin update pi                        # 升级
pi update --extension npm:billion-context    # 等价升级路径（host-managed）
bili plugin remove pi                        # 解绑
npm uninstall -g billion-context             # 彻底删除
```

## 3. 配置

**路径**：`bili --help` 第一行会打印实际读取的文件。Windows 默认是

```
C:/Users/<用户名>/.config/billion-context/billion-context.json
```

解析优先级：**环境变量 > 本次配置文件 > 内置默认**。

**不要写明文 key。** 配方里只放"指向"：`apiKeyEnv`（环境变量名）或 `credentialRef`（凭据库条目），两者恰好一个。真凭据单独存 `<config>.summary-credentials.json`。

`billion-context.example.json` 的内容：

```json
{
  "logFile": "D:/softwares/coding/LLM/billion-context/state/bili.log",
  "sessions": {
    "dir": "D:/softwares/coding/LLM/billion-context/sessions",
    "max": 64,
    "residentMaxBytes": 4294967296,
    "hardMaxBytes": 268435456,
    "warmMax": 0,
    "gc": {
      "enabled": true,
      "maxAgeDays": 28
    }
  },
  "storage": {
    "walJournalSizeLimitBytes": 67108864
  },
  "compress": {
    "promptPack": "lean",
    "nudgeGrowthTokens": 80000,
    "maxContextLimit": "18.2%",
    "emergencyThresholdPercent": "30%",
    "minPressureBenefitTokens": 30000,
    "ccr": {
      "enabled": true
    }
  }
}
```

`logFile` 和 `sessions.dir` 是本机磁盘路径，换机器要改，见下面"存储位置迁移"。

| 键 | 默认 | 本机值 | 作用 |
|---|---|---|---|
| `sessions.max` | 256 | 64 | 缓存多少个**会话槽**（LRU），不是并发数。子代理、lane、fork 都各占一槽 |
| `sessions.residentMaxBytes` | 4 GiB | 4 GiB | 常驻缓存的**上限**，装的是"解码后的会话状态"估算字节：消息对象（含工具结果正文）、压缩块、引用谱系、`prefix-affinity`。不含 CCR 原文（默认落盘后折叠，除非 `BILI_SESSION_CONTENT_STORE_PIN=1`）。计的是解码后大小，通常是原文的 3-5 倍 |
| `sessions.hardMaxBytes` | 等于 `residentMaxBytes` | 256 MiB | 单会话真正超过这个才动手 | 
| `sessions.warmMax` | 0 | 0 | 启动预热几个会话，`warmMaxBytes` 默认 64 MiB |
| `sessions.gc` | 关 | `{ "enabled": true, "maxAgeDays": 28 }` | 会话清理。默认**关闭**，删除条件保守到几乎不会误伤，见第 6 节 |
| `storage.walJournalSizeLimitBytes` | 0（不截断） | 67108864（64 MiB） | WAL 软上限，只在 checkpoint 后生效。默认 0 表示让 SQLite 自己长 |
| `logFile` | `<stateDir>/bili.log` | `D:/.../bili.log` | 日志文件路径，10 MB 轮转。**顶层键**，不在 `sessions` 或 `compress` 里 |
| `sessions.dir` | `<dataDir>/sessions` | `D:/.../sessions` | 会话记录、`index.db`、CCR 内容存储所在目录。**它就是 `index.db` 那一层**，不是上层的 `billion-context/`，填的时候别多套一层 `sessions` |
| `compress.promptPack` | 默认包 | `lean` | 换一套注入的提示词，见第 4 节 |
| `compress.nudgeGrowthTokens` | 50000 | 80000 | 增量压缩的步长。同时压平内核的 `nudge.growthFloor` 和 `nudge.growthCap`，见第 5 节 |
| `compress.maxContextLimit` | `"75%"` | `"18.2%"` | 压力带阈值，占**有效窗口**比例。1M 窗口下 `"75%"` 折合 700,848，对 270k 级别的长会话等于永久关闭；`"18.2%"` 折合 170,072 |
| `compress.emergencyThresholdPercent` | `"95%"` | `"30%"` | 超大工具输出截断线，必须 >= `maxContextLimit`。`"30%"` 折合 280,339，刚好压在历史峰值上方 |
| `compress.minPressureBenefitTokens` | `max(5000, 上限×1%)` | 30000 | 压力档防抖阀。**默认值跟着 `maxContextLimit` 走**：上限从 75% 压到 18.2% 后，默认会从 7,008 掉到 5,000，所以必须显式写，否则折叠反而更碎 |
| `compress.ccr.enabled` | 代理模式 true / 插件模式关 | `true` | 超大工具结果换成占位符，用 `acp_retrieve` 取回原文。**插件模式必须显式写**，否则不武装，见第 6 节 |

`"18.2%"` 和 `nudgeGrowthTokens: 80000` 是配对的：折后基线约 36k + 步长 80k = 116k，压力线 170,072，间距约 54k —— 日常靠增长档自然折，压力带只在单轮暴涨时兜底。注意这里的百分比**不是硬上限**，硬墙是 `compress.modelContextLimit`（默认取模型声明的窗口，同时是 usage 分母和 preflight 截止线）。

`sessions.max` 只约束**空闲**缓存态，活跃 / in-flight 会话不会被淘汰。本机把 `residentMaxBytes` 留在默认 4 GiB、`hardMaxBytes` 显式压到 256 MiB：前面那个是"缓存能占多少"，后面那个是"单个会话多胖就该断臂"。这是 per-process 的，多个客户端同时跑会叠加。

### 参数单位：五类，写法不能混

| 类型 | 正确写法 | 相关键 |
|---|---|---|
| 比例 | `0.182` 或 `"18.2%"` | `maxContextLimit`、`emergencyThresholdPercent`、`outputHeadroomMaxPct` |
| token（十进制） | 裸数字，如 `80000` | `nudgeGrowthTokens`、`minPressureBenefitTokens`、`tierNudgeTokens.*`、`preserveRecentTokens` |
| 字符 | 裸数字，如 `20000` | `minCompressRangeChars`、`maxSummaryLength`、`minSummaryLength` |
| 字节（二进制） | 裸数字，如 `67108864` | `sessions.*Bytes`、`storage.walJournalSizeLimitBytes` |
| 条数 | 裸数字，如 `64` | `sessions.max`、`preserveRecentMessages`、`maxEstimateHoldRounds` |

三条硬规则：

1. **只有 `modelContextLimit` 接受绝对 token**（`1000000` 或 `"100%"`，走 `resolveContextLimitValue`）。`maxContextLimit` / `emergencyThresholdPercent` / `outputHeadroomMaxPct` 只吃比例 —— `parsePercent` 对数字**原样返回**，写 `170000` 等于 17000000%，判定 `usage >= 170000` 永远为假，压力带静默失效，只留一条校验警告。
2. **不支持 `k` / `M` 后缀**。`"80k"` 走 `Number("80k")` = `NaN`，同样是静默失效。所有数值键必须是裸 JSON 数字，不要加引号。
3. **字符 ≠ token**。英文约 4 字符/token，中文约 1-2。`maxSummaryLength` 默认 20000 是**字符**：中文会话约合 10-20k token，英文只有 5k，同一份配置在两个语种下容量差 2-4 倍。

校验不通过只是警告，不拒绝配置：

```js
console.warn(`[acp-kernel] Config validation warnings: ${errors.join("; ")}. Thresholds may not fire correctly.`)
```

所以 `minContextLimitPct`（内核默认 0.45，没有暴露成配置键）恒大于你的 `maxContextLimitPct` 时，每轮都会刷一条 `nudge.minContextLimitPct must not exceed nudge.maxContextLimitPct` —— 纯噪音，阈值照常生效。

另外 `nudgeGrowthTokens` 会把内核的 `nudge.growthFloor` 和 `nudge.growthCap` **同时**设成这个值，而内核的派生逻辑是 `min(cap, max(floor, window × growthRatio))`，两者相等时结果恒等于它本身 —— 所以步长与窗口大小无关，是固定值，这就是文档里说的"flattens the adaptive band"。

### 三种可选姿态

| 姿态 | 写法 | 适用 |
|---|---|---|
| 默认（什么都不配） | 空文件或不创建 | 先观察，别急着调 |
| 本机（限流 + lean + 80k 步长） | 见上面 example | 会话多、想省常驻 token，且接受 80k 的折叠间隔，见第 4、5 节 |
| 完全透明 | `{"passthrough": true}` | 只要它的代理/网关能力，不要任何注入 |

### 存储位置迁移（把数据挪出 C 盘）

`index.db` 是唯一持久副本，而且增长快：会话越用越大，开了 `ccr` 之后原文只进不出。想换盘的话，四个位置里有两个能用配置改、两个只能靠目录链接。

| 位置 | 默认 | 能否用配置 | 相应键 |
|---|---|---|---|
| 会话索引 | `<dataDir>/sessions` | 能 | `sessions.dir`（env `BILI_SESSIONS_DIR`） |
| 日志 | `<stateDir>/bili.log` | 能 | `logFile`（env `ACP_LOG_FILE`） |
| 状态目录其余 | `<stateDir>` | **不能** | 源码里 `stateDir()` 写死，只能 junction |
| CA 证书 | `<dataDir>/ca` | **不能** | 源码里 `caDir()` 写死，只能 junction |

其中 `<dataDir>` = `~/.local/share/billion-context`，`<stateDir>` = `~/.local/state/billion-context`，Windows 下是 `C:/Users/<用户名>/.local/...`。

`dist/agent/pi-native.js` 里确认 `sessions.dir` 的语义：

```js
function sessionsDir(){
  const env = process.env.BILI_SESSIONS_DIR;
  if (env && env.length > 0) return path.resolve(env);
  const fromFile = sessionsDirFromConfigFile();
  if (fromFile !== undefined) return fromFile;
  return path.join(dataDir(), "sessions");
}
```

迁移会话索引（库可以开着做，用 SQLite 自己的一致快照）：

```bash
mkdir -p D:/softwares/coding/LLM/billion-context/sessions

node -e "
const {DatabaseSync}=require('node:sqlite');const fs=require('fs');
const src='C:/Users/<用户名>/.local/share/billion-context/sessions/index.db';
const dst='D:/softwares/coding/LLM/billion-context/sessions/index.db';
if(fs.existsSync(dst))fs.unlinkSync(dst);
const db=new DatabaseSync(src,{readOnly:true});
db.exec(\"VACUUM INTO '\"+dst+\"'\");
db.close();"
```

`VACUUM INTO` 一举两得：在库还开着时取到一致快照（只读事务能看到 WAL 里已提交的数据），同时把 WAL 折进去、文件压实。本机 7,090,176 字节压实到 6.8 MB。校验：

```bash
node -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('D:/softwares/coding/LLM/billion-context/sessions/index.db',{readOnly:true});
console.log(db.prepare('PRAGMA integrity_check').get());
db.close();"
```

剩余两处没有配置键，用 junction（Windows 目录联接，不需要管理员权限）：

```bash
mkdir -p D:/softwares/coding/LLM/billion-context/state D:/softwares/coding/LLM/billion-context/ca

mv ~/.local/state/billion-context/* D:/softwares/coding/LLM/billion-context/state/
rmdir ~/.local/state/billion-context
powershell -NoProfile -Command "New-Item -ItemType Junction -Path 'C:/Users/<用户名>/.local/state/billion-context' -Target 'D:/softwares/coding/LLM/billion-context/state'"

mv ~/.local/share/billion-context/ca/* D:/softwares/coding/LLM/billion-context/ca/
rmdir ~/.local/share/billion-context/ca
powershell -NoProfile -Command "New-Item -ItemType Junction -Path 'C:/Users/<用户名>/.local/share/billion-context/ca' -Target 'D:/softwares/coding/LLM/billion-context/ca'"
```

**时序**：配置在下次启动才读。从改完配置到重启之间产生的压缩只会写进旧库，要带上就在重启前再跑一次上面的 `VACUUM INTO`。

**验证**：重启后 `D:/.../sessions/` 里应出现 `index.db-wal` 和 `index.db-shm`（说明 D 盘成了活库）；`C:/.../share/billion-context/sessions/` 的时间戳不再变化；`acp_status` 里的 `blocks` 至少等于快照时的数量（本机 6）。旧目录确认无用后再删。

**回滚**：`rmdir` 对 junction 只删链接、不动真实内容：

```bash
cmd //c rmdir "C:\Users\<用户名>\.local\state\billion-context"
```

然后把配置里 `sessions.dir` 和 `logFile` 两行删掉，回到默认。

**一个坑**：`sessions.dir` 指向一个已存在的文件时，bili 会拒绝启动并明确报错，不静默回退到默认盘（防止数据又被写回快满的盘）。所以填之前确认那个路径是目录。

### 启动完整性自检开关（`BILI_STORAGE_QUICK_CHECK`）

bili 默认在每次打开 `index.db` 时、迁移前跑一次 `PRAGMA quick_check`，只有 `<sessions.dir>/index.db.chk` 缓存的 verdict 命中时才跳过。库大、页缓存冷、盘慢时（HDD 上 96 MB 库实测 30-50 s）启动会卡在 100% 磁盘 IO。该开关默认 `on`，设置 `BILI_STORAGE_QUICK_CHECK=0` 可跳过这次自检：

```powershell
[Environment]::SetEnvironmentVariable("BILI_STORAGE_QUICK_CHECK", "0", "User")
```

等价的 cmd 写法：

```cmd
setx BILI_STORAGE_QUICK_CHECK 0
```

验证（直接读注册表，不依赖当前 shell 的环境）：

```powershell
(Get-ItemProperty -Path "HKCU:\Environment" -Name BILI_STORAGE_QUICK_CHECK).BILI_STORAGE_QUICK_CHECK
# 0
```

注意：

- 只对**新启动**的进程生效。已运行的 pi 和旧终端里派生的进程仍带旧环境，必须重启 pi，必要时关掉终端窗口重开。
- 这是用户级变量（`HKCU\Environment`），不是系统级；不要加 `setx /M`。
- 跳过的是启动自检，不是写入路径。坏页在启动时不再被发现；需要校验时用 `bili storage backup`，或停掉所有 pi 后离线跑 `PRAGMA integrity_check`。
- bili 还会在 `<sessions.dir>/index.db.chk` 缓存上次 `quick_check` 通过的 verdict：只有 db/wal 的 size+mtime、schema 都没变，且没有其他 live writer 时才命中。多开 pi 时缓存经常失效，每次启动都会重扫；这时 `BILI_STORAGE_QUICK_CHECK=0` 的效果最明显。
- 官方说明见 bili `docs/configuration.md` 的 `BILI_STORAGE_QUICK_CHECK` 条目（#4175）。

## 4. 提示词成本：三档，代价各不相同

装完之后每请求都会多一段固定开销：工具定义 + 契约提示词 + 每条消息上的 `<acp>` 标记，本机实测 **outbound 比 inbound 多约 14.5 KiB**（`local` 处理耗时 163-404ms）。想削这段，有三档。

### 档 1：`compress.promptPack: "lean"`（本机采用）

把 4 个工具的定义换成单行版，清空 pi adapter 的 `promptSnippet` / `promptGuidelines`，把摘要契约搬到顶层精简段，同时**置空**分层说明、哲学段、何时该压/不该压、tier2/tier3、上下文分解表、throttle 重试段。

要说清楚：`lean` 不是"只换工具描述、规则保持默认"。默认包里那条完整的 `HOW TO COMPRESS`（含 INTEGRITY / KEEP VERBATIM / DROP / PRIORITY）**确实还在**，搬到了顶层；但分层哲学与压缩时机判断被删掉了，压缩策略更依赖你自己的判断。

### 档 2：`compress.injectTool: false` + `compress.injectNudge: false`

彻底不注册 ACP 工具，也不再注入增长提醒。代价是失去主动压缩、`decompress` 和 `acp_status`，只剩 preflight / emergency 的自动压缩。功能上接近 passthrough，但代理仍然在算 token。

### 档 3：`passthrough: true`

整层透传，一个字节都不注入。本机验证过：开启后重发会话时 `processTurn` 日志**完全消失**，本会话也不再出现在 `/__bili/sessions` 的列表里。适合"只要代理/网关、不要优化"的场合。

三个容易搞反的开关：

- `BILLION_CONTEXT_PLUGIN=0` 不是关掉注入，是**恢复 wire 层注入**，方向反的
- `pi.inline: false` 只是换运行姿态（换成独立代理进程），不省提示词
- `pi.commands: false` 只关掉斜杠命令

## 5. 它什么时候压缩（五档）

| 档 | 触发条件 | 默认阈值 | 谁来写摘要 |
|---|---|---|---|
| 主动 | 模型自己判断，调 `compress` | ---- | 同一轮 assistant 输出里的 tool_call 参数，**零额外请求** |
| 增长提醒 | 上次压完以来新增够多 | `nudgeGrowthTokens`（默认 50000，本机 80000）；增长门 = `max(20000, 0.45 × 步长)` = 36000 | 模型 |
| 压力带 | 上下文占有效窗口的比例 | 默认 `compress.maxContextLimit` `"75%"`，本机 `"18.2%"`（折合 170,072）；绕过增长门，但需 `minPressureBenefitTokens`（本机 30000）才划算 | 模型 |
| 紧急 | 逼近上限，先截断大工具输出 | 默认 `emergencyThresholdPercent` `"95%"`，本机 `"30%"`（折合 280,339）；必须 >= `maxContextLimit` | 模型 |
| 硬墙 | 超过 `modelContextLimit` | 折完还超就快速失败，不发上游 | ---- |

运行时的判据在日志里长这样：

```
nudge idle: usage=7% (67534/934465), growth=576/36000 (ref=64825, interval=80000), pendingT1=...
processTurn: 153 msgs, renderTags=text-only, 33 text tagged, 0 tool tagged
request: 246 msgs, inbound=517.4KiB, outbound=237.2KiB, local=177ms, view=ws-expanded
[acp-usage] input=68090 cached=67456 (cache hit 99%)
```

`growth=A/B` 里 A 是上次压缩以来的增量，B 是增长门，`interval` 是步长。改完 `nudgeGrowthTokens` 后 B 和 `interval` 必须都变，否则配置没生效。`usage=7%` 说明绝大部分会话根本到不了压缩阈值，这时 bili 的价值只剩缓存归因和超窗兜底。

### 五档的共同点：压的永远是增量

不管哪一档触发，候选池都是引擎每轮算好的 `compressible` 区间（日志里列成 `compressible ranges (N, oldest first)`）。已经折叠成块的内容**不在候选里** —— 要改旧块的摘要得显式开 `compress.blockOps`（默认关，开了才注入 `acp_rewrite` / `acp_retire` / `acp_restore`，代价约 +0.7k token/请求）。

各档的真正差别只在**批量**和**频率**：

- 增长档每次压一小片，节奏稳定
- 压力档要压到掉出线以下才停，往往一次吞掉一大片；`minPressureBenefitTokens`（默认 `max(5000, 上限 × 1%)`）是防止"折一点又被顶回去"的高频抖动阀

**真正的全量重压只发生在两处**，都不是 `maxContextLimit`：pi 内置 compaction（把上次保留区一起重摘要，`ρ^k` 衰减的根源）、bili 的 preflight 应急折叠（模型不参与的多轮自动摘要）。

### 压缩对前缀缓存的代价

折一次 = 一次**全量 re-prefill**，因为块之后的所有字节位置都变了。本机实测（同一个会话）：

```
16:53:54  input=117432 cached=109952 (cache hit 94%)          压缩前
16:54:01  input=30614  cached=9344   (cache hit 31%) fold=new  压缩那一轮
16:54:08  input=32954  cached=30592  (cache hit 93%)          已恢复
16:55:28  input=35652  cached=35456  (cache hit 99%)
```

`fold=new` 是 bili 自己打的标记，表示这一轮前缀被打断。全文日志里它的出现次数等于 `blocks` 数。

账：那一轮多付约 14k 全价 token，换来之后每轮少发约 87k token，一轮就回本。所以压缩不是"省不省"的问题，是**频率**问题 —— 这正是把 `nudgeGrowthTokens` 从 50k 调到 80k 的理由：折叠次数降约 1.6 倍，代价是平均上下文每轮多挂约 15k（99% 命中率下按缓存读价，比一次全量 re-prefill 便宜）。

反过来说，bili 把其他所有可能破坏前缀的因素都做成字节稳定的：消息时间戳只在初见时铸一次（deterministic render，不是墙钟）、图片缩放确定性输出、简洁度转向追加在 system 尾部而非头部。设计意图是让**压缩成为唯一的前缀破坏点**。

两个附带的成本项：`nudgeGrowthTokens` 调得**太小**会让 re-prefill 变频繁，总账可能反而上升；而**重启 pi** 本身也会让缓存全冷（日志里 `input=80218 cached=2816 (cache hit 4%)`），代价和一次压缩同量级。

**红线**：步长不能大于模型的**最小窗口**。T1 质量触发需要整整一个步长的可压内容，步长超过窗口就永远凑不齐，增量折叠彻底静默，只剩百分比压力带和 preflight 兜底。1M 窗口配 80k 离红线很远；但中途 fork 到 200k 甚至 128k 的模型时，这个值就得往下调。

## 6. 资源占用（实测）

| 项 | 数值 |
|---|---|
| npm 包 | `unpackedSize` 65.7 MB，47 个文件，运行期依赖只有 `mysql2` + `zod` |
| 磁盘 | 本机已迁到 `D:/softwares/coding/LLM/billion-context/`（见第 3 节）：`sessions/index.db` 压实后 6.8 MB、`state/` 约 534 KB、`ca/` 276 KB。`index.db` 是**唯一持久副本**：默认 `storage.unified` 为 sqlite 且 `jsonWriter` 关，JSON 信封不落盘 |
| 日志 | `bili.log`，10 MB 轮转，`logBudgetBytes` 256 MiB / `logRetentionHours` 48；默认在 `<stateDir>`，可用 `logFile` 改 |
| 内存 | pi 进程实测 RSS 258 MB / Priv 330 MB（含内联引擎）。上限由 `residentMaxBytes` 控，见第 3 节 |
| 网络 | 无云依赖，仅上述 fail-open 自检 |

`archiveAfterDays` 默认 365。清理用 `bili storage gc`，要回收文件空间得加 `--vacuum full`（离线独占写锁，耗时与库大小成正比，先跑 `--dry-run` 看计划）。WAL 默认不截断（本机历史高水位约 55 MB），`storage.walJournalSizeLimitBytes` 可以设软上限，本机 64 MiB，只在 checkpoint 后生效。

`sessions.gc` 默认关闭，这是产品决定不是疏漏：`off by default - session files are user data, no silent deletion policy`。本机开成 `{ "enabled": true, "maxAgeDays": 28 }`。它的删除条件相当保守 —— 空闲超过 `maxAgeDays`、**从未压缩过**、最新请求体不超过 `maxTokens`（默认 1,000,000）三条同时成立才删，压缩过的会话永不删除，每次删除还会写审计日志。所以它碰不到你真正在意的会话。

开了 `compress.ccr` 之后 `index.db` 会只涨不降：设计决定是 `no cap and no eviction, ever`（#1282），原文信封跟着会话生命周期增长，没有任何自动回收机制。要缩只能 `bili storage gc --vacuum full`（SQLite 删行不还页）或删会话。`ccr.minToolTokens` 默认 4000，小于这个的工具结果不动。

## 7. 验证

**启动后日志应出现这三行**（说明是 inline 模式，不起代理进程）：

```
[native-client] bili-native(pi): inline mode - compression runs in-process, no proxy server will be started
[inline] compression engine running in-process (http://billion-context.inline)
[inline] web UI listening on http://127.0.0.1:<随机端口>
```

因为是 inline，**不要去找 8787 / 18787**，那两个端口只在独立代理模式下存在。`bili doctor` 报 `processes: none registered / 0 live` 属于正常。

**查会话数据**（端口在启动日志里，每次不同）：

```bash
curl -s "http://127.0.0.1:<端口>/__bili/sessions?sess=<会话id>"
```

重点看 `blocks`（压缩块数）、`tokensSaved`、`contextTokens`、`cacheHitPct`。

**健康检查**：

```bash
bili doctor        # 期望 "1 ok, 0 stale, 0 frozen, 0 broken"
bili sessions ls   # 列会话与块数
```

## 8. 踩过的坑（实测）

**多实例共享 index.db 会让折叠失效。** 同一个会话被多个 pi 进程写到同一个 `index.db` 时，日志每请求刷：

```
[fold-reconcile] resent history drifted: 151 covered id(s) missing with no anchor match
  - mutation (content edit invalidates content-hash refs, fold silently lost)
  or client-side deletion/truncation (benign, message no longer on the wire) (#1921)
```

bili 的引用是**内容哈希**，字节一变就认不出来。结果是摘要照发、原文也回来，`tokensSaved` 却还在往上走 —— 那个数字是历史累计，不是当前净值。**确认只有一个 pi 进程再观察**；已经失配的块不会自愈，需要重新压一次覆盖。

**配置文件会被外部改写。** 本机遇到过配置被回写成上一版内容，说明有第三个 writer（另一个 pi 实例或旧进程）在写同一份 JSON。改完配置用 `python -c "import json;print(json.load(open(...)))"` 校验，并确认时间戳。

**`bili sessions ls` 会冷加载所有会话**，对"有引用但没持久化块"的会话报警：

```
[persist] ... loaded with N mapped ref(s) but NO persisted blocks (compressions=0)
  - the folded history will replay raw and preflight must rebuild from scratch (#3573)
```

这是信息不是错误，但别在会话活跃时跑。

**外部摘要模型不要走 `anthropic` 协议。** 若配 `compress.externalSummary` 指向 8317 这类网关，`api` 必须写 `"openai"`：实测 `POST /v1/messages` 返回 `choices: []`，拿不到任何内容；`POST /v1/chat/completions` 正常。另外网关 `/v1/models` 里的 `max_input_tokens` 可能全是 200000 的占位值，不代表真实窗口，要在配方的 `models` 表里自己写。

**窗口参数由 pi 传，不用猜。** 日志 `[window] model=... native=1000000 base=1000000` 是实际值；有效窗口 = `native` 减去输出预留（如 1,000,000 - 65,535 = 934,465）。

**`compress.promptPack` 填错会告警但不致命**，且不受 `acknowledgePromptsRisk` 门控。

## 9. 卸载与回滚

```bash
bili plugin remove pi                 # 从 settings.json 的 packages 里摘掉
npm uninstall -g billion-context      # 删包
```

然后手动处理残留：`~/.config/billion-context/`（配置）、`<dataDir>`（会话索引，占空间最大）、`<stateDir>`（日志与注册表）。若按第 3 节做过存储迁移，后两处中一部分已是 junction，删之前先 `rmdir` 掉链接，别顺着链接把 D 盘真实数据删了。

卸载后记得把 `~/.pi/agent/settings.json` 里的 `compaction.enabled` 留着 `true` —— 没了 bili 的超窗兜底，pi 自己的压缩就是唯一保险。

## 一句话结论

bili 的实际价值取决于**会话是否真的长到需要压缩**。`usage` 长期只有个位数百分比、`tokensSaved` 又是 0 的话，它带来的只有每请求十几 KB 的注入和 SQLite 的维护成本 —— 挂一周看数据，不值得就卸掉、把 pi 的 compaction 打开。
