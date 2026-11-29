/**
 * Pi notify extension - 桌面提示.
 *
 * 后端:
 *   popup  Windows. 右上角置顶卡片(notify-popup.py, 原生 Win32 窗口), 全屏终端在前台也可见,
 *          且不抢前台焦点(WS_EX_NOACTIVATE + SW_SHOWNOACTIVATE, 不是 tkinter).
 *   osc    非 Windows. 终端 OSC 777/99 通知.
 *
 * 历史: 原先走 toasty.exe 的原生 toast, 但当前台窗口是全屏应用(pi 的 TUI 就是)时,
 * Windows 会静默压掉横幅, 只留一条通知中心记录, 等于没提示. 已整体移除,
 * 决策与取证见 pi-agent-setup/desktop-notify-setup.md.
 *
 * 事件对应关系:
 *   Stop                -> agent_settled (交互会话)          Task complete
 *   SubagentStop        -> agent_settled (无 UI 的子进程)     Subagent done
 *   PostToolUseFailure  -> tool_result (isError)             Tool failed: <name>
 *   Notification        -> ui_prompt_start                   Needs your attention
 *
 * 环境变量:
 *   PI_NOTIFY=0           完全关闭
 *   PI_NOTIFY_PYTHON=...  弹窗后端解释器 (默认 python)
 *   PI_NOTIFY_SOUND=0     静音 (默认播系统通知音)
 *   PI_NOTIFY_TITLE=given 不做窗口名识别, 直接用 Pi 当标题
 *   PI_NOTIFY_DEBUG=1     往 stderr 打印解析出的标题与窗口尺寸
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TOOL_FAIL_COOLDOWN_MS = 8_000;
const PROMPT_COOLDOWN_MS = 15_000;

const POPUP_SCRIPT = fileURLToPath(new URL("./notify-popup.py", import.meta.url));
const PYTHON = process.env.PI_NOTIFY_PYTHON || "python";

let enabled = process.env.PI_NOTIFY !== "0";
let lastToolFail = 0;
let lastPrompt = 0;

/** 置顶弹窗: 独立进程 + detached, 不拖住 pi 主进程 */
function runPopup(title: string, body: string): void {
	const child = spawn(PYTHON, [POPUP_SCRIPT, title, body], {
		detached: true,
		stdio: "ignore",
		windowsHide: true,
	});
	child.on("error", () => {
		// python 缺失时静默忽略
	});
	child.unref();
}

function notifyOSC(title: string, body: string): void {
	if (process.env.KITTY_WINDOW_ID) {
		process.stdout.write(`\x1b]99;i=1:d=0;${title}\x1b\\`);
		process.stdout.write(`\x1b]99;i=1:p=body;${body}\x1b\\`);
		return;
	}
	process.stdout.write(`\x1b]777;notify;${title};${body}\x07`);
}

function backendLabel(): string {
	if (process.platform !== "win32") return "osc";
	return existsSync(POPUP_SCRIPT) ? "popup" : "popup (script missing)";
}

function notify(title: string, body: string): void {
	if (!enabled) return;
	if (process.platform !== "win32") {
		notifyOSC(title, body);
		return;
	}
	if (!existsSync(POPUP_SCRIPT)) return;
	runPopup(title, body);
}

export default function notifyExtension(pi: ExtensionAPI): void {
	// Stop / SubagentStop
	pi.on("agent_settled", async (event, ctx) => {
		if (event.aborted) return;
		// 子代理是无 UI 的独立 pi 进程, 借此区分 SubagentStop
		if (ctx.hasUI) notify("Pi", "Task complete");
		else notify("Pi subagent", "Subagent done");
	});

	// PostToolUseFailure
	pi.on("tool_result", async (event) => {
		if (!event.isError) return;
		const now = Date.now();
		if (now - lastToolFail < TOOL_FAIL_COOLDOWN_MS) return;
		lastToolFail = now;
		notify("Pi", `Tool failed: ${event.toolName || "unknown"}`);
	});

	// Notification: 阻塞型 UI 弹窗 (确认/输入/选择) 才真正需要人
	pi.on("ui_prompt_start", async () => {
		const now = Date.now();
		if (now - lastPrompt < PROMPT_COOLDOWN_MS) return;
		lastPrompt = now;
		notify("Pi", "Needs your attention");
	});

	pi.registerCommand("notify", {
		description: "Toggle desktop notifications (on/off/status)",
		handler: async (args, ctx) => {
			const mode = String(args ?? "").trim().toLowerCase();
			if (mode === "on") enabled = true;
			else if (mode === "off") enabled = false;
			else if (mode === "status") {
				// 只报告, 不翻转
			} else enabled = !enabled;

			ctx.ui.notify(`Notifications ${enabled ? "on" : "off"} (${backendLabel()})`, "info");
			if (enabled) notify("Pi", "Notifications enabled");
		},
	});
}
