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
 *   PI_CPA_CONTEXT    发现模型的默认上下文窗口, 默认 200000
 *   PI_CPA_MAX_TOKENS 发现模型的默认输出上限, 默认 32768
 *   PI_CODING_AGENT_DIR  agent 目录, 决定缓存文件位置
 *
 * 注意: 发现出来的元数据只有保守默认值 (reasoning=false, 200K/32.8K).
 * 要准确的 contextWindow / reasoning / thinkingLevelMap, 写在 models.json 的
 * modelOverrides 里, 不要在扩展里猜.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BASE_URL = (process.env.PI_CPA_BASE_URL || "http://localhost:8317").replace(/\/+$/, "");
const API_KEY = process.env.PI_CPA_API_KEY || "key";
const CONTEXT_WINDOW = Number(process.env.PI_CPA_CONTEXT || 200_000);
const MAX_TOKENS = Number(process.env.PI_CPA_MAX_TOKENS || 32_768);
const PROVIDER_ID = "local-cpa";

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

			return ids.map((id) => ({
				id,
				name: id,
				reasoning: false,
				input: ["text" as const],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: CONTEXT_WINDOW,
				maxTokens: MAX_TOKENS,
			}));
		},
	});
}
