# 网关模型自动发现（`/model` 里看不到 amdev / nvidia 的原因与解法）

适用：pi coding agent v1.7.x，Windows + 本地网关（走 `anthropic-messages` 协议的聚合代理）。

结论先行：

1. **pi 没有** `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY` 这类开关，也不读网关的 `/v1/models`。`/model` 只列「已声明 + 有凭据」的模型。
2. 等价能力由扩展 API 的 `refreshModels` 提供（pi 内置的 llama.cpp 路由器就是这么做的）。
3. 落地方式：`<agent-dir>/extensions/gateway-discovery.ts` + `models.json` 的 `modelOverrides`。
4. 坑：扩展注册的模型清单会**整片替换**该 provider 的模型，`models.json` 的 `models` 数组会被冲掉，必须改用 `modelOverrides`。

---

## 0. 前置条件

本包只负责「把网关已有的模型暴露给 pi」，**网关本体不在范围内**。新机器上先确认网关活着：

```bash
curl -s http://localhost:8317/v1/models -H "authorization: Bearer key" | head -c 200
# 期望是 {"data":[{"id":"amdev/...",...}]}
# 连不上就把网关跑起来；网关在别的机器上则设 PI_CPA_BASE_URL
```

两个前提：

- 网关走 `anthropic-messages` 协议（`POST {baseUrl}/v1/messages`），key 由网关提供，本机是字面量 `key`。
- 网关的 `/v1/models` 必须返回 OpenAI 风格的 `{"data":[{"id":...}]}`，扩展只读 `data[].id`；返回别的形状拉不到东西。

---

## 1. 现象

本机网关 `http://localhost:8317` 实际提供 22 个模型，三组：

```
amdev   (11)   amdev/d3  amdev/d3-flash  amdev/Clef  amdev/GLM-5.3-Flash
               amdev/DeepSeek-V4.1-Flash  amdev/DeepSeek-V4-Flash
               amdev/Qwen3.8-27B  amdev/Qwen3.8-Flash-Next  amdev/Gemma-4-31B-IT
               amdev/MiMo-V2.6-Flash  amdev/MiniCPM-V-4.7-35B-A3B
nvidia  (10)   nvidia/nvidia-nemotron-3-ultra-550b-a55b  nvidia/minimax-m3.1-flash  ...
ref-opg  (1)   ref-opg/deepseek-v4.1-flash
```

但 `/model` 里只有 `ref-opg/deepseek-v4.1-flash` 一个。

```bash
# 网关自己知道 22 个
curl -s http://localhost:8317/v1/models -H "authorization: Bearer key" | head -c 200
```

## 2. 为什么

`/model` 的数据源只有四处，**没有任何一处是「问服务端有哪些模型」**：

| 来源 | 说明 |
|---|---|
| 内置目录 | pi 自带的 provider / model 清单，可被 pi.dev 更新覆盖；`pi update --models` 强制刷新 |
| `<agent-dir>/models-store.json` | 目录快照缓存（本机有 `nvidia`、`opencode-go`） |
| `<agent-dir>/models.json` | 用户自定义 provider 和模型 |
| 扩展 `pi.registerProvider()` | 运行时注册，`models` 静态清单或 `refreshModels` 动态发现 |

再按「凭据可用」过滤：`--api-key` > `auth.json` > `models.json` 的 `apiKey` > provider 环境变量。

对照本机：

- `ref-opg/deepseek-v4.1-flash` 能显示：它在 `models.json` 里被显式声明了。
- `nvidia`（pi 内置那个 provider，指向 `integrate.api.nvidia.com`）能显示：环境变量 `NVIDIA_API_KEY` 已设置。**注意它跟网关里的 `nvidia/*` 是两码事**，只是名字撞了。
- 网关里的 `amdev/*`、`nvidia/*` 全部不显示：它们既没被声明，pi 也不会去问网关。

> 排查时容易误判的一点：凭据来源不只有 `auth.json`。本机 `auth.json` 里只有 `opencode-go`，但 `nvidia` 照样能显示，因为走了环境变量。

## 3. 等价替代

pi 没有环境变量开关。文档里唯一相关的能力是扩展的 `refreshModels`：

- 扩展工厂是 async 的，可以在启动时 fetch 远程清单再 `registerProvider`；这种做法对 `pi --list-models` 也生效。
- 清单会变（服务端加了模型）时用 `refreshModels`，pi 在刷新模型时调用它。
- 需要持久化目录快照才用 `context.publish({ persist })`；本地网关这类活服务不必持久化。

## 4. 实现（新机器三步）

### 4.1 放扩展

```bash
mkdir -p ~/.pi/agent/extensions
cp extensions/gateway-discovery.ts ~/.pi/agent/extensions/gateway-discovery.ts
```

Windows PowerShell：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.pi\agent\extensions"
Copy-Item extensions\gateway-discovery.ts "$env:USERPROFILE\.pi\agent\extensions\"
```

扩展行为：

| 环境变量 | 默认值 | 作用 |
|---|---|---|
| `PI_CPA_BASE_URL` | `http://localhost:8317` | 网关地址（末尾斜杠自动去掉） |
| `PI_CPA_API_KEY` | `key` | 网关 key，同时用于 `/v1/models` 和推理请求 |
| `PI_CPA_EXCLUDE` | `amdev/d3,amdev/d3-flash,amdev/Clef` | 逗号分隔的排除列表（非 chat 模型） |
| `PI_CPA_CONTEXT` | `200000` | 发现模型的默认上下文窗口 |
| `PI_CPA_MAX_TOKENS` | `32768` | 发现模型的默认输出上限 |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | 决定缓存文件位置 |

缓存写在 `<agent-dir>/cache/gateway-models.json`，网关拉取失败时用上次结果回退（见第 8 节）。

### 4.2 放 models.json

```bash
cp models.example.json ~/.pi/agent/models.json
```

里面是 provider `local-cpa` 的定义 + 14 条 `modelOverrides`（1 个 ref-opg + 7 个 amdev + 6 个 nvidia），其中 13 条标了 `reasoning: true` 和 `thinkingLevelMap`。只改 `baseUrl` / `apiKey` 就能用；没用到的模型可以整条删。

### 4.3 重启

```bash
pi --list-models
```

期望 `local-cpa` 下有 18 个模型（1 个 ref-opg + 7 个 amdev + 10 个 nvidia）。改完扩展文件用会话内 `/reload`（会走 shutdown → startup，扩展随之重载）；改 `models.json` 不用重启，打开 `/model` 时会重读。

## 5. 坑 1：扩展的模型清单会整片替换 provider

第一版把 7 个 amdev 模型写成 `models.json` 的 `models` 数组，再加扩展，结果：

```
local-cpa  ref-opg/deepseek-v4.1-flash   200K   32.8K   no     ← 原来的 1M / thinking:yes 没了
local-cpa  amdev/GLM-5.3-Flash           200K   32.8K   no     ← 覆盖配置也没了
```

即：扩展 `refreshModels` 返回的清单替换了这个 provider 的模型，`models.json` 里同 provider 的 `models` 数组整体失效（不是按 id 合并）。

正确做法是把「覆盖元数据」写进 `modelOverrides`（按 model id 键控的对象），两边共存：

```json
{
  "providers": {
    "local-cpa": {
      "baseUrl": "http://localhost:8317",
      "api": "anthropic-messages",
      "apiKey": "key",
      "modelOverrides": {
        "amdev/GLM-5.3-Flash": {
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 65535
        }
      }
    }
  }
}
```

验证结果（`pi --list-models`）：

```
local-cpa    amdev/DeepSeek-V4.1-Flash    1M       65.5K    yes    no
local-cpa    amdev/GLM-5.3-Flash          1M       65.5K    yes    no
local-cpa    nvidia/z-ai-glm-5.3-flash    200K     32.8K    no     no
local-cpa    ref-opg/deepseek-v4.1-flash  1M       65.5K    yes    no
```

`modelOverrides` 里没写的模型沿用发现值（200K / 32.8K / `reasoning=false`）。

## 6. 坑 2：`thinkingLevelMap` 与 `off`

`anthropic-messages` + `compat.forceAdaptiveThinking: true` 时，pi 发的是：

```
thinking:      { type: "adaptive", display: ... }
output_config: { effort: "<thinkingLevelMap 映射出来的字符串>" }
```

没有 `forceAdaptiveThinking` 时发的是 `thinking: { type: "enabled", budget_tokens: N }`（这条路径**没测**）。

等级到 effort 的默认映射（源码 `mapThinkingLevelToEffort`）：

| pi 等级 | 默认发送 |
|---|---|
| `minimal` | `low` |
| `low` | `low` |
| `medium` | `medium` |
| `high` | `high` |
| `off` / `xhigh` / `max` / 其它 | `high` |

两个直接后果：

1. **`off` 必须显式映射成 `null`**。否则选择 `off` 会反手发出 `effort: "high"`——「关掉思考」变成「最高思考」。`null` 同时把该档从 `/thinking` 选择器里隐藏。
2. `xhigh` / `max` 是 opt-in：只有映射成字符串才出现。

实测网关对 effort 的接受情况：对 5 个模型（`amdev/GLM-5.3-Flash`、`amdev/DeepSeek-V4-Flash`、`amdev/Qwen3.8-27B`、`nvidia/nvidia-nemotron-3-ultra-550b-a55b`、`nvidia/minimax-m3.1-flash`）逐个发 `minimal` / `low` / `medium` / `high` / `xhigh` / `max` 共 30 次请求，**全部返回正常消息，零 `invalid_request`**。因此映射可以统一写成：

```json
"thinkingLevelMap": { "off": null, "xhigh": "xhigh", "max": "max" }
```

只显式写三档，`minimal`/`low`/`medium`/`high` 走默认映射，避免写死不必要的参数。

> 反复踩到的一点：**限流与超时不能当成「不支持」**。`nvidia/z-ai-glm-5.3-flash` 连续两次 200s 超时，`amdev/DeepSeek-V4.1-Flash` 会报 `All credentials for model ... are cooling down`，这些都是容量/网络问题，与参数合法性无关。判据应该看错误类型：`invalid_request_error` 才是真不支持。

探测命令（照抄可复现）：

```bash
curl -s http://localhost:8317/v1/messages \
  -H "content-type: application/json" \
  -H "x-api-key: key" \
  -H "anthropic-version: 2023-06-01" \
  -d '{"model":"amdev/GLM-5.3-Flash","max_tokens":48,
       "thinking":{"type":"adaptive"},"output_config":{"effort":"xhigh"},
       "messages":[{"role":"user","content":"say ok"}]}'
```

## 7. 网关侧的模型实测

探测方式：`thinking: { type: "adaptive" }` + `output_config.effort: "high"`，配一道必须推理的题（“bat and ball”），`max_tokens: 1024`，看返回 `content` 里有没有 `type: "thinking"` 的块。

现成脚本（在 `scripts/` 下，也可以直接拿到新机器上复验）：

```bash
node scripts/probe-gateway-models.mjs          # 探测全部
node scripts/probe-gateway-models.mjs GLM      # 只探 id 含 GLM 的
```

输出表头为 `model / chat / thinking / tool_use / note`。`thinking` 列显示 `unknown(0)` 时不要直接当“不支持”，同一模型不同档位的字符数波动很大。

**这个方法只能定性，不能定量**：同一模型不同档位的 thinking 字符数从 0 到 2896 大幅波动（GLM 在 `minimal` 下是 0、`medium` 下是 676、`high` 下是 17），所以只有「至少出现过一次 thinking 块」才能当能力依据。

| 模型 | chat | thinking | `tool_use` | 说明 |
|---|---|---|---|---|
| `amdev/GLM-5.3-Flash` | 是 | 是 | 是 | |
| `amdev/DeepSeek-V4.1-Flash` | 是 | 是 | 是 | 容量小，容易限流 |
| `amdev/DeepSeek-V4-Flash` | 是 | 是 | 未触发 | 那次没调工具，不代表不支持 |
| `amdev/Qwen3.8-27B` | 是 | 是 | 是 | pi 真实会话里已验证出 thinking 块 |
| `amdev/Gemma-4-31B-IT` | 是 | 是 | 是 | 可能是多模态，未验证 |
| `amdev/MiMo-V2.6-Flash` | 是 | 是 | 是 | |
| `amdev/MiniCPM-V-4.7-35B-A3B` | 是 | 是 | 是 | 名字像视觉模型，未验证 |
| `nvidia/minimax-m3.1-flash` | 是 | 是 | 未测 | |
| `nvidia/nvidia-nemotron-3.5-lightning-30b-a3b` | 是 | 是 | 未测 | |
| `nvidia/nvidia-nemotron-3.5-super-vl-120b-a12b` | 是 | 是 | 未测 | |
| `nvidia/nvidia-nemotron-3-ultra-550b-a55b` | 是 | 是 | 未测 | |
| `nvidia/stepfun-ai-step-5-preview` | 是 | 是 | 未测 | |
| `nvidia/mistral-large-4-1t-a52b` | 是 | 是 | 未测 | |
| `ref-opg/deepseek-v4.1-flash` | 是 | 是 * | 是 | 短问句 curl 探不到，pi 会话里有 65 个 thinking 块 |
| `nvidia/z-ai-glm-5.3-flash` | 是 | 未知 | 未测 | 两次 200s 超时，未能判定 |
| `nvidia/google-gemma-4-31b-it` | 否 | - | - | `410 Gone`，上游已下线 |
| `nvidia/deepseek-ai-deepseek-v4-flash-0731` | 否 | - | - | `410 Gone`，上游已下线 |
| `nvidia/nvidia-nemotron-3-super-120b-a12b` | 否 | - | - | `410 Gone`，上游已下线 |
| `amdev/d3`、`d3-flash`、`Clef` | **否** | - | - | `not a chat model; call /v1/systemone` |
| `amdev/Qwen3.8-Flash-Next` | **否** | - | - | `/v1/models` 里曾有，调用 `model_not_found`，现已消失 |

\* `ref-opg/deepseek-v4.1-flash` 的探测结果自相矛盾：四种格式（`adaptive+high`、`adaptive+max`、`enabled+2048`、`enabled+8000`、不传 thinking）在短问句下 thinking 字符数全是 0，但同一个模型在 pi 的真实 agent 会话里能落 65 个 thinking 块。结论：探测受提示词形态影响，**不要因为它一次没出块就把 `reasoning` 改成 `false`**；这个模型的配置保持原样未动。

据此 `modelOverrides` 里的划分：

- 会思考的 13 个：`reasoning: true` + `thinkingLevelMap { off: null, xhigh, max }` + `compat.forceAdaptiveThinking: true`
- 三个 `410 Gone` 与 `nvidia/z-ai-glm-5.3-flash`：不标 `reasoning`，沿用发现值
- 非 chat 的三个：扩展的排除列表里，直接不出现

验证：`pi --list-models` 的 `thinking` 列应该是 14 个 `yes`（13 + `ref-opg`），4 个 `no`。

## 8. 网关挂了会怎样

没有缓存回退时，网关不可达 → `refreshModels` 抛错 → 该 provider 的模型**整片消失**，`/model` 里只剩其它 provider：

```
PI_CPA_BASE_URL=http://localhost:9 pi --list-models
provider     model ...
nvidia       google/gemma-3-12b-it ...
（local-cpa 一行都没有）
```

现在扩展会先写缓存再回退，同样的命令仍然列出 18 个 `local-cpa` 模型（元数据取缓存里的 id + `models.json` 的 override）。缓存文件：

```json
{
  "baseUrl": "http://localhost:8317",
  "ids": ["nvidia/google-gemma-4-31b-it", "amdev/GLM-5.3-Flash", "..."]
}
```

缓存里没有元数据是有意的：元数据的唯一权威是 `models.json` 的 `modelOverrides`，缓存只负责「有哪些 id」。

## 9. 验证清单

```bash
# 1) 发现是否生效：应列出 18 个
pi --list-models | grep -c '^local-cpa'

# 2) thinking 列应为 14 个 yes（13 个网关模型 + ref-opg）
pi --list-models | grep '^local-cpa' | grep -c 'yes'

# 3) 模糊搜索单个
pi --list-models amdev

# 4) 端到端跑一次
pi -p "reply with exactly: ok" --model amdev/GLM-5.3-Flash
# 期望输出 ok

# 5) 端到端验证 thinking 真的落进会话
pi -p "What is 17*23? Think then answer." --model amdev/Qwen3.8-27B
# 之后在该会话的 jsonl 里应该能找到 type: "thinking" 的块

# 6) 缓存回退
PI_CPA_BASE_URL=http://localhost:9 pi --list-models | grep -c '^local-cpa'
# 期望仍是 18

# 7) 原始网关清单，核对数量
curl -s http://localhost:8317/v1/models -H "authorization: Bearer key" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.length))"

# 8) 模型能力探测（分钟级，串行）
node scripts/probe-gateway-models.mjs
```

界面里：`/model` 搜 `amdev` 应能选中；`/thinking` 对 GLM 应出现 `minimal/low/medium/high/xhigh/max` 且**没有** `off`。

## 10. 已知不确定项

1. `contextWindow` / `maxTokens` 里只有 `ref-opg` 是原有值，`amdev/*` 是按模型量级推测的；网关内那 10 个 `nvidia/*` 一律 200K / 32.8K。要准确就补 `modelOverrides`——网关的 `/v1/models` 不返回任何元数据。
2. 图像输入未验证，全部按 `input: ["text"]` 处理（被丢图时有占位文本，不会报错）。`Gemma-4-31B-IT`、`MiniCPM-V`、`nvidia/nvidia-nemotron-3.5-super-vl-120b-a12b` 名字看着支持视觉，但没实测。
3. 非 adaptive 路径（`thinking: { type: "enabled", budget_tokens }`）只在 `ref-opg` 上试过（能收，但不出 thinking 块），**没有**在其他模型上验证；因此 `compat.forceAdaptiveThinking: true` 是照抄既有配置 + 双路径中验证过的那一条。
4. 这套依赖扩展文件。禁用扩展后，`models.json` 里只有 `modelOverrides`、没有 `models` 数组，`local-cpa` 会变成空 provider；如果想让它在无扩展时也至少有一个可用模型，可以往 `models.json` 里再放一条 `models` 条目（注意第 5 节的替换行为）。
5. `nvidia/z-ai-glm-5.3-flash` 两次 200s 超时，thinking 能力未知；三个 `410 Gone` 的模型上游已下线，但网关 `/v1/models` 仍然列着，选中会在请求时报错。想彻底避开可以把它们加进扩展的 `PI_CPA_EXCLUDE`。
6. thinking 能力是「至少出现过一次 thinking 块」的定性结论，没有做档位和思考长度的定量校验（同一模型同一档位的字符数波动很大）。
