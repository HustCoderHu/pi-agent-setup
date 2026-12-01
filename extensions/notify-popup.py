"""Pi notify 的弹窗后端: 右上角置顶卡片, 不依赖 Windows toast 管道.

为什么不用 toast: 当前台窗口是全屏(如全屏终端)时, Windows 会把通知横幅压掉,
只留一条记录在通知中心. 这个窗口用原生 Win32 弹窗 + topmost, 全屏终端也可见.

为什么不用 tkinter: Tk 在 map 窗口时会自己激活它; 即便给窗口打 WS_EX_NOACTIVATE,
或者事后 SetForegroundWindow 还焦点, 都只是补救(后台进程还常被前台锁拒绝),
用户能看到焦点被抢一下. 这里直接用 CreateWindowExW(WS_EX_NOACTIVATE) 建窗,
再用 ShowWindow(SW_SHOWNOACTIVATE) 显示, 从建窗口那刻起就不激活, 不抢焦点.

用法: python notify-popup.py <title> <body>
标题默认识别为"当前终端窗口名"(见 resolve_window_title), 识别不到才用传入的 title.

点击卡片 / 右上角 X, 或 8 秒后自动消失.
"""

import ctypes
import ctypes.wintypes as wt
import os
import sys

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

# 以下尺寸均为 96 dpi 下的逻辑像素, 实际按显示器 DPI 缩放
TITLE_FONT_PT = 16
BODY_FONT_PT = 13
# 卡片宽度 = 原 680 的 1/3 (相对旧版 453 减半)
WIDTH = 227
MIN_HEIGHT = 107
MARGIN_X = 24
MARGIN_Y = 24
# 卡片顶边的纵向位置占工作区高度的比例 (0.25 = 1/4 高度处)
POSITION_Y_RATIO = 0.25
PADDING = 10
TIMEOUT_MS = 8000

# 右上角关闭按钮 (逻辑像素, 随 DPI 缩放)
CLOSE_SIZE = 16
CLOSE_MARGIN = 4
CLOSE_PEN = 2
CLOSE_GLYPH_RATIO = 0.26  # X 笔画到按钮边缘的内缩比例

# COLORREF 0x00BBGGRR = 亮绿底 + 深色字, 保证对比度
BG = 0x32CD32       # #32CD32 亮绿
FG_TITLE = 0x0B3D0B  # #0B3D0B 深绿标题
FG_BODY = 0x0F2410   # #10240F 近黑正文
BORDER = 0x1F7A1F    # #1F7A1F 深绿描边
CLOSE_FG = 0x0B3D0B       # X 常态颜色 (深绿)
CLOSE_HOVER_FG = 0x00FFFFFF  # 悬停时 X 颜色 (白)
CLOSE_HOVER_BG = 0x1F7A1F    # 悬停时按钮底色 (深绿)

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32
shcore = getattr(ctypes.windll, "shcore", None)

TH32CS_SNAPPROCESS = 0x00000002

# 窗口样式
WS_POPUP = 0x80000000
WS_EX_NOACTIVATE = 0x08000000
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_TOPMOST = 0x00000008
SW_SHOWNOACTIVATE = 4
MONITOR_DEFAULTTONEAREST = 2
IDC_ARROW = 32512
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_ROUND = 2

# 消息
WM_PAINT = 0x000F
WM_DESTROY = 0x0002
WM_CLOSE = 0x0010
WM_LBUTTONDOWN = 0x0201
WM_MOUSEMOVE = 0x0200
WM_MOUSELEAVE = 0x02A3
WM_SETCURSOR = 0x0020
WM_TIMER = 0x0113
WM_ERASEBKGND = 0x0014

# TrackMouseEvent
TME_LEAVE = 0x00000002
PS_SOLID = 0

# 绘制
DT_LEFT = 0x0000
DT_SINGLELINE = 0x0020
DT_WORDBREAK = 0x0010
DT_NOPREFIX = 0x0800
DT_END_ELLIPSIS = 0x8000
DT_CALCRECT = 0x0400
DT_TOP = 0x0000
TRANSPARENT = 1
FW_NORMAL = 400
FW_BOLD = 700
DEFAULT_CHARSET = 1
CLEARTYPE_QUALITY = 5

LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)


class WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", wt.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wt.HINSTANCE),
        ("hIcon", wt.HICON),
        ("hCursor", wt.HANDLE),
        ("hbrBackground", wt.HBRUSH),
        ("lpszMenuName", wt.LPCWSTR),
        ("lpszClassName", wt.LPCWSTR),
    ]


class PAINTSTRUCT(ctypes.Structure):
    _fields_ = [
        ("hdc", wt.HDC),
        ("fErase", wt.BOOL),
        ("rcPaint", wt.RECT),
        ("fRestore", wt.BOOL),
        ("fIncUpdate", wt.BOOL),
        ("rgbReserved", ctypes.c_byte * 32),
    ]


class TRACKMOUSEEVENT(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("dwFlags", wt.DWORD),
        ("hwndTrack", wt.HWND),
        ("dwHoverTime", wt.DWORD),
    ]


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("rcMonitor", wt.RECT),
        ("rcWork", wt.RECT),
        ("dwFlags", wt.DWORD),
    ]


# 64 位下必须声明类型, 否则句柄会被截断成 int, lparam 也会溢出
user32.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.RegisterClassW.argtypes = [ctypes.POINTER(WNDCLASSW)]
user32.RegisterClassW.restype = wt.ATOM
user32.CreateWindowExW.argtypes = [
    wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    wt.HWND, wt.HMENU, wt.HINSTANCE, ctypes.c_void_p,
]
user32.CreateWindowExW.restype = wt.HWND
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
user32.ShowWindow.restype = wt.BOOL
user32.MoveWindow.argtypes = [wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.BOOL]
user32.MoveWindow.restype = wt.BOOL
user32.SetTimer.argtypes = [wt.HWND, ctypes.c_size_t, wt.UINT, ctypes.c_void_p]
user32.SetTimer.restype = ctypes.c_size_t
user32.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]
user32.GetMessageW.restype = wt.BOOL
user32.BeginPaint.argtypes = [wt.HWND, ctypes.POINTER(PAINTSTRUCT)]
user32.BeginPaint.restype = wt.HDC
user32.EndPaint.argtypes = [wt.HWND, ctypes.POINTER(PAINTSTRUCT)]
user32.GetDC.argtypes = [wt.HWND]
user32.GetDC.restype = wt.HDC
user32.ReleaseDC.argtypes = [wt.HWND, wt.HDC]
user32.GetClientRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
user32.FillRect.argtypes = [wt.HDC, ctypes.POINTER(wt.RECT), wt.HBRUSH]
user32.DrawTextW.argtypes = [wt.HDC, wt.LPCWSTR, ctypes.c_int, ctypes.POINTER(wt.RECT), wt.UINT]
user32.DrawTextW.restype = ctypes.c_int
user32.GetDpiForSystem.restype = wt.UINT
gdi32.CreateCompatibleDC.argtypes = [wt.HDC]
gdi32.CreateCompatibleDC.restype = wt.HDC
gdi32.DeleteDC.argtypes = [wt.HDC]
gdi32.CreateSolidBrush.argtypes = [wt.DWORD]
gdi32.CreateSolidBrush.restype = wt.HBRUSH
gdi32.CreateFontW.restype = wt.HFONT
gdi32.SelectObject.argtypes = [wt.HDC, wt.HGDIOBJ]
gdi32.SelectObject.restype = wt.HGDIOBJ
gdi32.DeleteObject.argtypes = [wt.HGDIOBJ]
gdi32.SetBkMode.argtypes = [wt.HDC, ctypes.c_int]
gdi32.SetTextColor.argtypes = [wt.HDC, wt.DWORD]
gdi32.CreatePen.argtypes = [ctypes.c_int, ctypes.c_int, wt.DWORD]
gdi32.CreatePen.restype = wt.HPEN
user32.LoadCursorW.argtypes = [wt.HINSTANCE, wt.LPCWSTR]
user32.LoadCursorW.restype = wt.HANDLE
user32.SetCursor.argtypes = [wt.HANDLE]
user32.SetCursor.restype = wt.HANDLE
user32.InvalidateRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT), wt.BOOL]
user32.TrackMouseEvent.argtypes = [ctypes.POINTER(TRACKMOUSEEVENT)]
gdi32.MoveToEx.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
gdi32.LineTo.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int]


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


def resolve_owner_window() -> int:
    """沿父进程链找第一个拥有可见顶层窗口的进程, 返回该窗口句柄

    多开 pi 时能定位是哪个终端窗口(也决定了弹窗放在哪块显示器).
    """
    parents = parent_map()
    windows = visible_windows_by_pid()
    pid = os.getpid()
    for _ in range(10):
        pid = parents.get(pid, 0)
        if not pid:
            break
        if pid in windows:
            return windows[pid][0][0]
    return 0


def resolve_window_title(owner: int) -> str:
    """通知标题: 优先用终端窗口名, 识别不到就前台窗口标题

    TITLE_MODE=given 时不做识别, 直接用传入的 title.
    """
    if TITLE_MODE != "window":
        return ""
    if owner:
        length = user32.GetWindowTextLengthW(owner)
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(owner, buf, length + 1)
            return buf.value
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


def enable_dpi_awareness() -> None:
    """按显示器 DPI 定位与缩放, 否则高 DPI 下卡片会糊/位置错"""
    try:
        # -4 = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return
    except (AttributeError, OSError):
        pass
    try:
        user32.SetProcessDPIAware()
    except (AttributeError, OSError):
        pass


def target_monitor(owner: int) -> int:
    """弹窗放在 pi 所在终端的那块显示器; 找不到就看鼠标在哪块"""
    if owner and user32.IsWindow(owner):
        return user32.MonitorFromWindow(owner, MONITOR_DEFAULTTONEAREST)
    point = wt.POINT()
    user32.GetCursorPos(ctypes.byref(point))
    return user32.MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST)


def monitor_work_area(monitor: int) -> wt.RECT:
    """显示器的可用区域(排除任务栏)"""
    info = MONITORINFO()
    info.cbSize = ctypes.sizeof(info)
    if monitor and user32.GetMonitorInfoW(monitor, ctypes.byref(info)):
        return info.rcWork
    rect = wt.RECT()
    user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0)  # SPI_GETWORKAREA
    return rect


def monitor_dpi(monitor: int) -> int:
    """目标显示器的有效 DPI, 取不到就退 96"""
    try:
        dpi_x = wt.UINT()
        dpi_y = wt.UINT()
        # MDT_EFFECTIVE_DPI = 0
        if shcore.GetDpiForMonitor(monitor, 0, ctypes.byref(dpi_x), ctypes.byref(dpi_y)) == 0:
            if dpi_x.value:
                return dpi_x.value
    except (AttributeError, OSError):
        pass
    try:
        return user32.GetDpiForSystem() or 96
    except (AttributeError, OSError):
        return 96


class Layout:
    """一张卡片的尺寸与字体句柄, 全部按当前显示器 DPI 缩放"""

    def __init__(self, dpi: int) -> None:
        scale = dpi / 96.0
        self.dpi = dpi
        self.width = round(WIDTH * scale)
        self.padding = round(PADDING * scale)
        self.pad_top = round(9 * scale)
        self.gap = round(4 * scale)
        self.pad_bottom = round(9 * scale)
        self.margin_x = round(MARGIN_X * scale)
        self.margin_y = round(MARGIN_Y * scale)
        self.min_height = round(MIN_HEIGHT * scale)
        self.text_width = self.width - 2 * self.padding - 2
        # 右上角关闭按钮几何 (相对卡片窗口)
        self.close_size = round(CLOSE_SIZE * scale)
        self.close_margin = round(CLOSE_MARGIN * scale)
        self.close_x = self.width - self.close_margin - self.close_size
        self.close_y = self.close_margin
        self.close_pad = round(self.close_size * CLOSE_GLYPH_RATIO)
        # 标题右侧要给 X 留位, 避免长标题盖到按钮
        self.title_width = self.width - self.padding - self.close_margin - self.close_size - self.gap - 1
        self.title_font = self._font(TITLE_FONT_PT, FW_BOLD)
        self.body_font = self._font(BODY_FONT_PT, FW_NORMAL)
        self.bg_brush = gdi32.CreateSolidBrush(BG)
        self.border_brush = gdi32.CreateSolidBrush(BORDER)
        self.hover_brush = gdi32.CreateSolidBrush(CLOSE_HOVER_BG)
        pen_w = max(1, round(CLOSE_PEN * scale))
        self.close_pen = gdi32.CreatePen(PS_SOLID, pen_w, CLOSE_FG)
        self.close_pen_hover = gdi32.CreatePen(PS_SOLID, pen_w, CLOSE_HOVER_FG)
        self.height = self.min_height
        self.title_h = round(17 * scale)

    def _font(self, pt: int, weight: int) -> int:
        height = -round(pt * self.dpi / 72)
        return gdi32.CreateFontW(
            height, 0, 0, 0, weight, 0, 0, 0,
            DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, "Segoe UI",
        )

    def release(self) -> None:
        for handle in (
            self.title_font, self.body_font, self.bg_brush, self.border_brush,
            self.hover_brush, self.close_pen, self.close_pen_hover,
        ):
            gdi32.DeleteObject(handle)

    def measure(self, title: str, body: str) -> int:
        """算出标题 + 正文换行后的卡片高度"""
        hdc = gdi32.CreateCompatibleDC(None)
        try:
            rect = wt.RECT(0, 0, self.title_width, 0)
            gdi32.SelectObject(hdc, self.title_font)
            title_h = user32.DrawTextW(
                hdc, title, -1, ctypes.byref(rect),
                DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX | DT_CALCRECT,
            )
            rect = wt.RECT(0, 0, self.text_width, 0)
            gdi32.SelectObject(hdc, self.body_font)
            body_h = user32.DrawTextW(
                hdc, body, -1, ctypes.byref(rect),
                DT_WORDBREAK | DT_NOPREFIX | DT_CALCRECT,
            )
        finally:
            gdi32.DeleteDC(hdc)

        self.title_h = title_h
        height = self.pad_top + title_h + self.gap + body_h + self.pad_bottom + 2
        self.height = max(self.min_height, height)
        return self.height


class Popup:
    """一个不激活的置顶卡片窗口"""

    CLASS_NAME = "PiNotifyPopup"

    def __init__(self, title: str, body: str, monitor: int) -> None:
        self.title = title
        self.body = body
        self.monitor = monitor
        self.layout: Layout | None = None
        self._wndproc_ref = WNDPROC(self._wndproc)  # 保持引用, 否则回调被回收
        self.hwnd = 0
        self.hover_close = False
        self._tracking_leave = False
        # 显式给窗口一个箭头光标: 类光标为 NULL 时, 悬停会沿用系统残留的忙碌光标(转圈)
        self.cursor = user32.LoadCursorW(None, ctypes.c_wchar_p(IDC_ARROW))

    def _round_corners(self) -> None:
        """Win11 圆角; 老系统调用失败就算了"""
        try:
            value = ctypes.c_int(DWMWCP_ROUND)
            ctypes.windll.dwmapi.DwmSetWindowAttribute(
                self.hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ctypes.byref(value), ctypes.sizeof(value)
            )
        except (AttributeError, OSError):
            pass

    def create(self) -> bool:
        hinst = kernel32.GetModuleHandleW(None)
        wc = WNDCLASSW()
        wc.lpfnWndProc = self._wndproc_ref
        wc.hInstance = hinst
        wc.hCursor = self.cursor
        wc.lpszClassName = self.CLASS_NAME
        if not user32.RegisterClassW(ctypes.byref(wc)):
            # 类已注册(重复运行同一进程不会发生)时继续
            if kernel32.GetLastError() != 1410:
                return False

        ex_style = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST
        self.hwnd = user32.CreateWindowExW(
            ex_style, self.CLASS_NAME, "Pi notify", WS_POPUP,
            0, 0, 100, 100, None, None, hinst, None,
        )
        return bool(self.hwnd)

    def _hit_close(self, x: int, y: int) -> bool:
        if self.layout is None:
            return False
        return (
            self.layout.close_x <= x < self.layout.close_x + self.layout.close_size
            and self.layout.close_y <= y < self.layout.close_y + self.layout.close_size
        )

    def _wndproc(self, hwnd, msg, wparam, lparam):
        if msg == WM_PAINT:
            self._paint(hwnd)
            return 0
        if msg == WM_ERASEBKGND:
            return 1
        if msg == WM_SETCURSOR:
            user32.SetCursor(self.cursor)
            return 1
        if msg == WM_MOUSEMOVE:
            x = ctypes.c_short(lparam & 0xFFFF).value
            y = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            hover = self._hit_close(x, y)
            if hover != self.hover_close:
                self.hover_close = hover
                user32.InvalidateRect(hwnd, None, False)
            if not self._tracking_leave:
                tme = TRACKMOUSEEVENT()
                tme.cbSize = ctypes.sizeof(tme)
                tme.dwFlags = TME_LEAVE
                tme.hwndTrack = hwnd
                user32.TrackMouseEvent(ctypes.byref(tme))
                self._tracking_leave = True
            return 0
        if msg == WM_MOUSELEAVE:
            self._tracking_leave = False
            if self.hover_close:
                self.hover_close = False
                user32.InvalidateRect(hwnd, None, False)
            return 0
        if msg in (WM_LBUTTONDOWN, WM_TIMER, WM_CLOSE):
            user32.DestroyWindow(hwnd)
            return 0
        if msg == WM_DESTROY:
            user32.PostQuitMessage(0)
            return 0
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def _paint(self, hwnd) -> None:
        if self.layout is None:
            return
        ps = PAINTSTRUCT()
        hdc = user32.BeginPaint(hwnd, ctypes.byref(ps))
        try:
            rc = wt.RECT()
            user32.GetClientRect(hwnd, ctypes.byref(rc))
            user32.FillRect(hdc, ctypes.byref(rc), self.layout.border_brush)
            inner = wt.RECT(1, 1, rc.right - 1, rc.bottom - 1)
            user32.FillRect(hdc, ctypes.byref(inner), self.layout.bg_brush)

            gdi32.SetBkMode(hdc, TRANSPARENT)
            gdi32.SetTextColor(hdc, FG_TITLE)
            gdi32.SelectObject(hdc, self.layout.title_font)
            rect = wt.RECT(
                self.layout.padding,
                self.layout.pad_top,
                self.layout.padding + self.layout.title_width,
                rc.bottom,
            )
            user32.DrawTextW(
                hdc, self.title, -1, ctypes.byref(rect),
                DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX | DT_TOP,
            )

            gdi32.SetTextColor(hdc, FG_BODY)
            gdi32.SelectObject(hdc, self.layout.body_font)
            rect = wt.RECT(
                self.layout.padding,
                self.layout.pad_top + self.layout.title_h + self.layout.gap,
                self.layout.padding + self.layout.text_width,
                rc.bottom,
            )
            user32.DrawTextW(
                hdc, self.body, -1, ctypes.byref(rect),
                DT_WORDBREAK | DT_NOPREFIX | DT_TOP,
            )
            self._paint_close(hdc)
        finally:
            user32.EndPaint(hwnd, ctypes.byref(ps))

    def _paint_close(self, hdc) -> None:
        """右上角 X 按钮; 悬停时填充底色并把笔画改白"""
        if self.layout is None:
            return
        lay = self.layout
        rect = wt.RECT(lay.close_x, lay.close_y, lay.close_x + lay.close_size, lay.close_y + lay.close_size)
        if self.hover_close:
            user32.FillRect(hdc, ctypes.byref(rect), lay.hover_brush)
        pen = lay.close_pen_hover if self.hover_close else lay.close_pen
        old_pen = gdi32.SelectObject(hdc, pen)
        try:
            left = lay.close_x + lay.close_pad
            top = lay.close_y + lay.close_pad
            right = lay.close_x + lay.close_size - lay.close_pad
            bottom = lay.close_y + lay.close_size - lay.close_pad
            gdi32.MoveToEx(hdc, left, top, None)
            gdi32.LineTo(hdc, right, bottom)
            gdi32.MoveToEx(hdc, right, top, None)
            gdi32.LineTo(hdc, left, bottom)
        finally:
            gdi32.SelectObject(hdc, old_pen)

    def show(self) -> None:
        self.layout = Layout(monitor_dpi(self.monitor))
        self.layout.measure(self.title, self.body)
        area = monitor_work_area(self.monitor)
        x = area.right - self.layout.width - self.layout.margin_x
        # 纵向位置: 卡片顶边放在工作区高度的 3/4 处, 超出底部则回贴底部
        work_h = area.bottom - area.top
        y = area.top + round(work_h * POSITION_Y_RATIO)
        if y + self.layout.height > area.bottom:
            y = area.bottom - self.layout.height
        user32.MoveWindow(self.hwnd, x, y, self.layout.width, self.layout.height, False)
        self._round_corners()
        # 关键: 不激活地显示, 前台焦点留在用户原窗口(终端 / settings 等)
        user32.ShowWindow(self.hwnd, SW_SHOWNOACTIVATE)
        user32.SetTimer(self.hwnd, 1, TIMEOUT_MS, None)

        if os.environ.get("PI_NOTIFY_DEBUG") == "1":
            print(
                f"title={self.title!r} size={self.layout.width}x{self.layout.height} "
                f"at ({x},{y}) dpi={self.layout.dpi}",
                file=sys.stderr,
            )

    def run(self) -> None:
        msg = wt.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))


def main() -> None:
    enable_dpi_awareness()
    owner = resolve_owner_window()
    title = shorten(resolve_window_title(owner) or TITLE_FALLBACK)
    popup = Popup(title, BODY, target_monitor(owner))
    if not popup.create():
        return
    popup.show()
    play_sound()
    popup.run()


if __name__ == "__main__":
    main()
