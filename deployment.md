# 部署与链接策略（单一真源）

本文件是"仓库里的文件怎么落到主机上"的唯一出处。其它文档只引用，不重复规则。

## 一、主机目录映射

| 仓库文件 | 主机路径 | 方式 |
|---|---|---|
| `settings.example.json` | `~/.pi/agent/settings.json` | 拷贝（模板，要改路径与凭据） |
| `models.example.json` | `~/.pi/agent/models.json` | 拷贝（模板） |
| `billion-context.example.json` | `~/.config/billion-context/billion-context.json` | 拷贝（模板） |
| `extensions/claude-hud.ts` | `~/.pi/agent/extensions/claude-hud.ts` | **symlink** |
| `extensions/notify.ts` | `~/.pi/agent/extensions/notify.ts` | **symlink** |
| `extensions/notify-popup.py` | `~/.pi/agent/extensions/notify-popup.py` | **symlink** |
| `extensions/gateway-discovery.ts` | `~/.pi/agent/extensions/gateway-discovery.ts` | **symlink** |
| `extensions/clear-editor.ts` | `~/.pi/agent/extensions/clear-editor.ts` | **symlink** |
| `extensions/rtk.ts` | `~/.pi/agent/extensions/rtk.ts` | **symlink** |
| `keybindings.json` | `~/.pi/agent/keybindings.json` | **symlink** |
| `pi-vcc-config.json` | `~/.pi/agent/pi-vcc-config.json` | **symlink** |
| `subagents/config.json` | `~/.pi/agent/extensions/subagent/config.json` | **symlink** |
| `subagents/agents/<name>.md` | `~/.agents/<name>.md` | **symlink** |
| `rtk/config.toml` | `%APPDATA%\rtk\config.toml`（`C:\Users\<你>\AppData\Roaming\rtk\config.toml`） | **symlink** |
| `rtk/filters.toml` | `%APPDATA%\rtk\filters.toml` | **symlink** |
| `scripts/*.mjs` | 不部署，就地运行 | - |
| `*.md` 文档 | 不部署 | - |

## 二、link 还是 copy

判定只有一条：**仓库是成品的用链接，模板要按机器改的用拷贝。**

- 扩展、插件配置、自定义 agent 定义属于成品：链接后仓库是唯一真源，改仓库即改生效配置，不需要同步动作。
- `*.example.json` 属于模板：链接等于把模板当配置文件手改，会污染仓库里的样例，所以必须拷。
- 整个 `~/.pi/agent` 目录不要做 junction / symlinkd，里面还有 `sessions/`、`auth.json`，整目录进仓库既危险又会把会话历史带进 git。本机 `~/.pi` 是 `D:\docs\github_repo\LLM\.pi` 的 symlinkd，属历史遗留，新机器不要照抄。
- rtk 的全局 filter 受 SHA-256 trust 保护：改完 `rtk/filters.toml` 必须在仓库目录下跑 `rtk trust -y`，否则静默退回内建 filter（62 个，无任何报错）。`rtk trust --list` 应同时有链接路径（`C:\...\AppData\Roaming\rtk\filters.toml`）和真实路径（`E:\...\rtk\filters.toml`）两条，缺后者时 filter 不生效；`rtk untrust` 会把全局条目一起撤销，之后同样要重跑。验证：`RTK_TOML_DEBUG=1 rtk adb devices` 应显示 `(68 filters loaded)` 和 `matched filter: 'adb'`。
- `rtk init -g --agent pi` 若重新生成 `extensions/rtk.ts`，可能覆盖符号链接本身；生成后检查 `ls -la ~/.pi/agent/extensions/rtk.ts`，不是链接就重建。

## 三、建链接

```bash
cmd //c mklink "C:\Users\<你>\.pi\agent\extensions\claude-hud.ts" "D:\path\to\pi-agent-setup\extensions\claude-hud.ts"
```

- 文件符号链接需要**开发者模式或管理员**权限。
- Git Bash 下必须写 `cmd //c`；`cmd /c` 会被 MSYS 路径转换吃掉，实际只启动一个空 cmd，不会建链接。
- 跨盘不能用硬链接：`mklink /H` 只在同卷可用（本机 C: / D: 跨卷）。
- 目标已存在同名文件时 `mklink` 不会覆盖，先删掉旧文件。
- PowerShell 等价写法：`New-Item -ItemType SymbolicLink -Path <目标> -Target <源>`。

## 四、回滚与验证

- 删链接只删链接本身：Git Bash 下 `rm <link>` 安全，仓库文件不动；**不要** `rm -r` / `del /s` 顺着链接删内容。
- 验证：`ls -la ~/.pi/agent/extensions/` 应显示 `lrwxrwxrwx`，`readlink <link>` 指回仓库路径；PowerShell 用 `(Get-Item <link>).LinkTarget`。

## 五、端到端步骤

```bash
# 1) 建目录（别把整个 ~/.pi/agent 做成指向仓库的 junction）
mkdir -p ~/.pi/agent/extensions ~/.agents

# 2) 模板：拷一份再改（settings 里的 skills 路径、provider 凭据）
cp settings.example.json ~/.pi/agent/settings.json

# 3) 成品：符号链接回本仓库（需开发者模式或管理员；其余成品同理，映射表见第一节）
cmd //c mklink "C:\Users\<你>\.pi\agent\extensions\claude-hud.ts" "D:\path\to\pi-agent-setup\extensions\claude-hud.ts"

# 4) 全局指令（pi 不读 ~/.claude/CLAUDE.md，必须自己指过去）
cmd //c mklink "C:\Users\<你>\.pi\agent\AGENTS.md" "C:\Users\<你>\.claude\CLAUDE.md"
```

5. 配好 provider 凭据（`/login`，或 `<agent-dir>/models.json` 里的 `apiKey`），重启 `pi`。
6. 按需追加可选组件，各自文档里有本组件的放置命令：

| 组件 | 文档 |
|---|---|
| 桌面通知 | [`desktop-notify-setup.md`](desktop-notify-setup.md) 第十节 |
| subagent | [`subagent-setup.md`](subagent-setup.md) 第八、十节 |
| 网关模型自动发现 | [`gateway-model-discovery.md`](gateway-model-discovery.md) 第 4 节 |
| 上下文压缩层 | [`billion-context-setup.md`](billion-context-setup.md) |
| 清空输入框键位 | [`keybindings.md`](keybindings.md) |

验证配置是否真的生效（不看界面）：命令与期望输出见 [`reasoning-and-models.md`](reasoning-and-models.md) 第 11 节。
