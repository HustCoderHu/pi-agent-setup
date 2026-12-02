/**
 * 网关模型自动发现 - 从网关的 /v1/models 拉取模型列表并注册给 pi.
 *
 * 背景: pi 不做模型发现, 不读 /v1/models, 也没有
 * CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY 那类开关.
 * 等价能力由扩展 API 的 refreshModels 提供 (pi 内置 llama.cpp 路由器即此实现).
 *
 * 放置: <agent-dir>/extensions/gateway-discovery.ts   (默认 ~/.pi/agent/extensions/)
 *
 * 环境变量:
 *   PI_CPA_BASE_URL   网关地址, 默认 http://localhost:8317
 *   PI_CPA_API_KEY    网关 key, 默认 key
 *   PI_CPA_EXCLUDE    逗号分隔的排除列表 (非 chat 模型), 留空用内置默认
 *   PI_CPA_CONTEXT    发现模型的默认上下文窗口, 默认 1000000
 *   PI_CPA_MAX_TOKENS 发现模型的默认输出上限, 默认 32768
 *   PI_CPA_REASONING  是否把未列入 PI_CPA_NON_REASONING 的模型当作 reasoning 模型, 默认 1; 置 0 关闭
 *   PI_CPA_NON_REASONING 逗号分隔的非 reasoning 模型列表, 留空用内置默认; 支持 thinking 的模型无需登记
 *   PI_CPA_IMAGE      是否把未列入 PI_CPA_TEXT_ONLY 的模型声明为支持图片, 默认 1; 置 0 关闭
 *   PI_CPA_TEXT_ONLY  逗号分隔的纯文本模型列表, 留空用内置默认; 支持图片的模型无需登记
 *   PI_CODING_AGENT_DIR  agent 目录, 决定缓存文件位置
 *
 * 注意: 网关 /v1/models 不返回模态能力, 发现出来的元数据只能靠默认值.
 * 默认把所有发现模型标记为 reasoning 并给出 thinkingLevelMap (与 models.json 里
 * DeepSeek 系列 override 一致), 包含 off 在内的 7 个等级都可切换.
 * 若个别模型确实不支持 thinking, 仍可用 models.json 的 modelOverrides 覆盖回
 * reasoning=false, 或设置 PI_CPA_REASONING=0 全部关闭.
 *
 * 图片能力按"默认支持, 纯文本模型进否定清单"处理: 网关新增模型自动可传图,
 * 只有已知不支持图片的模型需要写进 PI_CPA_TEXT_ONLY (或改 DEFAULT_TEXT_ONLY).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BASE_URL = (process.env.PI_CPA_BASE_URL || "http://localhost:8317").replace(/\/+$/, "");
const API_KEY = process.env.PI_CPA_API_KEY || "key";
const CONTEXT_WINDOW = Number(process.env.PI_CPA_CONTEXT || 1_000_000);
const MAX_TOKENS = Number(process.env.PI_CPA_MAX_TOKENS || 32_768);
// 网关不返回能力信息; 默认视为 reasoning, 不支持 thinking 的模型进否定清单
const REASONING = process.env.PI_CPA_REASONING !== "0";
const DEFAULT_NON_REASONING = ["zhizitech/muse-spark-1.3-contributor"];
// 与 models.json 里 DeepSeek 系列 override 保持一致: off 显式关闭, 显式声明 xhigh/max
const THINKING_LEVEL_MAP = { off: "none", xhigh: "xhigh", max: "max" } as const;
const REASONING_COMPAT = { forceAdaptiveThinking: true } as const;
const PROVIDER_ID = "local-cpa";
// 网关不返回模态能力; 默认按多模态声明, 以下模型实测不接受图片输入
const DEFAULT_TEXT_ONLY = [
	"amdev/DeepSeek-V4-Flash",
	"amdev/Qwen3.8-Flash-Next",
	"nvidia/nvidia-nemotron-3-ultra-550b-a55b",
	"nvidia/nvidia-nemotron-3.5-lightning-30b-a3b",
];

function textOnlyIds(): Set<string> {
	const raw = process.env.PI_CPA_TEXT_ONLY;
	const list = raw === undefined ? DEFAULT_TEXT_ONLY : raw.split(",");
	return new Set(list.map((value) => value.trim()).filter((value) => value.length > 0));
}

function nonReasoningIds(): Set<string> {
	const raw = process.env.PI_CPA_NON_REASONING;
	const list = raw === undefined ? DEFAULT_NON_REASONING : raw.split(",");
	return new Set(list.map((value) => value.trim()).filter((value) => value.length > 0));
}

// 网关侧不是 chat 模型的条目 (直接调用会返回 "not a chat model; call /v1/systemone")
const DEFAULT_EXCLUDE = ["amdev/d3", "amdev/d3-flash", "amdev/Clef"];

// 网关不可用时回退到上次成功的结果, 避免 /model 里整个 provider 消失
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const CACHE_PATH = join(AGENT_DIR, "cache", "gateway-models.json");

function excludedIds(): Set<string> {
	const raw = process.env.PI_CPA_EXCLUDE;
	const list = raw ? raw.split(",") : DEFAULT_EXCLUDE;
	return new Set(list.map((value) => value.trim()).filter((value) => value.length > 0));
}

function readCache(): string[] {
	try {
		const parsed = JSON.parse(readFileSync(CACHE_PATH, "utf8")) as { ids?: unknown };
		return Array.isArray(parsed.ids)
			? parsed.ids.filter((value): value is string => typeof value === "string")
			: [];
	} catch {
		return [];
	}
}

function writeCache(ids: string[]): void {
	try {
		mkdirSync(dirname(CACHE_PATH), { recursive: true });
		writeFileSync(CACHE_PATH, `${JSON.stringify({ baseUrl: BASE_URL, ids }, null, 2)}\n`, "utf8");
	} catch {
		// 缓存只是加速手段, 写失败不影响会话
	}
}

export default async function (pi: ExtensionAPI) {
	const exclude = excludedIds();
	const textOnly = textOnlyIds();
	const nonReasoning = nonReasoningIds();
	const imageDefault = process.env.PI_CPA_IMAGE !== "0";

	pi.registerProvider(PROVIDER_ID, {
		name: PROVIDER_ID,
		baseUrl: BASE_URL,
		apiKey: API_KEY,
		api: "anthropic-messages",
		async refreshModels({ signal }: { signal: AbortSignal }) {
			let ids: string[];
			try {
				const response = await fetch(`${BASE_URL}/v1/models`, {
					headers: { authorization: `Bearer ${API_KEY}` },
					signal,
				});
				if (!response.ok) {
					throw new Error(`gateway /v1/models failed: ${response.status}`);
				}
				const payload = (await response.json()) as { data?: Array<{ id?: string }> };
				ids = (payload.data ?? [])
					.map((entry) => entry.id)
					.filter((id): id is string => typeof id === "string" && id.length > 0)
					.filter((id) => !exclude.has(id));
				writeCache(ids);
			} catch (error) {
				if (signal.aborted) {
					throw error;
				}
				ids = readCache().filter((id) => !exclude.has(id));
				if (ids.length === 0) {
					throw error;
				}
			}

			return ids.map((id) => {
				const reasoning = REASONING && !nonReasoning.has(id);
				return {
					id,
					name: id,
					reasoning,
					...(reasoning
						? { thinkingLevelMap: THINKING_LEVEL_MAP, compat: REASONING_COMPAT }
						: {}),
					input:
						imageDefault && !textOnly.has(id)
							? ["text" as const, "image" as const]
							: ["text" as const],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: CONTEXT_WINDOW,
					maxTokens: MAX_TOKENS,
				};
			});
		},
	});
}
