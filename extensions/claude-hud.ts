/**
 * claude-hud style multi-line footer for pi.
 *
 *   [provider/model[1M]] │ high │ ⏱ 30m │ Cost $2.31 │ out: 205.1 tok/s        56,695 tokens
 *   Context █░░░░░░░░░ 6.0% (57k/1.0M)
 *   ~/proj (main) │ 1 AGENTS.md │ 2 MCPs │ 12 cmds │ 4 skills
 *   ✓ bash ×19 │ ✓ read ×1
 *   Tokens 4.4M (in: 396k, out: 61k, cache: 3.9M)
 *
 * /hud toggles between this footer and the built-in one.
 * 流式期间 footer 上方的 loader 行显示 Claude 式状态: "Meandering… (3m 41s · ↓ 13.1k tokens)".
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const BAR_CELLS = 10;
const REFRESH_MS = 15_000;
const RATE_SAMPLES = 8;
const WORKING_TICK_MS = 1_000;
const WORKING_ROTATE_TICKS = 10;

/** Claude Code 风格的流式loader动词, 每 10 秒换一个. */
const WORKING_VERBS = [
	"Accomplishing", "Actioning", "Baking", "Booping", "Brewing", "Calculating", "Channelling",
	"Churning", "Cluething", "Cocooning", "Concocting", "Cooking", "Crafting", "Creating",
	"Crunching", "Deciphering", "Deliberating", "Determining", "Doing", "Effecting", "Finagling",
	"Forming", "Generating", "Germinating", "Hatching", "Herding", "Honking", "Hustling",
	"Ideating", "Inferring", "Manifesting", "Marinating", "Meandering", "Moseying", "Mulling",
	"Mustering", "Noodling", "Percolating", "Pondering", "Processing", "Puttering", "Reticulating",
	"Ruminating", "Schmoozing", "Shucking", "Simmering", "Smooshing", "Spelunking", "Spinning",
	"Sprouting", "Synthesizing", "Thinking", "Tinkering", "Transmuting", "Vibing", "Wandering",
	"Whirring", "Wizarding", "Working", "Zesting",
] as const;

type Part = readonly [text: string, color?: string];
type Theme = { fg(color: string, text: string): string };
type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: { total: number } };

type Stats = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	tools: Array<{ name: string; count: number; errors: number }>;
	startedAt: number;
};

// ---------- formatting ----------

function tokens(n: number): string {
	if (n < 1_000) return `${n}`;
	if (n < 10_000) return `${(n / 1_000).toFixed(1)}k`;
	if (n < 1_000_000) return `${Math.round(n / 1_000)}k`;
	if (n < 10_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	return `${Math.round(n / 1_000_000)}M`;
}

function windowLabel(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(0)}M`;
	return n > 0 ? `${Math.round(n / 1_000)}k` : "?";
}

function duration(ms: number): string {
	const minutes = Math.max(0, Math.floor(ms / 60_000));
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
	return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Claude 风格时长: 12s / 3m 41s / 1h 2m. */
function elapsedLabel(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1_000));
	const hours = Math.floor(total / 3_600);
	const minutes = Math.floor((total % 3_600) / 60);
	const seconds = total % 60;
	if (hours > 0) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
	if (minutes > 0) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
	return `${seconds}s`;
}

function pickVerb(): string {
	return WORKING_VERBS[Math.floor(Math.random() * WORKING_VERBS.length)]!;
}

/** 粗略估算流式输出 token: ASCII 约 4 字符/token, 非 ASCII 约 1 字符/token. */
function approxTokens(text: string): number {
	let n = 0;
	for (const ch of text) n += ch.charCodeAt(0) < 128 ? 0.25 : 1;
	return n;
}

function money(value: number): string {
	if (value === 0) return "$0";
	return `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}

/** ⏱ renders double-width in most terminals; everything else we print is narrow. */
function cellWidth(text: string): number {
	let width = text.length;
	for (const ch of text) if (ch === "⏱") width += 1;
	return width;
}

function plain(parts: readonly Part[]): string {
	return parts.map(([text]) => text).join("");
}

function joinParts(parts: readonly Part[], theme: Theme): string {
	return parts.map(([text, color]) => (color ? theme.fg(color, text) : text)).join("");
}

function truncateParts(parts: readonly Part[], width: number): Part[] {
	const out: Part[] = [];
	let used = 0;
	for (const [text, color] of parts) {
		if (used >= width) break;
		const w = cellWidth(text);
		if (used + w <= width) {
			out.push([text, color]);
			used += w;
			continue;
		}
		const room = width - used - 1;
		if (room > 0) out.push([text.slice(0, room), color]);
		out.push(["…"]);
		used = width;
		break;
	}
	return out;
}

/** Compose one footer line: left-aligned parts, optional right-aligned parts, padded to `width`. */
function row(width: number, left: readonly Part[], right: readonly Part[], theme: Theme): string {
	const leftWidth = cellWidth(plain(left));
	const rightWidth = cellWidth(plain(right));
	if (right.length === 0) return joinParts(truncateParts(left, width), theme);

	const gap = width - leftWidth - rightWidth;
	if (gap >= 2) return joinParts([...left, [" ".repeat(gap)], ...right], theme);

	// No room for both sides: keep the left side and drop the right one.
	return joinParts(truncateParts(left, width), theme);
}

// ---------- extension ----------

export default function (pi: ExtensionAPI) {
	let enabled = true;
	let streamingSince: number | undefined;
	const rates: number[] = [];
	let cachedKey = "";
	let cachedStats: Stats | undefined;

	// Claude 式流式状态行: 在 agent 运行期间每秒刷新一次
	let workingTimer: ReturnType<typeof setInterval> | undefined;
	let workingCtx: ExtensionContext | undefined;
	let workingStart = 0;
	let workingVerb = "Working";
	let workingTick = 0;
	let workingLive = 0;
	let workingChars = 0;

	function throughput(): number | undefined {
		if (rates.length === 0) return undefined;
		return rates.reduce((a, b) => a + b, 0) / rates.length;
	}

	function addUsage(stats: Stats, usage: Usage | undefined): void {
		if (!usage) return;
		stats.input += usage.input;
		stats.output += usage.output;
		stats.cacheRead += usage.cacheRead;
		stats.cacheWrite += usage.cacheWrite;
		stats.cost += usage.cost?.total ?? 0;
	}

	function collect(ctx: ExtensionContext): Stats {
		const entries = ctx.sessionManager.getBranch();
		const key = `${ctx.sessionManager.getLeafId()}:${entries.length}`;
		if (key === cachedKey && cachedStats) return cachedStats;

		const stats: Stats = {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0,
			tools: [],
			startedAt: Date.parse(ctx.sessionManager.getHeader()?.timestamp ?? "") || Date.now(),
		};
		const byTool = new Map<string, { count: number; errors: number }>();

		for (const entry of entries) {
			const record = entry as {
				type: string;
				usage?: Usage;
				message?: { role: string; usage?: Usage; toolName?: string; isError?: boolean };
			};
			if (record.type === "message") {
				addUsage(stats, record.message?.usage);
				const message = record.message;
				if (message?.role === "toolResult" && message.toolName) {
					const slot = byTool.get(message.toolName) ?? { count: 0, errors: 0 };
					slot.count += 1;
					if (message.isError) slot.errors += 1;
					byTool.set(message.toolName, slot);
				}
			} else {
				// "usage" entries, compaction and branch summaries all carry Usage.
				addUsage(stats, record.usage);
			}
		}

		stats.tools = [...byTool.entries()]
			.map(([name, slot]) => ({ name, ...slot }))
			.sort((a, b) => b.count - a.count);
		cachedKey = key;
		cachedStats = stats;
		return stats;
	}

	function instructionFiles(cwd: string): number {
		let dir = resolve(cwd);
		let count = 0;
		for (let depth = 0; depth < 6; depth += 1) {
			for (const name of ["AGENTS.md", "CLAUDE.md"]) if (existsSync(join(dir, name))) count += 1;
			const parent = dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
		return count;
	}

	function shortCwd(cwd: string): string {
		const home = process.env.HOME || process.env.USERPROFILE;
		const resolved = resolve(cwd);
		if (!home) return resolved;
		const root = resolve(home);
		if (resolved === root) return "~";
		if (resolved.startsWith(`${root}\\`) || resolved.startsWith(`${root}/`)) return `~${resolved.slice(root.length)}`;
		return resolved;
	}

	function headerLine(ctx: ExtensionContext, stats: Stats, width: number, theme: Theme): string {
		const model = ctx.model;
		const window = ctx.getContextUsage()?.contextWindow ?? model?.contextWindow ?? 0;
		const label = model ? `${model.provider}/${model.id}${window ? `[${windowLabel(window)}]` : ""}` : "no-model";
		const left: Part[] = [[`[${label}]`, "accent"]];

		// Read the live level: ctx.thinkingLevel is a session_start snapshot and would go stale
		// after Shift+Tab or /thinking. Only meaningful for reasoning-capable models.
		if (model?.reasoning) {
			const level = pi.getThinkingLevel() as string;
			const off = level === "off";
			left.push([" │ ", "dim"], [off ? "thinking off" : `think ${level}`, off ? "dim" : "muted"]);
		}

		left.push([" │ ", "dim"], [`⏱ ${duration(Date.now() - stats.startedAt)}`, "muted"]);
		if (stats.cost > 0) left.push([" │ ", "dim"], [`Cost ${money(stats.cost)}`, "muted"]);

		const rate = throughput();
		if (rate !== undefined) left.push([" │ ", "dim"], [`out: ${rate.toFixed(1)} tok/s`, "muted"]);

		const used = ctx.getContextUsage()?.tokens ?? null;
		const percent = ctx.getContextUsage()?.percent ?? null;
		const color = percent === null ? "muted" : percent > 90 ? "error" : percent > 70 ? "warning" : "muted";
		const right: Part[] = [[used === null ? "? tokens" : `${used.toLocaleString("en-US")} tokens`, color]];

		return row(width, left, right, theme);
	}

	function contextLine(ctx: ExtensionContext, width: number, theme: Theme): string {
		const usage = ctx.getContextUsage();
		const percent = usage?.percent ?? null;
		const used = usage?.tokens ?? null;
		const window = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
		const value = percent ?? 0;
		const filled = Math.max(0, Math.min(BAR_CELLS, Math.round((value / 100) * BAR_CELLS)));
		const color = value > 90 ? "error" : value > 70 ? "warning" : "success";
		const parts: Part[] = [
			["Context ", "dim"],
			["█".repeat(filled), color],
			["░".repeat(BAR_CELLS - filled), "dim"],
			[" ", "dim"],
			[`${percent === null ? "?" : value.toFixed(1)}% (${used === null ? "?" : tokens(used)}/${windowLabel(window)})`, "dim"],
		];
		const sid = ctx.sessionManager.getSessionId();
		const right: Part[] = sid ? [[`sid ${sid}`, "dim"]] : [];
		const name = ctx.sessionManager.getSessionName();
		if (name) parts.push([" │ ", "dim"], [name, "dim"]);
		return row(width, parts, right, theme);
	}

	function metaLine(ctx: ExtensionContext, footerData: { getGitBranch(): string | null; getAvailableProviderCount(): number }, width: number, theme: Theme): string {
		const branch = footerData.getGitBranch();
		const parts: Part[] = [[`${shortCwd(ctx.cwd)}${branch ? ` (${branch})` : ""}`, "dim"]];

		const files = instructionFiles(ctx.cwd);
		if (files) parts.push([" │ ", "dim"], [`${files} AGENTS.md`, "dim"]);

		const mcp = pi.getMcpServers().length;
		if (mcp) parts.push([" │ ", "dim"], [`${mcp} MCPs`, "dim"]);

		const commands = pi.getCommands();
		const skills = commands.filter((command) => command.source === "skill").length;
		parts.push([" │ ", "dim"], [`${commands.length - skills} cmds`, "dim"]);
		if (skills) parts.push([" │ ", "dim"], [`${skills} skills`, "dim"]);

		const providers = footerData.getAvailableProviderCount();
		if (providers > 1) parts.push([" │ ", "dim"], [`${providers} providers`, "dim"]);

		return row(width, parts, [], theme);
	}

	function toolsLine(stats: Stats, width: number, theme: Theme): string {
		const parts: Part[] = [];
		for (const tool of stats.tools.slice(0, 8)) {
			const ok = tool.count - tool.errors;
			if (parts.length) parts.push([" │ ", "dim"]);
			parts.push([ok > 0 ? "✓ " : "", "success"], [`${tool.name} ×${ok}`, "dim"]);
			if (tool.errors) parts.push([" ", "dim"], [`✗${tool.errors}`, "error"]);
		}
		return row(width, parts, [], theme);
	}

	function totalsLine(stats: Stats, width: number, theme: Theme): string {
		const cache = stats.cacheRead + stats.cacheWrite;
		const parts: Part[] = [
			["Tokens ", "dim"],
			[tokens(stats.input + cache + stats.output)],
			[" (in: ", "dim"],
			[tokens(stats.input)],
			[", out: ", "dim"],
			[tokens(stats.output)],
			[", cache: ", "dim"],
			[tokens(cache)],
			[")", "dim"],
		];
		return row(width, parts, [], theme);
	}

	function workingText(): string {
		const tail = workingLive > 0 ? ` · ↓ ${tokens(workingLive)} tokens` : "";
		return `${workingVerb}… (${elapsedLabel(Date.now() - workingStart)}${tail})`;
	}

	function pushWorking(ctx: ExtensionContext): void {
		if (!enabled) return;
		try {
			ctx.ui.setWorkingMessage(workingText());
		} catch {
			// ctx stale after session replacement
			stopWorking(false);
		}
	}

	function startWorking(ctx: ExtensionContext): void {
		stopWorking(false);
		workingCtx = ctx;
		workingStart = Date.now();
		workingVerb = pickVerb();
		workingTick = 0;
		workingLive = 0;
		workingChars = 0;
		pushWorking(ctx);
		workingTimer = setInterval(() => {
			workingTick += 1;
			if (workingTick % WORKING_ROTATE_TICKS === 0) workingVerb = pickVerb();
			if (workingCtx) pushWorking(workingCtx);
		}, WORKING_TICK_MS);
	}

	function stopWorking(clear: boolean): void {
		if (workingTimer) {
			clearInterval(workingTimer);
			workingTimer = undefined;
		}
		const ctx = workingCtx;
		workingCtx = undefined;
		workingStart = 0;
		workingLive = 0;
		workingChars = 0;
		if (clear && ctx) {
			try {
				ctx.ui.setWorkingMessage(undefined);
			} catch {
				// ctx stale, nothing to restore on
			}
		}
	}

	function install(ctx: ExtensionContext): void {
		ctx.ui.setFooter((tui, themeArg, footerData) => {
			const theme = themeArg as unknown as Theme;
			const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
			const timer = setInterval(() => tui.requestRender(), REFRESH_MS);
			return {
				dispose() {
					clearInterval(timer);
					unsubscribe();
				},
				invalidate() {},
				render(width: number): string[] {
					const stats = collect(ctx);
					const lines = [
						headerLine(ctx, stats, width, theme),
						contextLine(ctx, width, theme),
						metaLine(ctx, footerData, width, theme),
					];
					if (stats.tools.length > 0) lines.push(toolsLine(stats, width, theme));
					lines.push(totalsLine(stats, width, theme));

					const statuses = footerData.getExtensionStatuses();
					if (statuses.size > 0) {
						const text = [...statuses.entries()]
							.sort(([a], [b]) => a.localeCompare(b))
							.map(([, value]) => value)
							.join(" ");
						lines.push(joinParts(truncateParts([[text]], width), theme));
					}
					return lines;
				},
			};
		});
	}

	pi.on("message_start", (event) => {
		if (event.message.role === "assistant") {
			// 每次请求重新计时、重新计数, 不跨 tool 轮次累加
			streamingSince = Date.now();
			workingStart = Date.now();
			workingLive = 0;
			workingChars = 0;
		}
	});

	pi.on("message_update", (event) => {
		const message = event.message as { role: string; usage?: { output: number } };
		if (message.role !== "assistant") return;
		const delta = event.assistantMessageEvent;
		if (delta.type === "text_delta" || delta.type === "thinking_delta" || delta.type === "toolcall_delta") {
			workingChars += approxTokens(delta.delta);
		}
		// provider 不一定会流式报 usage, 估算值作为下限保证数字会动
		workingLive = Math.max(message.usage?.output ?? 0, Math.round(workingChars));
	});

	pi.on("message_end", (event) => {
		const message = event.message as { role: string; usage?: { output: number } };
		if (message.role === "assistant" && message.usage) {
			// 以 provider 最终上报值为准; 未上报则保留流式估算值
			if (message.usage.output > 0) workingLive = message.usage.output;
			if (streamingSince) {
				const seconds = (Date.now() - streamingSince) / 1_000;
				if (seconds > 0.2 && message.usage.output > 0) {
					rates.push(message.usage.output / seconds);
					if (rates.length > RATE_SAMPLES) rates.shift();
				}
			}
		}
		streamingSince = undefined;
	});

	pi.on("agent_start", (_event, ctx) => {
		startWorking(ctx);
	});

	pi.on("agent_end", () => {
		stopWorking(true);
	});

	pi.on("session_shutdown", () => {
		stopWorking(false);
	});

	pi.on("session_start", (_event, ctx) => {
		cachedKey = "";
		cachedStats = undefined;
		rates.length = 0;
		stopWorking(true);
		if (enabled) install(ctx);
	});

	pi.registerCommand("hud", {
		description: "Toggle claude-hud style footer",
		handler: async (_args, ctx) => {
			enabled = !enabled;
			if (enabled) install(ctx);
			else {
				ctx.ui.setFooter(undefined);
				stopWorking(true);
			}
			ctx.ui.notify(enabled ? "HUD footer enabled" : "Built-in footer restored", "info");
		},
	});
}
