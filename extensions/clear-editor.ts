/**
 * 清空输入框 - 单一按键单一行为, 不依赖连按次数.
 *
 * 背景: 内置 app.clear (默认 ctrl+c) 第一次清空输入框, 500ms 内第二次直接退出 pi,
 * 连按计数容易误触并打断正在执行的请求. 这里改为: 按 alt+c 只清空输入框, 永远不会退出.
 * 退出仍用 ctrl+d (输入框为空时) 或 /quit.
 *
 * 配套: keybindings.json 里把 app.clear 设为 [] 以禁用内置的连按退出行为.
 *
 * 放置: <agent-dir>/extensions/clear-editor.ts
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.registerShortcut("alt+c", {
		description: "Clear editor (single press, never exits)",
		handler: async (ctx) => {
			ctx.ui.setEditorText("");
		},
	});
}
