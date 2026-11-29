"""Pi notify 的弹窗后端: 右上角置顶卡片, 不依赖 Windows toast 管道.

为什么不用 toast: 当前台窗口是全屏(如全屏终端)时, Windows 会把通知横幅压掉,
只留一条记录在通知中心. 这个窗口用 tkinter 顶层窗口 + topmost, 全屏终端也可见.

用法: python notify-popup.py <title> <body>
标题默认识别为"当前终端窗口名"(见 resolve_window_title), 识别不到才用传入的 title.

点击卡片或 8 秒后自动消失.
"""

import ctypes
import ctypes.wintypes as wt
import os
import sys
import tkinter as tk

try:
    import winsound
except ImportError:  # 非 Windows 平台
    winsound = None

TITLE_FALLBACK = sys.argv[1] if len(sys.argv) > 1 else "Pi"
BODY = sys.argv[2] if len(sys.argv) > 2 else "Task complete"

# PI_NOTIFY_SOUND=0 关闭声音
SOUND_ENABLED = os.environ.get("PI_NOTIFY_SOUND", "1").strip() != "0"
# PI_NOTIFY_TITLE=given 时不做窗口名识别, 直接用传入的 title
TITLE_MODE = os.environ.get("PI_NOTIFY_TITLE", "window").strip().lower()

TITLE_MAX_CHARS = 56
TITLE_FONT_SIZE = 19
BODY_FONT_SIZE = 16

BG = "#1f2430"
FG_TITLE = "#8ab4f8"
FG_BODY = "#e6e6e6"
BORDER = "#3b4b63"

WIDTH = 680
MIN_HEIGHT = 213
MARGIN_X = 24
MARGIN_Y = 24
PADDING = 20
TIMEOUT_MS = 8000

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

TH32CS_SNAPPROCESS = 0x00000002


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wt.DWORD),
        ("cntUsage", wt.DWORD),
        ("th32ProcessID", wt.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wt.DWORD),
        ("cntThreads", wt.DWORD),
        ("th32ParentProcessID", wt.DWORD),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", wt.DWORD),
        ("szExeFile", ctypes.c_wchar * 260),
    ]


def parent_map() -> dict:
    """pid -> 父 pid 快照"""
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    entry = PROCESSENTRY32W()
    entry.dwSize = ctypes.sizeof(entry)
    result = {}
    ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
    while ok:
        result[entry.th32ProcessID] = entry.th32ParentProcessID
        ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
    kernel32.CloseHandle(snap)
    return result


def visible_windows_by_pid() -> dict:
    """pid -> [(hwnd, 标题), ...], 只收可见且有标题的顶层窗口"""
    result = {}

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def callback(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        pid = wt.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        result.setdefault(pid.value, []).append((hwnd, buf.value))
        return True

    user32.EnumWindows(callback, 0)
    return result


def foreground_title() -> str:
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return ""
    length = user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value


def resolve_window_title() -> str:
    """沿父进程链找第一个拥有可见顶层窗口的进程, 用它的标题当通知标题
 
    多开 pi 时能区分是哪个终端窗口; 找不到就退前台窗口标题.
    """
    if TITLE_MODE != "window":
        return ""
    parents = parent_map()
    windows = visible_windows_by_pid()
    pid = os.getpid()
    for _ in range(10):
        pid = parents.get(pid, 0)
        if not pid:
            break
        if pid in windows:
            return windows[pid][0][1]
    return foreground_title()


def shorten(text: str) -> str:
    text = " ".join(text.split())
    if len(text) <= TITLE_MAX_CHARS:
        return text
    return text[: TITLE_MAX_CHARS - 1] + "\u2026"


def play_sound() -> None:
    """播系统通知音, 异步播放且失败静默"""
    if not SOUND_ENABLED or winsound is None:
        return
    flags = winsound.SND_ASYNC | winsound.SND_NODEFAULT
    try:
        winsound.PlaySound("SystemNotification", flags | winsound.SND_ALIAS)
    except RuntimeError:
        try:
            winsound.MessageBeep()
        except RuntimeError:
            pass


def main() -> None:
    title = shorten(resolve_window_title() or TITLE_FALLBACK)

    root = tk.Tk()
    root.withdraw()

    screen_w = root.winfo_screenwidth()

    win = tk.Toplevel(root)
    win.overrideredirect(True)
    win.attributes("-topmost", True)
    win.configure(bg=BORDER)

    inner = tk.Frame(win, bg=BG, width=WIDTH - 2)
    inner.pack(fill="both", expand=True, padx=1, pady=1)

    tk.Label(
        inner, text=title, bg=BG, fg=FG_TITLE,
        font=("Segoe UI", TITLE_FONT_SIZE, "bold"), anchor="w",
    ).pack(fill="x", padx=PADDING, pady=(18, 8))

    tk.Label(
        inner, text=BODY, bg=BG, fg=FG_BODY,
        font=("Segoe UI", BODY_FONT_SIZE), anchor="nw", justify="left",
        wraplength=WIDTH - PADDING * 2 - 4,
    ).pack(fill="both", expand=True, padx=PADDING, pady=(0, 18))

    win.update_idletasks()
    height = max(win.winfo_reqheight(), MIN_HEIGHT)
    x = screen_w - WIDTH - MARGIN_X
    y = MARGIN_Y
    win.geometry(f"{WIDTH}x{height}+{x}+{y}")

    # 点击任意位置关闭
    for widget in (win, inner, *inner.winfo_children()):
        widget.bind("<Button-1>", lambda _event: root.destroy())

    if os.environ.get("PI_NOTIFY_DEBUG") == "1":
        print(f"title={title!r} size={WIDTH}x{height} at ({x},{y})", file=sys.stderr)

    play_sound()
    win.after(TIMEOUT_MS, root.destroy)
    root.mainloop()


if __name__ == "__main__":
    main()
