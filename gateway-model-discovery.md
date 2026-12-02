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

本机网关 `http://localhost:8317` 实际提供 31 个模型，四组（2026-11-30 实测）：

```
amdev      (11)  amdev/d3  amdev/d3-flash  amdev/Clef  amdev/GLM-5.3-Flash
                 amdev/DeepSeek-V4.1-Flash  amdev/DeepSeek-V4-Flash
                 amdev/Qwen3.8-27B  amdev/Qwen3.8-Flash-Next  amdev/Gemma-4-31B-IT
                 amdev/MiMo-V2.6-Flash  amdev/MiniCPM-V-4.7-35B-A3B
nvidia     (9)   nvidia/nvidia-nemotron-3-ultra-550b-a55b  nvidia/minimax-m3.1-flash  ...
zhizitech  (5)   zhizitech/mimo-v2.6-flash  zhizitech/muse-spark-1.3-contributor
                 zhizitech/longcat-2.0  zhizitech/longcat-2.5-free  zhizitech/meta666
无前缀     (6)   503wb2api-dsv4.1f  my-wb2api-dsv41-f  olm-dsv41f  zz-dsv41f
                 zz-hy4-flash-free  hy3
```

但 `/model` 里只有 `models.json` 里显式声明的那几个。

> 注意：`ref-opg/deepseek-v4.1-flash` 这个旧默认模型**已从网关下线**（调用返回 `unknown provider for model`）。当前 `settings.json` 的 `defaultModel` 是 `zz-dsv41f`。

```bash
# 网关自己知道 31 个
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

- `zz-dsv41f` 等能显示：它们在 `models.json` 里被显式声明（或经扩展发现 + `modelOverrides`）。
- `nvidia`（pi 内置那个 provider，指向 `integrate.api.nvidia.com`）能显示：环境变量 `NVIDIA_API_KEY` 已设置。**注意它跟网关里的 `nvidia/*` 是两码事**，只是名字撞了。
- 网关里未被声明/未被扩展发现的模型不显示：pi 不会主动去问网关。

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
| `PI_CPA_CONTEXT` | `1000000` | 发现模型的默认上下文窗口 |
| `PI_CPA_MAX_TOKENS` | `32768` | 发现模型的默认输出上限 |
| `PI_CPA_REASONING` | `1` | 是否把未列入 `PI_CPA_NON_REASONING` 的模型标为 `reasoning` 并附带 `thinkingLevelMap`；`0` 全部关闭 |
| `PI_CPA_NON_REASONING` | `zhizitech/muse-spark-1.3-contributor` | 逗号分隔的非 reasoning 模型；其余发现模型默认 reasoning |
| `PI_CPA_IMAGE` | `1` | 是否把未列入 `PI_CPA_TEXT_ONLY` 的模型声明为支持图片；`0` 全部按纯文本 |
| `PI_CPA_TEXT_ONLY` | 见扩展内 `DEFAULT_TEXT_ONLY` | 逗号分隔的纯文本模型；其余发现模型默认支持图片 |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | 决定缓存文件位置 |

缓存写在 `<agent-dir>/cache/gateway-models.json`，网关拉取失败时用上次结果回退（见第 8 节）。

### 4.2 放 models.json

```bash
cp models.example.json ~/.pi/agent/models.json
```

里面是 provider `local-cpa` 的定义 + 16 条 `modelOverrides`（`zz-dsv41f` + 8 个 amdev + 2 个 zhizitech + 5 个 nvidia），只保留网关 `/v1/models` 不返回的 `contextWindow` / `maxTokens`。reasoning、`thinkingLevelMap`、`compat.forceAdaptiveThinking` 和图片能力全部由扩展默认给出，个别例外写进扩展的否定清单（`PI_CPA_NON_REASONING` / `PI_CPA_TEXT_ONLY`），不再逐模型写进 `models.json`。只改 `baseUrl` / `apiKey` 就能用；没用到的模型可以整条删。

### 4.3 重启

```bash
pi --list-models
```

期望 `local-cpa` 下有 31 个模型（网关现有 34 个减去扩展 `PI_CPA_EXCLUDE` 排除的 3 个非 chat 模型 `amdev/d3`、`amdev/d3-flash`、`amdev/Clef`；网关模型数会变，以实际为准）。改完扩展文件用会话内 `/reload`（会走 shutdown → startup，扩展随之重载）；改 `models.json` 不用重启，打开 `/model` 时会重读。

## 5. 坑 1：扩展的模型清单会整片替换 provider

第一版把 7 个 amdev 模型写成 `models.json` 的 `models` 数组，再加扩展，结果：

```
local-cpa  ref-opg/deepseek-v4.1-flash   1M     32.8K   no     ← 原来的 thinking:yes 没了
local-cpa  amdev/GLM-5.3-Flash           1M     32.8K   no     ← 覆盖配置也没了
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
          "contextWindow": 1000000,
          "maxTokens": 65535
        }
      }
    }
  }
}
```

验证结果（`pi --list-models`，节选）：

```
local-cpa   amdev/DeepSeek-V4.1-Flash    1M       65.5K    yes    no
local-cpa   amdev/GLM-5.3-Flash          1M       65.5K    yes    no
local-cpa   nvidia/z-ai-glm-5.3-flash    200K     32.8K    no     no
local-cpa   zz-dsv41f                    1M       65.5K    yes    no
```

`modelOverrides` 里没写的模型沿用发现值（1M / 32.8K / `reasoning=true` + 7 档 `thinkingLevelMap` + 图片）。个别模型若不支持 thinking，加进扩展的 `PI_CPA_NON_REASONING`（或改 `DEFAULT_NON_REASONING`），不要再用 override 写 `reasoning: false`。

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
| `xhigh` / `max` | 必须显式映射成字符串才出现 |
| `off` | 发 `thinking: { type: "disabled" }`，见下 |

两个直接后果：

1. **`off` 要真正关掉思考，必须映射成非 null（本仓库用 `"none"`）**。pi 选 `off` 时把 `reasoning` 置为 undefined，走 `thinkingEnabled: false`；只有 `thinkingLevelMap.off !== null` 时才会发 `thinking: { type: "disabled" }`（已实测网关返回 200）。写成 `null` 则该档从 `/thinking` 选择器里消失，也不发任何 thinking 参数，模型可能仍按默认思考。
2. `xhigh` / `max` 是 opt-in：只有映射成字符串才出现。

实测网关对 effort 的接受情况：对 5 个模型（`amdev/GLM-5.3-Flash`、`amdev/DeepSeek-V4-Flash`、`amdev/Qwen3.8-27B`、`nvidia/nvidia-nemotron-3-ultra-550b-a55b`、`nvidia/minimax-m3.1-flash`）逐个发 `minimal` / `low` / `medium` / `high` / `xhigh` / `max` 共 30 次请求，**全部返回正常消息，零 `invalid_request`**。因此映射可以统一写成：

```json
"thinkingLevelMap": { "off": "none", "xhigh": "xhigh", "max": "max" }
```

只显式写三档；`minimal` / `low` / `medium` / `high` 走默认映射（`low` / `low` / `medium` / `high`），`off` 只用来触发显式关闭。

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
PI_CPA_PROBE_IMAGE=1 node scripts/probe-gateway-models.mjs  # 额外探测图片输入
```

输出表头为 `model / chat / thinking / tool_use / image / note`（`image` 列仅在 `PI_CPA_PROBE_IMAGE=1` 时实际探测，否则为 `-`）。`thinking` 列显示 `unknown(0)` 时不要直接当“不支持”，同一模型不同档位的字符数波动很大。

**这个方法只能定性，不能定量**：同一模型不同档位的 thinking 字符数从 0 到 2896 大幅波动（GLM 在 `minimal` 下是 0、`medium` 下是 676、`high` 下是 17），所以只有「至少出现过一次 thinking 块」才能当能力依据。

| 模型 | chat | thinking | `tool_use` | 说明 |
|---|---|---|---|---|
| `amdev/GLM-5.3-Flash` | 是 | 是 | 是 | |
| `amdev/DeepSeek-V4.1-Flash` | 是 | 是 | 是 | 容量小，容易限流 |
| `amdev/DeepSeek-V4-Flash` | 是 | 是 | 是 | |
| `amdev/Qwen3.8-27B` | 是 | 是 | 是 | pi 真实会话里已验证出 thinking 块 |
| `amdev/Qwen3.8-Flash-Next` | 是 | 是 | 是 | 之前一度消失，现又可用 |
| `amdev/Gemma-4-31B-IT` | 是 | 是 | 是 | 可能是多模态，未验证 |
| `amdev/MiMo-V2.6-Flash` | 是 | 是 | 是 | |
| `amdev/MiniCPM-V-4.7-35B-A3B` | 是 | 是 | 是 | 名字像视觉模型，未验证 |
| `zz-dsv41f` | 是 | 是 | 是 | 当前默认模型，1M 上下文 |
| `olm-dsv41f` | 是 | 是 | 是 | 未写 override 的 no-slash 模型 |
| `my-wb2api-dsv41f` | 是 | 是 | 是 | 未写 override |
| `503wb2api-dsv4.1f` | 是 | 是 | 是 | 未写 override |
| `zz-hy4-flash-free` | 是 | 是 | 是 | 未写 override |
| `zhizitech/mimo-v2.6-flash` | 是 | 是 | 是 | |
| `zhizitech/muse-spark-1.3-contributor` | 是 | 未知(0) | 是 | 短问句未出 thinking 块，暂不标 reasoning |
| `nvidia/minimax-m3.1-flash` | 是 | 是 | 是 | |
| `nvidia/nvidia-nemotron-3.5-lightning-30b-a3b` | 是 | 是 | 是 | |
| `nvidia/nvidia-nemotron-3.5-super-vl-120b-a12b` | 是 | 是 | 是 | |
| `nvidia/nvidia-nemotron-3-ultra-550b-a55b` | 是 | 是 | 是 | |
| `nvidia/stepfun-ai-step-5-preview` | 是 | 是 | 是 | |
| `nvidia/z-ai-glm-5.3-flash` | 否 | - | - | 两次 200s 超时，未判定 |
| `nvidia/google-gemma-4-31b-it` | 否 | - | - | `410 Gone`，上游已下线 |
| `nvidia/deepseek-ai-deepseek-v4-flash-0731` | 否 | - | - | `410 Gone`，上游已下线 |
| `nvidia/nvidia-nemotron-3-super-120b-a12b` | 否 | - | - | `410 Gone`，上游已下线 |
| `zhizitech/longcat-2.0`、`longcat-2.5-free`、`meta666` | 否 | - | - | `unknown provider for model` |
| `hy3`、`hy4free` | 否 | - | - | 上游 400：不允许该用户类型 / 服务信息缺失 |
| `amdev/d3`、`d3-flash`、`Clef` | **否** | - | - | `not a chat model; call /v1/systemone` |

汇总（2026-11-30 快照，当时网关 31 个）：31 个里 21 个可 chat，其中 20 个能出 thinking 块。

据此扩展的默认划分：

- 会思考的模型：默认 `reasoning: true` + `thinkingLevelMap { off: "none", xhigh, max }` + `compat.forceAdaptiveThinking: true`，无需写进 `models.json`
- `zhizitech/muse-spark-1.3-contributor`：探测未出 thinking，列在扩展 `DEFAULT_NON_REASONING`
- 图片：默认支持，扩展 `DEFAULT_TEXT_ONLY` 里的 4 个模型按纯文本处理（见 7.1）
- 未写 override 的可 chat 模型（`olm-dsv41f` / `my-wb2api-dsv41f` / `503wb2api-dsv4.1f` / `zz-hy4-flash-free` 等）继承扩展默认值（`reasoning: true` + 7 档 + 图片 + 1M/32.8K），可直接切 thinking；若实际不支持，加进 `PI_CPA_NON_REASONING`
- 非 chat 的三个：扩展排除列表里，直接不出现
- 死模型（`410 Gone` / `unknown provider` / `hy*`）：网关 `/v1/models` 仍列着，但选中会在请求时报错；想彻底避开加进 `PI_CPA_EXCLUDE`

验证：`pi --list-models | grep '^local-cpa'` 共 31 行，`thinking` 列 30 个 `yes`（唯一 `no` 是 `DEFAULT_NON_REASONING` 里的 muse-spark），`images` 列 27 个 `yes`（4 个 `no` 是 `DEFAULT_TEXT_ONLY`）。

### 7.1 图片输入实测

判据：向 `POST /v1/messages` 发一张 64x64 纯红 PNG，问 "What color is this image? Answer with one word."。网关/上游返回正常响应即视为接受图片；明确返回 `does not support image input` 或 `multimodal processing is not enabled` 视为不支持。注意 `/v1/models` 两种协议格式和网关 `config.yaml` 都不返回 `input-modalities`，无法自动发现。

实测不支持图片的模型（扩展 `DEFAULT_TEXT_ONLY`）：

- `amdev/DeepSeek-V4-Flash`
- `amdev/Qwen3.8-Flash-Next`
- `nvidia/nvidia-nemotron-3-ultra-550b-a55b`
- `nvidia/nvidia-nemotron-3.5-lightning-30b-a3b`

其余可 chat 模型均接受图片，其中直接答出 `Red` 的有：`zz-dsv41f`、`amdev/DeepSeek-V4.1-Flash`、`amdev/Gemma-4-31B-IT`、`amdev/MiniCPM-V-4.7-35B-A3B`、`zhizitech/muse-spark-1.3-contributor`、`nvidia/stepfun-ai-step-5-preview`、`my-wb2api-dsv41f`、`zz-glm-5.3-flash`、`hy4flash-free`、`olm-dsv41f`、`deepseek-v4-1-flash-261017`。部分 reasoning 模型只返回 thinking 块或 `max_tokens` 截断，但请求被接受，按支持图片处理。

`nvidia/google-gemma-4-31b-it`、`nvidia/nvidia-nemotron-3-super-120b-a12b`、`nvidia/deepseek-ai-deepseek-v4-flash-0731` 已 410 EOL，`zhizitech/longcat-*` / `meta666` 是 unknown provider，不参与能力判定。

## 8. 网关挂了会怎样

没有缓存回退时，网关不可达 → `refreshModels` 抛错 → 该 provider 的模型**整片消失**，`/model` 里只剩其它 provider：

```
PI_CPA_BASE_URL=http://localhost:9 pi --list-models
provider     model ...
nvidia       google/gemma-3-12b-it ...
（local-cpa 一行都没有）
```

现在扩展会先写缓存再回退，同样的命令仍然列出 31 个 `local-cpa` 模型（元数据取缓存里的 id + `models.json` 的 override）。缓存文件：

```json
{
  "baseUrl": "http://localhost:8317",
  "ids": ["nvidia/google-gemma-4-31b-it", "amdev/GLM-5.3-Flash", "..."]
}
```

缓存里没有元数据是有意的：元数据由扩展默认值 + `models.json` 的 `modelOverrides` 决定，缓存只负责「有哪些 id」。

## 9. 验证清单

```bash
# 1) 发现是否生效：应列出 31 个
pi --list-models | grep -c '^local-cpa'

# 2) thinking 列应为 30 个 yes（唯一 no 是 muse-spark）
pi --list-models | awk '$1=="local-cpa" && $5=="yes"' | wc -l

# 2b) images 列应为 27 个 yes（4 个 no 是 DEFAULT_TEXT_ONLY）
pi --list-models | awk '$1=="local-cpa" && $6=="yes"' | wc -l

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
# 期望仍是 31

# 7) 原始网关清单，核对数量
curl -s http://localhost:8317/v1/models -H "authorization: Bearer key" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.length))"

# 8) 模型能力探测（分钟级，串行；加 PI_CPA_PROBE_IMAGE=1 同时测图片）
PI_CPA_PROBE_IMAGE=1 node scripts/probe-gateway-models.mjs
```

界面里：`/model` 搜 `amdev` 应能选中；`/thinking` 对 GLM 应出现 `off/minimal/low/medium/high/xhigh/max` 全部 7 档。

## 10. 已知不确定项

1. `zz-dsv41f` 的 `contextWindow` / `maxTokens` 按用户要求定为 1M / 65.5K；`amdev/*` 是按模型量级推测的；网关内 `nvidia/*` 一律 200K / 32.8K。要准确就补 `modelOverrides`——网关的 `/v1/models` 不返回任何元数据。
2. 图片能力按「默认支持 + `DEFAULT_TEXT_ONLY` 否定清单」处理，依据见 7.1。`/v1/models` 与网关 `config.yaml` 都不返回 `input-modalities`，无法自动发现；新增纯文本模型需要加进 `PI_CPA_TEXT_ONLY` / `DEFAULT_TEXT_ONLY`。未登记的新模型会先被标为支持图片，传图时由上游报错。
3. 非 adaptive 路径（`thinking: { type: "enabled", budget_tokens }`）**没测**；`compat.forceAdaptiveThinking: true` 是照抄既有配置 + adaptive 路径验证过的那一条。
4. 这套依赖扩展文件。禁用扩展后，`models.json` 里只有 `modelOverrides`、没有 `models` 数组，`local-cpa` 会变成空 provider；如果想让它在无扩展时也至少有一个可用模型，可以往 `models.json` 里再放一条 `models` 条目（注意第 5 节的替换行为）。
5. `nvidia/z-ai-glm-5.3-flash` 两次 200s 超时，thinking 能力未知；三个 `410 Gone` 模型上游已下线、`zhizitech/longcat-*` / `meta666` 返回 `unknown provider`、`hy3` / `hy4free` 上游 400，但网关 `/v1/models` 仍然列着，选中会在请求时报错。想彻底避开可以把它们加进扩展的 `PI_CPA_EXCLUDE`。
6. thinking 能力是「至少出现过一次 thinking 块」的定性结论，没有做档位和思考长度的定量校验（同一模型同一档位的字符数波动很大）。
7. `zhizitech/muse-spark-1.3-contributor` 短问句探测 thinking 为 0，但同表其它模型也出现过短问句为 0、真实会话有块的情况（见 `ref-opg` 历史），所以未标 `reasoning` 只是保守处理，不代表一定不支持。
