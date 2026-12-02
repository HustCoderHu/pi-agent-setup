# pi 思考强度（reasoning / thinking level）配置指南

适用：pi coding agent v1.7.x。目标：**新建会话默认使用 `high` 思考强度**，并能在另一台机器上照抄复现。

---

## 1. TL;DR（三步）

1. 打开 agent 目录的 `settings.json`（默认 `~/.pi/agent/settings.json`）。
2. 写入 `defaultThinkingLevel` 和 `modelThinkingLevels`（见下面第 4 节示例）。
3. 重启 `pi`。`settings.json` 只在进程启动时读取（`/reload` 不会重读 settings），已有会话也不会被改动，见第 6 节。

验证：会话内执行 `!echo $PI_REASONING_LEVEL`，应输出 `high`。

---

## 2. 配置文件在哪

| 层级 | 路径 | 说明 |
|---|---|---|
| 用户级（默认生效） | `~/.pi/agent/settings.json` | Windows：`C:\Users\<你>\.pi\agent\settings.json` |
| 用户级（自定义目录） | `$PI_CODING_AGENT_DIR/settings.json` | 设了环境变量时以它为准 |
| 项目级 | `<工作目录>/.pi/settings.json` | 需先授予 project trust；**覆盖**用户级同名键 |

文档统一用 `<agent-dir>` 表示用户级 agent 目录。

---

## 3. 思考强度的合法取值

`off` · `minimal` · `low` · `medium` · `high` · `xhigh` · `max`

- 内置默认是 `medium`。
- 是否有 thinking 能力看 `pi --list-models` 的 `thinking` 列（`yes`/`no`）；`no` 的模型设了也不会有思考块。
- 实际可选档位还受模型自身限制，超出会被 **clamp**（先往上找，找不到再往下找），不会报错。自定义模型可在 `models.json` 用 `thinkingLevelMap` 决定开放哪些档（`null` 表示隐藏该档），详见 pi 文档 `docs/models.md#map-thinking-levels`。
- 实际可选档位由每个模型的 `thinkingLevelMap` 决定。本机现状：发现扩展默认把除否定清单外的网关模型标为 `reasoning`，统一写 `thinkingLevelMap { off: "none", xhigh, max }`，即 `off` 在内的 7 档全开；选 `off` 时 pi 显式发 `thinking: { type: "disabled" }`。个别探测无 thinking 的模型（`zhizitech/muse-spark-1.3-contributor`）由发现扩展的 `DEFAULT_NON_REASONING` / `PI_CPA_NON_REASONING` 排除，不再在 `modelOverrides` 里逐条覆盖。默认映射表与 `off` 的两种写法区别，见 [`gateway-model-discovery.md`](gateway-model-discovery.md) 第 6 节。

---

## 4. 三个相关配置项

最小可用（本机现状，`settings.example.json` 即此内容）：

```json
{
  "$schema": "https://pi.dev/schemas/settings.schema.json",
  "defaultProvider": "local-cpa",
  "defaultModel": "zz-dsv41f",
  "defaultThinkingLevel": "high",
  "enabledModels": ["local-cpa/zz-dsv41f"],
  "modelThinkingLevels": {
    "local-cpa/zz-dsv41f": "high"
  }
}
```

> 当前 `settings.example.json` 实际未设 `enabledModels`（留空 = 全部可用模型都可轮换），只用 `defaultProvider` / `defaultModel` / `defaultThinkingLevel` / `modelThinkingLevels` 四项。

想同时保留备选渠道时再加（前提是该 provider 凭据有效，否则会在第 1 位加载后请求失败）：

```json
"enabledModels": [
  "local-cpa/zz-dsv41f",
  "opencode-go/deepseek-v4.1-flash"
],
"modelThinkingLevels": {
  "local-cpa/zz-dsv41f": "high",
  "opencode-go/deepseek-v4.1-flash": "high"
}
```

| 键 | 类型 | 作用 |
|---|---|---|
| `defaultThinkingLevel` | string | 新建会话的全局默认思考等级 |
| `modelThinkingLevels` | object | **按模型**覆盖启动等级，键为 `provider/modelId` |
| `thinkingBudgets` | object | 覆盖各等级的思考 token 预算（键：`minimal`/`low`/`medium`/`high`）。只接受数字，无内置默认值可参照，**通常不需要设** |

### `modelThinkingLevels` 的键怎么拼

规则是 `` `${provider}/${modelId}` ``，其中 **`modelId` 本身可能含斜杠**：

```
provider            = local-cpa
modelId             = amdev/DeepSeek-V4.1-Flash        ← 很多 modelId 自带斜杠
键                  = local-cpa/amdev/DeepSeek-V4.1-Flash
```

不确定就用 `pi --list-models` 两列原样拼；写错键**不会报错**，只是不生效。

---

## 5. 优先级（高 → 低）

1. CLI `--thinking high`
2. CLI `--model provider/id:high`（`:等级` 简写）
3. `--models <pattern>:high` 或已保存的 scoped model 自带等级
4. `modelThinkingLevels["provider/modelId"]`
5. `defaultThinkingLevel`
6. 内置默认 `medium`

会话内 `/thinking` 改的等级**只写进当前会话记录**，不影响新会话；在 `/thinking` 选择器里按 `Ctrl+S` 才会写回 `modelThinkingLevels`（写的是全局 settings）。

### ⚠️ 两个高频坑

**坑 1：`enabledModels` 非空时，`defaultModel` 被忽略。** 只要不是「继续/恢复上次会话」，pi 直接用列表里的**第一个模型**启动，并从 `modelThinkingLevels` 取该模型的等级。所以目标模型必须放进 `enabledModels` 的第一位，或把 `enabledModels` 整个删掉。

**坑 2：模型 id 过期会让 `defaultThinkingLevel` 完全不生效。** 启动选模型的三步回退是：scoped models（`enabledModels`）→ `defaultProvider`/`defaultModel` → 「第一个有凭据的可用模型」。走到第 3 步时思考等级会退回**内置 `medium`**，你写的 `high` 被忽略。

自查（有 warning 就说明 id 写错了）：

```bash
pi --list-models 2>&1 | grep -i warning
# 正常应无输出；例如会提示：
# Warning: No models match pattern "opencode-go/deepseek-v4-flash"   ← 实际 id 是 deepseek-v4.1-flash
```

`modelThinkingLevels` 的键同理，写错不报错、静默不生效。

### 能不能留空？

能。省略、`[]`、`{}` 三种写法都合法（别写 `null`，schema 不认）。

**`enabledModels` 为空**（`"All available models"` 就是它的默认值）：

- `scopedModels` 变成空 → `Ctrl+P` 和 `/model` 在**全部**可用模型里轮换（`/model` 的范围标识显示 `all`）。
- 启动时才真正按 `defaultProvider`/`defaultModel` 选模型，并在带凭据时使用其思考等级。
- 用 `/model` 选中某模型后按 `Ctrl+S` 保存默认，**不会**自动往 `enabledModels` 里追加（该逻辑只在列表非空时生效）。

**`modelThinkingLevels` 为空**：

- 没有按模型覆盖，启动和手动切模型都取 `defaultThinkingLevel`（切模型时优先级：显式等级 > 该模型的 `modelThinkingLevels` > `defaultThinkingLevel` > 当前会话等级 > `medium`）。
- 注意 `defaultThinkingLevel` 会盖掉你本次会话里用 `Shift+Tab` 临时调的等级——一切模型就被重置回 `high`。

**留空的唯一风险**：若 `defaultProvider`/`defaultModel` 失效或该 provider 没凭据，启动会落到「第一个有凭据的可用模型」，此时思考等级退回内置 `medium`（见坑 2）。所以「两个都留空」的最小可用配置是：

```json
{
  "defaultProvider": "local-cpa",
  "defaultModel": "zz-dsv41f",
  "defaultThinkingLevel": "high"
}
```

**取舍**：

| 你的诉求 | 建议 |
|---|---|
| 配置最小、模型随便切 | 两个都留空 + 保证 `defaultProvider`/`defaultModel` 有效 |
| 只想在少数模型间轮换（`Ctrl+P` 别滚过几十个 nvidia 模型） | `enabledModels` 只列你要的 |
| 不同模型用不同强度（如贵的模型用 `low`） | `modelThinkingLevels` 按模型写 |
| 所有模型统一 `high` | `enabledModels` 可留空，`defaultThinkingLevel: "high"` 即可，`modelThinkingLevels` 删掉 |

---

## 6. 已有会话为什么还是旧等级

会话会把每次模型/思考等级变更记进 session 文件，`--continue` / `/resume` 会**恢复记录值**，不读新配置。所以要：

- 新会话生效：`/new`，或重开 `pi`；
- 当前会话临时生效：`/thinking` 选 `high`；
- 想让当前会话也持久：`/thinking` → `Ctrl+S`。

---

## 7. 三种设置方式对照

| 方式 | 作用范围 | 是否持久 |
|---|---|---|
| 改 `settings.json` 的 `defaultThinkingLevel` / `modelThinkingLevels` | 所有新会话 | ✅ |
| `/thinking` 选择器（或 `Shift+Tab` 循环） | 当前会话 | ❌（除非 `Ctrl+S`） |
| `pi --thinking high` | 本次进程 | ❌ |

---

## 8. 验证

```bash
# 1) 模型是否支持 thinking：看 thinking 列
pi --list-models zz-dsv41f
# provider   model      context  max-out  thinking  images
# local-cpa  zz-dsv41f  1M       65.5K    yes       no

# 2) 会话内（pi 的 bash 工具环境里就有这个上报值）
!echo $PI_REASONING_LEVEL      # → high

# 3) 看编辑器边框颜色 / 自定义 footer 的 think high
```

`PI_REASONING_LEVEL` 是 **pi 上报给子进程的只读状态**（当前生效等级），**不能**用它来设置等级——设了也会被忽略。

---

## 9. `defaultProvider` / `defaultModel` 是什么

- **provider**：接入渠道，决定 API 协议、地址和凭据（`anthropic-messages` / `openai-completions` 等）。
- **model**：该渠道下的模型 id。
- 内置 provider 由 pi 自带目录提供（`pi --list-models` 的 provider 列）；自定义 provider 写在 `<agent-dir>/models.json` 的 `providers` 下。
- 凭据来源优先级：`--api-key` > `auth.json` > `models.json` 的 `apiKey` > provider 环境变量。

本机实际配置（**换机器时要注意**）：

| 项 | 值 |
|---|---|
| `defaultProvider` | `local-cpa` —— 自定义 provider，定义在 `models.json` |
| 它指向 | `http://localhost:8317`，`api: "anthropic-messages"`，本地代理（`name: "cpa"`） |
| `defaultModel` | `zz-dsv41f`（1M 上下文, thinking yes） |
| 其他可用 provider | `openrouter`（`OPENROUTER_API_KEY` 环境变量）、`anthropic`（pi 内置目录，凭据按需 `/login`） |

`models.json` 里这一层的关系：

```json
{
  "providers": {
    "local-cpa": {          // ← 外层键 = providerId，寻址用
      "name": "local-cpa",         // ← 显示名，可省略（省略则等于 providerId）
      "baseUrl": "http://localhost:8317",
      "api": "anthropic-messages",
      "models": [{ "id": "zz-dsv41f" }]
    }
  }
}
```

- **外层键 (`providerId`)**：`defaultProvider`、`--provider`、`modelThinkingLevels` 的 `provider/...` 前缀、`auth.json` 的键、`ctx.model.provider`、`/model` 列表里的 `[provider]` 徽标，全部用它。
- **`name`**：只用于展示（`/login`、`/logout` 提示、bug report 等），解析顺序是 `extension.name ?? config.name ?? base.name ?? providerId`。
- 所以只有外层键能用于 `--provider`、`defaultProvider` 等寻址；`name` 改成别的字符串（比如 `"cpa"`）**不会**让 `--provider cpa` 生效。`name` 改或删都不影响功能。

⚠️ 因为 `local-cpa` 依赖**本机 localhost 上的代理**，所以：

- 代理没起时，`hasConfiguredAuth()` 仍为真（`models.json` 里有 `apiKey`），pi 会照常选这个模型，然后**请求阶段才失败**——不会自动回退到别的 provider。
- 换机器时必须同时提供 `~/.pi/agent/models.json` 和那个代理（`localhost:8317`）；否则请把 `defaultProvider`/`defaultModel` 换成新机器上真实可用的组合，例如：

```json
{
  "defaultProvider": "local-cpa",
  "defaultModel": "amdev/DeepSeek-V4.1-Flash",
  "defaultThinkingLevel": "high"
}
```

---

## 10. 换机器配置清单

1. 安装 pi（`npm i -g @earendil-works/pi-coding-agent`）。
2. 复制 `settings.json` 到新机器的 `<agent-dir>/settings.json`：
   - Linux/macOS：`cp settings.json ~/.pi/agent/settings.json`
   - Windows PowerShell：`Copy-Item settings.json "$env:USERPROFILE\.pi\agent\settings.json"`
   - 目标目录不存在时先 `mkdir -p ~/.pi/agent`（PowerShell：`New-Item -ItemType Directory -Force "$env:USERPROFILE\.pi\agent"`）。
3. 配置模型凭据：`/login`（写入 `<agent-dir>/auth.json`），或在 `models.json` 里写 `apiKey`，或设 provider 环境变量。
4. 若原机器 `modelThinkingLevels` 里的 provider 名/模型 id 不同，按第 4 节改键名。
5. 若 `defaultProvider` 是自定义 provider，复制 `<agent-dir>/models.json`，并确认其 `baseUrl` 在新机器可访问（本机是 `localhost:8317` 代理）。
6. 启动后按第 8 节验证。

`settings.json` 里可以安全移植的键：`defaultThinkingLevel`、`modelThinkingLevels`、`thinkingBudgets`、`defaultProvider`、`defaultModel`、`enabledModels`、`theme`、`tuiMode`。
**不要**直接移植：`deviceId`、`trackingId`、`lastChangelogVersion`、`warnings` 之类与本机/版本相关的键。

---

## 11. 本机现状（2026-11-30 核对）

| 项 | 值 |
|---|---|
| agent 目录 | `C:\Users\Admin\.pi\agent` —— **真实目录**（旧机器上是 junction，新机器不要照抄） |
| 生效配置 | `defaultThinkingLevel: high`；`modelThinkingLevels` 仅 `local-cpa/zz-dsv41f: high`；未设 `enabledModels`（全部模型可轮换） |
| 生效模型 | `local-cpa/zz-dsv41f`（1M 上下文） |
| skills | 走 settings 的 `skills: ["E:/docs/github_repo/LLM/.claude/skills", "!paseo*", "!find-skills", "!database-migrations", "!api-design", "!python-pro", "!git-workflow", "!golang-testing", "!docker-patterns", "!django-patterns", "!python-patterns", "!golang-patterns", "!python-testing", "!backend-patterns"]`，12 个（排除 6 个 paseo* 及 12 个显式停用） |
| 全局指令 | `~/.pi/agent/CLAUDE.md` 符号链接到 `~/.claude/CLAUDE.md` |
| 实测回显 | `LEVEL=high P=local-cpa M=zz-dsv41f` |

移植时注意三点：

1. **junction 不要照抄**。新机器上 `~/.pi/agent` 应是真实目录（`mkdir -p ~/.pi/agent`），否则会指向不存在的路径。
2. **`ref-opg/deepseek-v4.1-flash` 已从网关下线**（`unknown provider for model`），旧配置里的这个默认模型照抄会踩「坑 2」静默退回 `medium`；现用 `zz-dsv41f`。
3. `local-cpa` 依赖本机 `localhost:8317` 代理；代理不在时请求阶段才报错、不会自动回退。要换渠道先 `/login` 拿有效凭据，再把该模型排进 `enabledModels` 第一位。

一条命令自查配置是否真的生效（不依赖界面）：

```bash
pi --print --tools bash 'run: echo LEVEL=$PI_REASONING_LEVEL P=$PI_PROVIDER M=$PI_MODEL'
# 期望：LEVEL=high P=local-cpa M=zz-dsv41f
```

---

## 12. 附录：多行 HUD（可选）

如果想在底部看到 `think high`、绝对上下文 token、缓存命中、工具调用统计等，把本机 `<agent-dir>/extensions/claude-hud.ts` 一起复制到新机器同路径，重启 pi 即可自动发现；`/hud` 切换开/关。

扩展目录也可用 `PI_CODING_AGENT_DIR` 重定位；扩展只依赖 `node:fs` / `node:path`，无需额外安装依赖。
