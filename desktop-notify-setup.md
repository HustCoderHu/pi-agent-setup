# 桌面通知配置记录 (popup 置顶弹窗)

本机 `~/.pi/agent` 是 `D:/docs/github_repo/LLM/.pi/agent` 的链接, `~/.claude` 是 `D:/docs/github_repo/LLM/.claude` 的链接. 本文记录 pi / Claude Code 桌面通知的最终形态、演进过程、验证方法和踩过的坑. 基于 pi **1.7.x** / Python 3.13 + Tk 8.6.

文中路径里的 `<user>` 是用户目录占位符, 换机器时替换成实际用户名.

## 一、现状

| 侧 | 实现 | 触发 |
|---|---|---|
| pi | `~/.pi/agent/extensions/notify.ts` + `notify-popup.py` | 任务结束 / 子代理结束 / 工具失败 / 需要人确认 |
| Claude Code | `.claude/settings.json` 的 4 条 hooks, 调同一个 `notify-popup.py` (2026-11-29 从 toasty 迁过来) | 同上四类事件 |

核心结论: **不再使用 Windows toast 通道**(BurntToast / toasty 都属于这条路), 改为自绘置顶窗口. 原因只有一个 —— toast 横幅在"全屏应用在前台"时会被系统静默压掉, 通知只进通知中心. pi 的 TUI 就是全屏, 所以 toast 在你的主力场景里等于没有.

## 二、为什么放弃 Windows toast

三个阶段, 每步都是被上一版坑出来的:

| 阶段 | 方案 | 弃用原因 |
|---|---|---|
| 1 | PowerShell `New-BurntToastNotification` | 每次起 `powershell.exe`, 冷启动 ~1.4s; `-Sound 'Alarm1'` 参数校验直接报错(合法集只有 `Alarm` + `Alarm2..Alarm10`); 本机 PowerShellGet 坏了, 模块无法升级 |
| 2 | [toasty](https://github.com/shanselman/toasty) v0.8.1 单文件 exe | 冷启动降到毫秒级, 但**全屏前台时浏览器/终端会把横幅压掉**, 只留通知中心记录 |
| 3 | 自绘 tkinter 置顶窗口 | 不依赖 toast 通道, 全屏终端前台下也能画在上面; 但 Tk 在 map 窗口时会自己激活窗口, **弹窗抢前台焦点**, 见 6.1 |
| 4 | 自绘原生 Win32 窗口 | 当前方案. `CreateWindowExW(WS_EX_NOACTIVATE)` + `ShowWindow(SW_SHOWNOACTIVATE)` 建窗即不激活, 从根上不抢焦点 |

### 2.1 当年是怎么定位到"被系统压掉"的

用户报"对话 stop 时没弹窗". 按链路逐层验, 结论是**扩展和 toasty 都没问题, 是展示层被 Windows 吞了**:

| 层 | 检查手段 | 结果 |
|---|---|---|
| 扩展事件 | 临时在 `notify.ts` 加 `PI_NOTIFY_DEBUG=1` 写文件日志 | `agent_settled aborted=false hasUI=false enabled=true` 都正常 |
| 外部命令 | 同上日志 | `runToasty done: err=none`, `exit=0` |
| 系统接收 | 事件日志 `Microsoft-Windows-PushNotification-Platform/Operational` ID 3052 | `Toast ... delivered to <AUMID> on session 1` |
| 通知中心落库 | `%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db` | toast 逐条在, 时间对得上 |
| 单应用许可 | 同一库 `HandlerSettings` / `TransientTable` | `s:banner=1 s:toast=1 s:audio=1`, `SuppressPopup` 为空 |
| 专注助手 | CloudStore `donotdisturb.quiethourssettings` 的 Data | 指向 `QuietHoursProfile.Unrestricted` |
| 屏幕呈现 | Pillow 全屏截图差分 | 候选区 0 像素变化 -> 确实没画 |

同时段另一次测试它**弹出来过**(差分 `mean=53.66 / 31199 px`), 说明链路通, 只是间歇性被抑制. 关掉 设置 > 系统 > 专注助手 > 自动规则 里的"当我使用全屏应用时"之后仍然压制.

这套取证方法保留在第七节, 以后再遇到"通知没弹"直接照做, 不要靠肉眼猜.

## 三、依赖

popup 后端只需要 Python 3 标准库(ctypes 调 user32/gdi32, 不用第三方包, 也不再需要 Tk):

```bash
python -c "import ctypes; print(ctypes.windll.user32)"   # 能打出来就行
```

toasty 现在两侧都不再使用 (2026-11-29 已把 Claude Code 那 4 条 hook 也换成 popup 写法), 可以彻底清掉:

```bash
rm ~/bin/toasty.exe
toasty --uninstall 2>/dev/null      # 若当初跑过 --install, 先卸再删
reg delete "HKCU\SOFTWARE\Classes\AppUserModelId\Toasty.CLI.Notification" /f 2>/dev/null
toast --status 2>/dev/null; true
```

清完不影响任何功能. 第二、九节关于 toasty 的内容只当历史与教训留着.

## 四、Claude Code 侧 hooks

`.claude/settings.json` 现状(2026-11-30 已从 toasty 换成 popup, 与 pi 侧同一个脚本; 四类事件齐全, 含 `PostToolUseFailure`):

```json
{
  "hooks": {
    "Notification": [
      { "matcher": "", "hooks": [
        { "type": "command", "command": "python C:/Users/<user>/.pi/agent/extensions/notify-popup.py \"Claude Code\" \"Needs your attention\"", "timeout": 5 }
      ]}
    ],
    "PostToolUseFailure": [
      { "matcher": "", "hooks": [
        { "type": "command", "command": "python C:/Users/<user>/.pi/agent/extensions/notify-popup.py \"Claude Code\" \"Tool use failed\"", "timeout": 5 }
      ]}
    ],
    "Stop": [
      { "matcher": "", "hooks": [
        { "type": "command", "command": "python C:/Users/<user>/.pi/agent/extensions/notify-popup.py \"Claude Code\" \"Task complete\"", "timeout": 5 }
      ]}
    ],
    "SubagentStop": [
      { "matcher": "", "hooks": [
        { "type": "command", "command": "python C:/Users/<user>/.pi/agent/extensions/notify-popup.py \"Claude Code\" \"Subagent finished\"", "timeout": 5 }
      ]}
    ]
  }
}
```

要点:

- **参数顺序与 toasty 相反**: `notify-popup.py` 第一个是标题, 第二个才是正文 (toasty 是正文在前, 标题用 `-t`).
- 标题会自动取终端窗口名, 第一个参数只是兜底. 想强制显示 `Claude Code`, 加 `PI_NOTIFY_TITLE=given`.
- `PreToolUse` 里那条 `rtk hook claude` 不要动, 与本主题无关.
- `timeout` 单位是秒; popup 是 detached 起进程, 命令本身毫秒级返回, `timeout: 5` 绰绰有余.
- hook 的 stdin 会被 Claude Code 喂 JSON, 这里不读 stdin, 无影响.
- 改完至少验两道: `python -c "import json;json.load(open('.claude/settings.json',encoding='utf-8'));print('JSON OK')"`, 再按 hook 的方式跑一次完整命令 (`cmd /c '<上面的 command>'`) 看是否弹窗.

历史对照 (toasty 写法, 已废弃):

```
C:/Users/<user>/bin/toasty.exe "<正文>" -t "<标题>"
```

## 五、pi 侧扩展

文件本体: [`extensions/notify.ts`](extensions/notify.ts) + [`extensions/notify-popup.py`](extensions/notify-popup.py).

事件映射:

| pi 事件 | 场景 | 文案 |
|---|---|---|
| `agent_settled` (`ctx.hasUI`) | 相当于 Claude 的 `Stop` | Pi / Task complete |
| `agent_settled` (无 UI 的独立进程) | 相当于 `SubagentStop` | Pi subagent / Subagent done |
| `tool_result` 且 `isError` | 相当于 `PostToolUseFailure` | Pi / Tool failed: `<tool>` |
| `ui_prompt_start` | 相当于 `Notification` | Pi / Needs your attention |

去抖: 工具失败 8s, 阻塞弹窗 15s. 即同一波连续失败只响一次.

环境变量:

| 变量 | 作用 |
|---|---|
| `PI_NOTIFY=0` | 整体关闭 |
| `PI_NOTIFY_PYTHON` | 弹窗后端解释器, 默认 `python` |
| `PI_NOTIFY_SOUND=0` | 静音 (默认播系统通知音) |
| `PI_NOTIFY_TITLE=given` | 不做窗口名识别, 直接用 `Pi` 当标题 |
| `PI_NOTIFY_DEBUG=1` | 弹窗进程往 stderr 打印解析出的标题与窗口尺寸 |

命令: `/notify` 翻转开关; `/notify on` / `off` / `status`. `status` 只报告不翻转(旧版会误翻转, 已修).

实现要点, 改的时候别踩回去:

- `spawn(PYTHON, [POPUP_SCRIPT, title, body], { detached: true, stdio: "ignore", windowsHide: true })`, 必须 `detached` + `unref()`, 否则 pi 退出时会等它; `windowsHide` 否则 Windows 上闪黑框.
- 传参数数组, **不要拼 shell 字符串** —— 文案里有空格和冒号 (如 `Tool failed: bash`).
- `POPUP_SCRIPT` 用 `fileURLToPath(new URL("./notify-popup.py", import.meta.url))` 相对扩展文件定位, 不写死绝对路径.
- 非 Windows 平台走 OSC 777 / 99, 与 popup 无关.

## 六、弹窗本体与样式

`notify-popup.py` 关键实现(原生 Win32, 无 tkinter):

- `CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST, ..., WS_POPUP, ...)`: 建窗就带 NOACTIVATE; 再用 `ShowWindow(SW_SHOWNOACTIVATE)` 显示, 全程不激活, 前台焦点留在用户原窗口
- Tk 不能用(见 6.1): 它在 map 时会自己激活窗口, 事后 `SetForegroundWindow` 只能补救, 而且后台进程常被前台锁拒绝
- **标题默认取终端窗口名**: `CreateToolhelp32Snapshot` 建 pid->ppid 表, 沿父进程链上行最多 10 层, 每层用 `EnumWindows` 找该 pid 名下第一个"可见且有标题"的顶层窗口, 取 `GetWindowTextW`. 多开 pi 时能区分是哪个窗口. 拿不到退 `GetForegroundWindow`, 再没有才用扩展传的 `Pi`
- **定位跟着终端走**: 用同一个父链窗口 `MonitorFromWindow` 找显示器(找不到才用鼠标所在显示器), 取该显示器 `rcWork`: 水平靠右 (`right - 宽 - MARGIN_X`), 纵向卡片顶边落在工作区高度的 1/4 处 (`POSITION_Y_RATIO = 0.25`, 超出底部回贴底边); 多显示器下不会弹到别的屏
- 绘制: `WM_PAINT` 里 `FillRect`(描边 1px + 底色) + `SetBkMode(TRANSPARENT)` + `DrawTextW`, 标题 `DT_SINGLELINE | DT_END_ELLIPSIS`, 正文 `DT_WORDBREAK`; 高度先用 `DT_CALCRECT` 量出来再开窗
- 尺寸: `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)`, 尺寸/字号都按目标显示器有效 DPI (`shcore.GetDpiForMonitor`) 缩放, 96 dpi 下宽 227 (原 680 的 1/3, 相对旧版 453 减半)
- Win11 圆角: `DwmSetWindowAttribute(DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND)`, 老系统调用失败忽略
- 声音: `winsound.PlaySound("SystemNotification", SND_ALIAS | SND_ASYNC | SND_NODEFAULT)`, 失败退 `MessageBeep()`
- 右上角 X 关闭按钮: `CreatePen` + `MoveToEx`/`LineTo` 画两条斜线, 悬停时在 `WM_MOUSEMOVE` 里填深绿底、笔画改白, `TrackMouseEvent(TME_LEAVE)` 的 `WM_MOUSELEAVE` 复位; 点击 X 或卡片任意处立即关(`WM_LBUTTONDOWN`)
- 指针样式: 窗口类 `hCursor = LoadCursorW(IDC_ARROW)` 并在 `WM_SETCURSOR` 里 `SetCursor`, 否则类光标为 NULL 时悬停会显示系统残留的忙碌光标(转圈)
- 8 秒自动消失(`SetTimer` + `WM_TIMER`), 标题超 56 字符截断加 `...`

样式常量 (96 dpi 逻辑像素, 实际按 DPI 缩放; 要微调直接改这几个):

| 常量 | 值 | 说明 |
|---|---|---|
| `TITLE_FONT_PT` | 16 | Segoe UI bold, `#0B3D0B` (深绿) |
| `BODY_FONT_PT` | 13 | Segoe UI, `#10240F` (近黑) |
| `WIDTH` | 227 | 卡片宽 (原 680 的 1/3) |
| `MIN_HEIGHT` | 107 | 最小高; 内容多会更高 |
| `MARGIN_X` / `MARGIN_Y` | 24 | 距右边 / 距顶 (纵向改用 `POSITION_Y_RATIO`) |
| `POSITION_Y_RATIO` | 0.25 | 卡片顶边占工作区高度的比例 (1/4 处) |
| `TIMEOUT_MS` | 8000 | 停留时长 |
| `CLOSE_SIZE` / `CLOSE_MARGIN` | 16 / 4 | 右上角 X 按钮尺寸 / 距卡片右/上边距 |
| `CLOSE_PEN` / `CLOSE_GLYPH_RATIO` | 2 / 0.26 | X 笔画粗细 / 笔画到按钮边缘内缩比例 |
| `CLOSE_FG` / `CLOSE_HOVER_FG` / `CLOSE_HOVER_BG` | `#0B3D0B` / `#FFFFFF` / `#1F7A1F` | X 常态色 / 悬停笔画色 / 悬停底色 |
| `BG` / `BORDER` | `#32CD32` / `#1F7A1F` | 卡片底色 (亮绿) / 描边 (深绿); 常量是 COLORREF `0x00BBGGRR` |

实测窗口矩形(单屏 1920x1080, 工作区 top=0 bottom=1080): `227x107 @ (1669,270)`, 水平靠右、纵向在 1/4 高度处.

### 6.1 为什么弃用 tkinter: 它抢焦点

现象: 通知一弹, 光标就从终端(或 `/settings` 面板)跑到弹窗上, 用户正在输的东西丢焦点.

实测(Windows 11, Tk 8.6):

| 做法 | 结果 |
|---|---|
| `Toplevel` + `overrideredirect` + `deiconify` | 抢焦点 |
| 先 `withdraw`, `update_idletasks` 后给 wrapper 打 `WS_EX_NOACTIVATE` 再 `deiconify` | 仍然抢焦点(Tk 在 map 里自己 `SetForegroundWindow`) |
| 同上, 改用 `ShowWindow(SW_SHOWNOACTIVATE)` 直接显示 | 仍然抢焦点(Tk 空闲时又把焦点拉回自己的窗口) |
| 事后 `SetForegroundWindow(prev)` 还焦点 | 有时能还, 有时被前台锁拒绝, 且用户可见闪一下 |
| 原生 `CreateWindowExW(WS_EX_NOACTIVATE)` + `SW_SHOWNOACTIVATE` | 不抢(实测前台句柄全程不变) |

自检办法: 记下 `GetForegroundWindow()`, 跑 `python notify-popup.py Pi "Task complete"`, 再看前台句柄是否变了(7.3 的脚本已经把这两步写进去了). 想看像素证据用 `PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT)` 截窗口, 再 `GetDIBits` 存 PNG.

## 七、验证与取证

### 7.1 类型检查

```bash
cd /tmp && mkdir -p tsck && cd tsck
cat > tsconfig.json <<'EOF'
{
  "compilerOptions": {
    "noEmit": true, "strict": true, "target": "ES2022",
    "module": "ESNext", "moduleResolution": "bundler", "skipLibCheck": true,
    "baseUrl": ".",
    "paths": {
      "@earendil-works/pi-coding-agent": ["D:/softwares/coding/nodejs/node_global/node_modules/@earendil-works/pi-coding-agent/dist/index.d.ts"]
    }
  },
  "include": ["notify.ts"]
}
EOF
cp ~/.pi/agent/extensions/notify.ts . && npx tsc -p tsconfig.json && echo "TYPES OK"
```

> 自检: 故意写 `const x: ExtensionAPI = 1;` 应当报 `TS2322`. 不报说明 paths 没指对, 那是假绿.

### 7.2 冒烟 (Node 24 原生剥类型)

```bash
cat > smoke.mjs <<'EOF'
const handlers = {};
const pi = { on: (n, f) => { handlers[n] = f; }, registerCommand: (n, d) => { handlers["cmd:" + n] = d; } };
const mod = await import("file:///C:/Users/<user>/.pi/agent/extensions/notify.ts");
mod.default(pi);
console.log("registered:", Object.keys(handlers).join(", "));
const ctx = { hasUI: true, ui: { notify: (m) => console.log("notify:", m) } };
await handlers.agent_settled({ aborted: false }, ctx);
await handlers.tool_result({ isError: true, toolName: "bash" });
await handlers.ui_prompt_start({ kind: "confirm" });
await handlers["cmd:notify"].handler("status", ctx);
await new Promise((r) => setTimeout(r, 3000));
console.log("smoke ok");
EOF
node smoke.mjs
```

期望: `registered: agent_settled, tool_result, ui_prompt_start, cmd:notify`, 打印 `Notifications on (popup)`, 打出 `smoke ok`, 期间 4 次弹窗.

### 7.3 窗口矩形与焦点 (最硬的判据, 不需要人盯屏)

```bash
python - <<'EOF'
import ctypes, ctypes.wintypes as wt, os, subprocess, sys, time
u32 = ctypes.windll.user32; u32.SetProcessDPIAware()
fg_before = u32.GetForegroundWindow()
p = subprocess.Popen([sys.executable, r"C:/Users/<user>/.pi/agent/extensions/notify-popup.py", "Pi", "probe"],
                     stderr=subprocess.PIPE, text=True, env={**os.environ, "PI_NOTIFY_DEBUG": "1"})
time.sleep(2.0)
popup = []
@ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
def cb(hwnd, _):
    pid = wt.DWORD(); u32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    if pid.value == p.pid and u32.IsWindowVisible(hwnd):
        r = wt.RECT(); u32.GetWindowRect(hwnd, ctypes.byref(r))
        popup.append(hwnd)
        print(f"visible size={r.right-r.left}x{r.bottom-r.top} at ({r.left},{r.top})")
    return True
u32.EnumWindows(cb, 0)
fg_now = u32.GetForegroundWindow()
print(f"foreground unchanged={fg_now == fg_before} (stolen={bool(popup) and fg_now == popup[0]})")
print("title:", p.stderr.readline().strip())
p.wait(timeout=20)
EOF
```

期望 `visible size=227x107 at (该屏工作区右边界-251, 工作区高度×0.25)`, `foreground unchanged=True`, 以及 `title='<终端窗口名>'`. 单屏 1920x1080 时位置是 `(1669,270)`.

> 历史坑: tkinter 版这里会打 `foreground unchanged=False (stolen=True)`.

### 7.4 全屏差分 (判断"真的画在屏上了吗")

```bash
python - <<'EOF'
import subprocess, sys, time
import numpy as np
from PIL import ImageGrab
g = lambda: np.asarray(ImageGrab.grab(all_screens=True).convert("L"), dtype=np.int16)
before = g(); h, w = before.shape
subprocess.Popen([sys.executable, r"C:/Users/<user>/.pi/agent/extensions/notify-popup.py", "Pi", "diff probe"])
time.sleep(2.0)   # python GUI 启动要 1-2 秒, 等不够会误判成没弹
d = np.abs(g() - before)[0:300, w-720:]   # 右上角候选区
print(f"mean={d.mean():.2f} max={d.max()} px>25={int((d>25).sum())}")
EOF
```

判读: `px>25` 数千以上才算真在屏上(实测可见约 29000, 不可见 0).

### 7.5 排查 Windows toast(仅当还想走 toast 时用)

```bash
# 系统有没有收下: 事件 3052
wevtutil qe "Microsoft-Windows-PushNotification-Platform/Operational" //c:40 //rd:true //f:text \
  | grep -A2 "Event ID: 3052" | grep "delivered to"

# 通知中心库里有没有
cd /tmp && rm -rf wpn && mkdir wpn && \
  cp "$LOCALAPPDATA/Microsoft/Windows/Notifications/wpndatabase.db" wpn/ && \
  cp "$LOCALAPPDATA/Microsoft/Windows/Notifications/wpndatabase.db-wal" wpn/ 2>/dev/null
sqlite3 -header -column wpn/wpndatabase.db \
  "select n.Id, h.PrimaryId, datetime(n.ArrivalTime/10000000-11644473600,'unixepoch','localtime') as t \
   from Notification n join NotificationHandler h on h.RecordId=n.HandlerId order by n.ArrivalTime desc limit 5;"
```

## 八、资源开销实测

口径: `GetProcessTimes` 取 CPU 时间, `GetProcessMemoryInfo` 取峰值工作集/峰值页面文件, 各 3 次取中位数.

| 方案 | 存活 | CPU | 峰值工作集 | 峰值私有 |
|---|---|---|---|---|
| 原生 Win32 弹窗(现用) | 7.3s | 0.11s | 16.8 MB | 8.9 MB |
| tkinter 弹窗(2026-11-30 前) | 7.37s | 0.39s | 23.1 MB | 13.2 MB |
| PowerShell WinRT toast | 0.92s | 0.67s | 70.7 MB | 58.7 MB |
| toasty 原生 toast | 0.26s | 0.22s | 10.3 MB | 2.1 MB |

原生版启动到窗口可见实测 182 ms(3 次中位数: 185/170/182), tkinter 版约 390 ms; 省掉的是 Tk 字体/DPI 初始化. 对比 pi 主进程 200-290 MB, 这点开销是噪声 —— 选后端该按"可见性 + 不抢焦点"而不是按开销.

## 九、坑

1. **全屏前台会压掉 toast 横幅**, 且与"专注助手"是两套机制: 关掉自动规则也不解决. 这是换 popup 的唯一理由.
2. **`toasty --register` 的注册不完整**: 它重建的 `Start Menu\Programs\Toasty.lnk` 里没有 `System.AppUserModel.ID` 属性(对 lnk 做 UTF-16LE 与 latin-1 双向搜 `AppUser` 均 0 命中), `HKCU\SOFTWARE\Classes\AppUserModelId\Toasty.CLI.Notification` 也不存在. 手工补 `DisplayName` / `IconUri` / `IconBackgroundColor` 后横幅仍被压, 说明根因不是身份注册.
3. **`toasty --status` 会误报**: 它能匹配到已有的 toasty 命令就显示已装, 不代表 hook 内容对.
4. **ShellExperienceHost 的 toast 窗口用 `EnumWindows` 枚举不到** (该 pid 名下顶层窗口为 0). 别拿"有没有出现新窗口"当判据.
5. **python GUI 启动有 1-2 秒延迟**: 进程起来了但窗口还没 map 就去截图, 会误判成"没弹". 截图验证至少等 2 秒.
6. **Git Bash 里用 `reg query key /v Val` 会报 `ERROR: Invalid syntax`**: MSYS 把 `/v` 当路径转换. 要写 `//v`.
7. **注册表 `LastNotificationAddedTime` 会骗人**: 实测 toast 已投递(事件 3052 有, 库里也有)但该时间戳不更新. 以 `wpndatabase.db` 和事件 3052 为准.
8. **别跑 `toasty --install claude`**: 它只会往 `.claude/settings.json` 加一条 `Stop` hook, 和手写的重复, 结果是同一件事弹两次.
9. **`-Sound 'Alarm1'` 不存在**(BurntToast 时代的原始故障): 合法集是 `Alarm` + `Alarm2..Alarm10`.
10. **tkinter 弹窗会抢前台焦点**: Tk 在 map 时自己激活窗口, 给 wrapper 打 `WS_EX_NOACTIVATE` 或事后 `SetForegroundWindow` 都只能补救(后者还常被前台锁拒). 要么用原生窗口, 要么接受闪一下焦点. 详细对比见 6.1.
11. **gui 脚本用 ctypes 时一定要写 argtypes/restype**: 不写的话 64 位下 `HWND`/`HBRUSH` 被当 `int` 截断, `WNDPROC` 返回 `LRESULT` 时 `lparam` 会报 `OverflowError: int too long to convert`.
12. **窗口类不设光标会显示转圈**: `WNDCLASSW.hCursor` 留 NULL 且不处理 `WM_SETCURSOR` 时, 鼠标移到弹窗上会沿用系统残留的忙碌光标(箭头带转圈). 显式 `LoadCursorW(IDC_ARROW)` + `WM_SETCURSOR` 里 `SetCursor` 即可. 顺带也有了 X 按钮作为明确的关闭入口.

## 十、换机器清单

1. 装 Python 3(只要标准库, 不需要 Tk): `python -c "import ctypes; print('ok')"`
2. 把 `extensions/notify.ts`、`extensions/notify-popup.py` 链接到 `~/.pi/agent/extensions/`（映射与建链接见 [`deployment.md`](deployment.md)）
3. 拷 `.claude/settings.json` 里第四节那 4 条 hook(按需换成 popup 写法, 并改 `<user>`)
4. 按第七节验一遍, pi 侧 `/reload`
5. 想静音就把 `PI_NOTIFY_SOUND=0` 写进用户环境变量; 想恢复 `Pi` 固定标题用 `PI_NOTIFY_TITLE=given`
