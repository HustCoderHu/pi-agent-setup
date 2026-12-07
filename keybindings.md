# 键位：清空输入框（单一真源）

## 要解决的问题

pi 内置动作 `app.clear`（默认 `ctrl+c`）把两个行为绑在同一键上，按次数区分：

```text
dist/modes/interactive/interactive-mode.js:3646  handleCtrlC()
  now - lastSigintTime < 500  ->  shutdown()      # 第二次退出 pi
  否则                        ->  clearEditor()   # 第一次清空输入框
```

问题：连按计数不可见、易误触，第二次会直接退出进程并打断正在执行的请求（流式输出、跑着的 bash）。`app.clear` 的键位配置无法只保留“清空”、去掉“连按退出”，两者写死在同一个 handler 里。

## 方案：拆成单一行为

1. `keybindings.json` 里把 `app.clear` 置空，禁用内置的“清空 + 连按退出”：

```json
{
  "$schema": "https://pi.dev/schemas/keybindings.schema.json",
  "app.clear": []
}
```

2. 扩展注册独立快捷键 `alt+c`，只调用 `ctx.ui.setEditorText("")`，永不退出：

```typescript
// extensions/clear-editor.ts
pi.registerShortcut("alt+c", {
  description: "Clear editor (single press, never exits)",
  handler: async (ctx) => { ctx.ui.setEditorText(""); },
});
```

`alt+c` 在默认绑定、扩展竞争清单（`dist/core/extensions/runner.js` 的 `RESERVED_KEYBINDINGS_FOR_EXTENSION_CONFLICTS`）里都未占用。

## 改后行为

| 键 | 行为 |
|---|---|
| `alt+c` | 清空输入框（只有这一个行为） |
| `ctrl+c` | 有选中文本时复制；弹窗中取消；不退出 |
| `ctrl+d` | 输入框为空时退出 pi（内置 `app.exit`） |

## 部署

两个成品都从本仓符号链接（规则见 [`deployment.md`](deployment.md)）：

```bash
cmd //c mklink "C:\Users\<你>\.pi\agent\keybindings.json" "D:\path\to\pi-agent-setup\keybindings.json"
cmd //c mklink "C:\Users\<你>\.pi\agent\extensions\clear-editor.ts" "D:\path\to\pi-agent-setup\extensions\clear-editor.ts"
```

生效：会话内执行 `/reload`（热重载 keybindings 与扩展），或重启 `pi`。

## 换键

想用别的 2 键组合，改 `extensions/clear-editor.ts` 里 `registerShortcut` 的第一个参数即可。`ctrl+shift+*` 这类 3 键组合不推荐（用户嫌按起来麻烦）；避开 `ctrl+shift+c`，常被终端截获为复制。

## 想连退出也独立成键

在 `keybindings.json` 里加 `"app.exit": "alt+x"`。注意 `app.exit` 仅在输入框为空时触发退出，非空时 `alt+x` 会回落到编辑器默认行为（删除后一个字符）。
