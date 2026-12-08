// The screen helper's Windows side, compiled by helper.ps1 with Add-Type (Windows PowerShell 5.1: C# 5, so no newer syntax).
// It is kept dumb: Tavi works out every position and picture size and sends real pixels; this only does what it is told,
// and refuses by itself, at the last moment, when:
//   - he has taken the mouse and keyboard (his own input, seen by low-level hooks; the code of a key is never read),
//   - his own input cannot be checked (the hooks' heartbeat is missing),
//   - the PC is locked or showing a security prompt (the input desktop is not "Default"),
//   - the target is Tavi's own window, or the place to type is a password box.
// Every thread it starts works in real pixels on every monitor (per-monitor DPI awareness, version 2).
// The sign on his screen is kept out of every screenshot (SetWindowDisplayAffinity), or hidden while one is taken.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

namespace TaviHands
{
    public delegate IntPtr LowLevelProc(int code, IntPtr wParam, IntPtr lParam);
    public delegate bool MonitorEnumProc(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data);
    public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr data);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct MONITORINFOEX { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
    [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
    [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT ptScreenPos; }
    [StructLayout(LayoutKind.Sequential)] public struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
    [StructLayout(LayoutKind.Sequential)] public struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo; }

    public static class Native
    {
        [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc proc, IntPtr data);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfoW(IntPtr monitor, ref MONITORINFOEX info);
        [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint dpiX, out uint dpiY);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
        [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO info);
        [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
        [DllImport("user32.dll")] public static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int width, int height, uint step, IntPtr brush, uint flags);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("user32.dll")] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern uint MapVirtualKeyW(uint code, uint type);
        [DllImport("user32.dll")] public static extern IntPtr SetWindowsHookExW(int id, LowLevelProc proc, IntPtr module, uint thread);
        [DllImport("user32.dll")] public static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandleW(string name);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadLibraryW(string name);
        [DllImport("kernel32.dll", CharSet = CharSet.Ansi)] public static extern IntPtr GetProcAddress(IntPtr module, string name);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] public static extern int GetMessageW(out MSG msg, IntPtr hwnd, uint min, uint max);
        [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG msg);
        [DllImport("user32.dll")] public static extern IntPtr DispatchMessageW(ref MSG msg);
        [DllImport("user32.dll")] public static extern UIntPtr SetTimer(IntPtr hwnd, UIntPtr id, uint ms, IntPtr proc);
        [DllImport("user32.dll")] public static extern bool PostThreadMessageW(uint thread, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
        [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformationW(IntPtr obj, int index, StringBuilder info, int length, out int needed);
        [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc proc, IntPtr data);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int max);
        [DllImport("user32.dll")] public static extern int GetWindowTextLengthW(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr hwnd, int index);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
        [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
    }

    /** One monitor in real pixels. */
    public class Monitor
    {
        public string Device; public int Left; public int Top; public int Width; public int Height; public int Dpi; public bool Primary;
        public Monitor(string device, int left, int top, int width, int height, int dpi, bool primary)
        { Device = device ?? ""; Left = left; Top = top; Width = width; Height = height; Dpi = dpi; Primary = primary; }
        public Dictionary<string, object> ToJson()
        {
            var d = new Dictionary<string, object>();
            d["device"] = Device; d["left"] = Left; d["top"] = Top; d["width"] = Width; d["height"] = Height; d["dpi"] = Dpi; d["primary"] = Primary;
            return d;
        }
    }

    /** A window of the sign: click-through, never focused, on top, and kept out of screenshots. */
    public class SignForm : Form
    {
        public bool Excluded;
        public SignForm()
        {
            FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual; Opacity = 0.92;
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            // layered, click-through, tool window (no taskbar button), never activated, topmost
            get { CreateParams cp = base.CreateParams; cp.ExStyle |= 0x80000 | 0x20 | 0x80 | 0x08000000 | 0x8; return cp; }
        }
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            // WDA_EXCLUDEFROMCAPTURE: shown on his monitor, absent from every screenshot, the hands' own included.
            Excluded = Native.SetWindowDisplayAffinity(Handle, 0x11);
        }
    }

    /** The sign: a pill while full hands is open, and a frame round the screen being driven. */
    public class Sign
    {
        SignForm pill; Label label; SignForm[] edges; Thread thread;
        readonly ManualResetEvent ready = new ManualResetEvent(false);
        List<Form> hiddenForCapture = new List<Form>();

        public bool Excluded
        {
            get
            {
                if (pill == null) return true;
                if (!pill.Excluded) return false;
                foreach (SignForm e in edges) if (!e.Excluded) return false;
                return true;
            }
        }

        public void Start()
        {
            thread = new Thread(Loop);
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            ready.WaitOne(5000);
        }

        void Loop()
        {
            Helper.UseMonitorDpi();
            // A fault on this thread must never put up a box on his screen: it is ignored, and the sign may simply be missing.
            try { Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException); } catch (InvalidOperationException) { }
            Application.ThreadException += delegate { };
            try { MakeAndRun(); } catch (Exception) { ready.Set(); }
        }

        void MakeAndRun()
        {
            pill = new SignForm();
            pill.BackColor = Color.FromArgb(32, 33, 38);
            label = new Label();
            label.AutoSize = false; label.Dock = DockStyle.Fill; label.TextAlign = ContentAlignment.MiddleCenter;
            label.ForeColor = Color.White; label.BackColor = pill.BackColor;
            pill.Controls.Add(label);
            edges = new SignForm[4];
            for (int i = 0; i < 4; i++) { edges[i] = new SignForm(); edges[i].BackColor = Color.FromArgb(242, 140, 40); }
            // Create every window now, so each is kept out of screenshots before it is ever shown.
            IntPtr made = pill.Handle;
            foreach (SignForm e in edges) made = e.Handle;
            ready.Set();
            Application.Run();
        }

        public void Show(string text, Rectangle at, int dpi, Rectangle frame)
        {
            if (pill == null) return;
            pill.Invoke((MethodInvoker)delegate
            {
                if (string.IsNullOrEmpty(text)) { pill.Hide(); foreach (SignForm e in edges) e.Hide(); return; }
                float scale = Math.Max(1f, dpi / 96f);
                label.Font = new Font("Segoe UI", 13f * scale, GraphicsUnit.Pixel);
                label.Text = text;
                Size size = TextRenderer.MeasureText(text, label.Font);
                int width = size.Width + (int)(32 * scale), height = (int)(30 * scale);
                pill.Bounds = new Rectangle(at.Left + Math.Max(0, (at.Width - width) / 2), at.Top + (int)(10 * scale), width, height);
                using (GraphicsPath path = new GraphicsPath())
                {
                    int r = height;
                    path.AddArc(0, 0, r, r, 90, 180); path.AddArc(width - r, 0, r, r, 270, 180); path.CloseFigure();
                    pill.Region = new Region(path);
                }
                if (!pill.Visible) pill.Show();
                if (frame.Width <= 0 || frame.Height <= 0) { foreach (SignForm e in edges) e.Hide(); return; }
                int t = Math.Max(3, (int)(4 * scale));
                edges[0].Bounds = new Rectangle(frame.Left, frame.Top, frame.Width, t);
                edges[1].Bounds = new Rectangle(frame.Left, frame.Bottom - t, frame.Width, t);
                edges[2].Bounds = new Rectangle(frame.Left, frame.Top, t, frame.Height);
                edges[3].Bounds = new Rectangle(frame.Right - t, frame.Top, t, frame.Height);
                foreach (SignForm e in edges) if (!e.Visible) e.Show();
            });
        }

        /** Only when Windows could not keep the sign out of screenshots: hide it while one is taken. */
        public bool HideForCapture()
        {
            if (pill == null) return false;
            hiddenForCapture.Clear();
            pill.Invoke((MethodInvoker)delegate
            {
                if (pill.Visible) { hiddenForCapture.Add(pill); pill.Hide(); }
                foreach (SignForm e in edges) if (e.Visible) { hiddenForCapture.Add(e); e.Hide(); }
            });
            if (hiddenForCapture.Count > 0) Thread.Sleep(80);
            return hiddenForCapture.Count > 0;
        }

        public void ShowAfterCapture()
        {
            if (pill == null) return;
            pill.Invoke((MethodInvoker)delegate { foreach (Form f in hiddenForCapture) f.Show(); hiddenForCapture.Clear(); });
        }

        public void Close()
        {
            if (pill == null) return;
            try { pill.Invoke((MethodInvoker)delegate { Application.ExitThread(); }); } catch (Exception) { }
        }
    }

    public static class Helper
    {
        public const int MAX_SIDE = 1456;
        public const long MAX_PIXELS = 1092L * 1092L;
        static readonly IntPtr OURS = new IntPtr(0x54415649);  // marks the input the hands send
        static readonly IntPtr PROBE = new IntPtr(0x54415650); // marks the heartbeat check of the hooks
        const uint MOUSEEVENTF_MOVE = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;
        const uint MIDDLEDOWN = 0x0020, MIDDLEUP = 0x0040, WHEEL = 0x0800, HWHEEL = 0x1000;
        const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
        const int GWL_EXSTYLE = -20, WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80, WS_EX_LAYERED = 0x80000;

        static readonly object writeLock = new object();
        static TextWriter output = Console.Out;
        static JavaScriptSerializer json;
        static int ownPid;
        static bool dpiOk;

        // His own input: low-level hooks, or the idle clock when hooks cannot be set.
        static volatile bool ownerControl;
        static int ownerSeq;
        static int reportedSeq;
        static volatile string ownerKind = "";
        static volatile string watchMode = "none";
        static volatile int loopTick;
        static int probeSeen;
        static volatile int anchorX, anchorY;
        static volatile int lastOwnTick;
        static readonly AutoResetEvent wake = new AutoResetEvent(false);
        static LowLevelProc keyboardProc, mouseProc;
        static IntPtr keyboardHook, mouseHook;
        static uint hookThreadId;

        static string[] taviPrograms = new string[0];
        static string[] taviBrowsers = new string[0];
        static Regex taviTitle;
        static Sign sign;

        // What the hands hold down from one input to the next (a drag's left button), to let go of on the way out.
        static readonly List<INPUT> holding = new List<INPUT>();

        // ---------------- the pure parts (the self-test runs these on made-up numbers) ----------------

        /** A picture size Tavi asks for: within the limits, and never larger than the area it shows. */
        public static bool SizeOk(int width, int height, int pw, int ph)
        {
            if (width < 1 || height < 1 || width > 100000 || height > 100000) return false;
            if (pw < 1 || ph < 1 || pw > MAX_SIDE || ph > MAX_SIDE) return false;
            if ((long)pw * ph > MAX_PIXELS) return false;
            return pw <= width && ph <= height;
        }

        /** Whether a real point is on one of the monitors. */
        public static bool InsideAny(List<Monitor> monitors, int x, int y)
        {
            foreach (Monitor m in monitors)
                if (x >= m.Left && y >= m.Top && x < m.Left + m.Width && y < m.Top + m.Height) return true;
            return false;
        }

        /** A short mark for the monitors as they are: Tavi sends it back with every pointer action, so a changed layout is refused. */
        public static string Mark(List<Monitor> monitors)
        {
            var parts = new List<string>();
            foreach (Monitor m in monitors)
                parts.Add(string.Format(CultureInfo.InvariantCulture, "{0}:{1},{2},{3},{4},{5}{6}", m.Device, m.Left, m.Top, m.Width, m.Height, m.Dpi, m.Primary ? "*" : ""));
            parts.Sort(StringComparer.Ordinal);
            return string.Join(";", parts.ToArray());
        }

        /** His mouse moved by itself further than 8 pixels from where the hands last put it. */
        public static bool Moved(int fromX, int fromY, int x, int y)
        {
            return Math.Abs(x - fromX) > 8 || Math.Abs(y - fromY) > 8;
        }

        /** The Windows key code for one of Tavi's key names (keys.ts KEY_NAMES), or -1 for anything else. */
        public static int KeyCode(string name)
        {
            if (name == null) return -1;
            switch (name)
            {
                case "ctrl": return 0x11;
                case "alt": return 0x12;
                case "shift": return 0x10;
                case "win": return 0x5B;
                case "enter": return 0x0D;
                case "tab": return 0x09;
                case "esc": return 0x1B;
                case "space": return 0x20;
                case "backspace": return 0x08;
                case "delete": return 0x2E;
                case "insert": return 0x2D;
                case "home": return 0x24;
                case "end": return 0x23;
                case "pageup": return 0x21;
                case "pagedown": return 0x22;
                case "up": return 0x26;
                case "down": return 0x28;
                case "left": return 0x25;
                case "right": return 0x27;
                case "menu": return 0x5D;
                case "minus": return 0xBD;
                case "plus": return 0xBB;
                case "comma": return 0xBC;
                case "period": return 0xBE;
                case "slash": return 0xBF;
                case "semicolon": return 0xBA;
                case "quote": return 0xDE;
                case "backquote": return 0xC0;
                case "leftbracket": return 0xDB;
                case "rightbracket": return 0xDD;
                case "backslash": return 0xDC;
            }
            if (name.Length == 1 && name[0] >= 'a' && name[0] <= 'z') return 0x41 + (name[0] - 'a');
            if (name.Length == 1 && name[0] >= '0' && name[0] <= '9') return 0x30 + (name[0] - '0');
            if (name.Length >= 2 && name.Length <= 3 && name[0] == 'f')
            {
                int n;
                string digits = name.Substring(1);
                if (int.TryParse(digits, NumberStyles.None, CultureInfo.InvariantCulture, out n) && n >= 1 && n <= 24 && digits == n.ToString(CultureInfo.InvariantCulture)) return 0x70 + n - 1;
            }
            return -1;
        }

        static bool Extended(int vk)
        {
            return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5D;
        }

        public static void SetTaviRule(string[] programs, string[] browsers, string title)
        {
            taviPrograms = programs ?? new string[0];
            taviBrowsers = browsers ?? new string[0];
            taviTitle = string.IsNullOrEmpty(title) ? null : new Regex(title, RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(200));
        }

        /** Tavi's own window: its desktop program, or a browser showing a page called Tavi. */
        public static bool IsTavi(string program, string title)
        {
            string p = (program ?? "").ToLowerInvariant();
            foreach (string t in taviPrograms) if (p == t) return true;
            if (taviTitle == null || string.IsNullOrEmpty(title)) return false;
            bool browser = false;
            foreach (string b in taviBrowsers) if (p == b) browser = true;
            if (!browser) return false;
            try { return taviTitle.IsMatch(title); } catch (RegexMatchTimeoutException) { return true; }
        }

        public static int CodePoints(string text)
        {
            int n = 0;
            for (int i = 0; i < text.Length; i++) { n++; if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1])) i++; }
            return n;
        }

        // ---------------- start-up ----------------

        /** Real pixels on every monitor, for the calling thread. Every thread the helper starts calls this first. */
        public static bool UseMonitorDpi()
        {
            try { return Native.SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero; }
            catch (EntryPointNotFoundException) { return false; }
        }

        public static int Run()
        {
            dpiOk = UseMonitorDpi();
            json = new JavaScriptSerializer();
            json.MaxJsonLength = int.MaxValue;
            ownPid = Process.GetCurrentProcess().Id;
            var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            writer.AutoFlush = true;
            output = writer;
            StartWatch();
            Thread reporter = new Thread(Reporter);
            reporter.IsBackground = true;
            reporter.Start();
            string line;
            while ((line = input.ReadLine()) != null)
            {
                Dictionary<string, object> req = null;
                try { req = json.DeserializeObject(line) as Dictionary<string, object>; } catch (Exception) { }
                if (req == null) continue;
                object id;
                req.TryGetValue("id", out id);
                string op = Str(req, "op");
                if (op == "bye") break;
                Dictionary<string, object> reply;
                try { reply = Handle(op, req); }
                catch (ArgumentException) { reply = Fail("bad"); }
                catch (Exception) { reply = Fail("failed"); }
                reply["id"] = id;
                Write(reply);
            }
            // "bye", or Tavi gone (its input closed): nothing is left held down, then it ends. Tavi gives it half a second.
            LetGo();
            if (hookThreadId != 0) Native.PostThreadMessageW(hookThreadId, 0x0012, IntPtr.Zero, IntPtr.Zero);
            if (sign != null) sign.Close();
            return 0;
        }

        static Dictionary<string, object> Handle(string op, Dictionary<string, object> req)
        {
            switch (op)
            {
                case "hello": return Hello(req);
                case "screens": return Screens();
                case "look": return Look(req);
                case "front": return Front();
                case "windows": { var r = Ok(); r["windows"] = ListWindows(60); return r; }
                case "click": return Click(req);
                case "hover": return Hover(req);
                case "drag": return Drag(req);
                case "scroll": return Scroll(req);
                case "type": return TypeText(req);
                case "keys": return Keys(req);
                case "focus": return Focus(req);
                case "open": return Open(req);
                case "sign": return SignOp(req);
                case "hand-back": return HandBack();
            }
            return Fail("unknown");
        }

        static Dictionary<string, object> Hello(Dictionary<string, object> req)
        {
            object t;
            var tavi = req.TryGetValue("tavi", out t) ? t as Dictionary<string, object> : null;
            if (tavi != null) SetTaviRule(Strings(tavi, "programs"), Strings(tavi, "browsers"), Str(tavi, "title"));
            var r = Screens();
            // Tavi starts afresh at hello (a move while the helper was starting is not a takeover of anything), and so
            // does the helper: otherwise it would refuse every input while Tavi offered no Hand back.
            r["watch"] = watchMode; r["alive"] = WatchAlive(); r["locked"] = Locked(); r["seq"] = ForgetOwner(); r["dpi"] = dpiOk;
            return r;
        }

        static List<Monitor> Monitors()
        {
            var list = new List<Monitor>();
            Native.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr h, IntPtr dc, ref RECT rect, IntPtr data)
            {
                var info = new MONITORINFOEX();
                info.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
                if (Native.GetMonitorInfoW(h, ref info))
                {
                    int dpi = 96;
                    try { uint dx, dy; if (Native.GetDpiForMonitor(h, 0, out dx, out dy) == 0 && dx > 0) dpi = (int)dx; } catch (Exception) { }
                    RECT m = info.rcMonitor;
                    list.Add(new Monitor(info.szDevice, m.Left, m.Top, m.Right - m.Left, m.Bottom - m.Top, dpi, (info.dwFlags & 1) != 0));
                }
                return true;
            }, IntPtr.Zero);
            return list;
        }

        static Dictionary<string, object> Screens()
        {
            var monitors = Monitors();
            var r = Ok();
            var list = new List<object>();
            foreach (Monitor m in monitors) list.Add(m.ToJson());
            r["monitors"] = list; r["mark"] = Mark(monitors);
            return r;
        }

        // ---------------- his own input ----------------

        static void StartWatch()
        {
            var ready = new ManualResetEvent(false);
            // If this thread fails, the hooks go and the heartbeat check fails with them: no hands.
            Thread hooks = new Thread(delegate() { UseMonitorDpi(); try { HookLoop(ready); } catch (Exception) { ready.Set(); } });
            hooks.IsBackground = true;
            hooks.Start();
            ready.WaitOne(5000);
            if (watchMode != "hooks")
            {
                // The plan's fallback: no hooks, so his use is read from Windows' idle clock against the hands' own sends.
                lastOwnTick = Environment.TickCount;
                watchMode = "clock";
            }
        }

        static void HookLoop(ManualResetEvent ready)
        {
            hookThreadId = Native.GetCurrentThreadId();
            keyboardProc = KeyboardHook;
            mouseProc = MouseHook;
            IntPtr module = Native.GetModuleHandleW(null);
            keyboardHook = Native.SetWindowsHookExW(13, keyboardProc, module, 0);
            mouseHook = Native.SetWindowsHookExW(14, mouseProc, module, 0);
            if (keyboardHook == IntPtr.Zero || mouseHook == IntPtr.Zero)
            {
                if (keyboardHook != IntPtr.Zero) Native.UnhookWindowsHookEx(keyboardHook);
                if (mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(mouseHook);
                keyboardHook = IntPtr.Zero; mouseHook = IntPtr.Zero; hookThreadId = 0;
                ready.Set();
                return;
            }
            POINT p;
            if (Native.GetCursorPos(out p)) { anchorX = p.X; anchorY = p.Y; }
            loopTick = Environment.TickCount;
            Native.SetTimer(IntPtr.Zero, UIntPtr.Zero, 250, IntPtr.Zero);
            watchMode = "hooks";
            ready.Set();
            MSG msg;
            while (Native.GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                if (msg.message == 0x0113) loopTick = Environment.TickCount;
                Native.TranslateMessage(ref msg);
                Native.DispatchMessageW(ref msg);
            }
            Native.UnhookWindowsHookEx(keyboardHook);
            Native.UnhookWindowsHookEx(mouseHook);
        }

        // Whether a key went down by his own hand. Only the flags are read: the key itself is never read, let alone kept.
        static IntPtr KeyboardHook(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code >= 0)
            {
                int flags = Marshal.ReadInt32(lParam, 8);
                int message = wParam.ToInt32();
                if ((flags & 0x10) == 0 && (message == 0x0100 || message == 0x0104)) OwnerInput("key");
            }
            return Native.CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
        }

        // His clicks, wheel and moves of more than 8 pixels. Input sent by a program (the hands' own included) is not his.
        static IntPtr MouseHook(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code >= 0)
            {
                MSLLHOOKSTRUCT m = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                int message = wParam.ToInt32();
                if ((m.flags & 1) != 0)
                {
                    if (m.dwExtraInfo == PROBE) Interlocked.Increment(ref probeSeen);
                    if (message == 0x0200) { anchorX = m.pt.X; anchorY = m.pt.Y; }
                }
                else if (message == 0x0200) { if (Moved(anchorX, anchorY, m.pt.X, m.pt.Y)) OwnerInput("move"); }
                else if (message != 0x0202 && message != 0x0205 && message != 0x0208 && message != 0x020C)
                    OwnerInput(message == 0x020A || message == 0x020E ? "wheel" : "click");
            }
            return Native.CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
        }

        static void OwnerInput(string kind)
        {
            if (ownerControl) return;
            Interlocked.Increment(ref ownerSeq);
            ownerKind = kind;
            ownerControl = true;
            wake.Set();
        }

        /** The idle clock (only without hooks): any input newer than the hands' own last send is his. */
        static void ClockCheck()
        {
            var info = new LASTINPUTINFO();
            info.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
            if (!Native.GetLastInputInfo(ref info)) return;
            if (unchecked((int)info.dwTime - lastOwnTick) > 150) OwnerInput("input");
        }

        static bool WatchAlive()
        {
            if (watchMode == "hooks") return unchecked(Environment.TickCount - loopTick) < 2000;
            return watchMode == "clock";
        }

        /** Proves the hooks are still there before acting: Windows removes a slow hook without saying so. */
        static bool Probe()
        {
            int before = Thread.VolatileRead(ref probeSeen);
            var probe = new INPUT[] { Mouse(MOUSEEVENTF_MOVE, 0, PROBE) };
            if (!Send(probe)) return false;
            int until = unchecked(Environment.TickCount + 300);
            while (unchecked(Environment.TickCount - until) < 0)
            {
                if (Thread.VolatileRead(ref probeSeen) != before) return true;
                Thread.Sleep(5);
            }
            return false;
        }

        static void Reporter()
        {
            UseMonitorDpi();
            // If this thread fails, the heartbeat stops, and with it the hands: Tavi refuses input without it.
            try { Report(); } catch (Exception) { }
        }

        static void Report()
        {
            int lastBeat = 0;
            bool first = true;
            while (true)
            {
                wake.WaitOne(100);
                if (watchMode == "clock") ClockCheck();
                int seq = ownerSeq;
                if (ownerControl && seq != reportedSeq)
                {
                    reportedSeq = seq;
                    Event("owner", "seq", seq, "what", ownerKind);
                }
                int now = Environment.TickCount;
                if (first || unchecked(now - lastBeat) >= 1000)
                {
                    first = false;
                    lastBeat = now;
                    Event("beat", "watch", watchMode, "alive", WatchAlive(), "locked", Locked(), "seq", ownerSeq);
                }
            }
        }

        /**
         * Forgets his takeover. The anchor and the count are taken first and his takeover cleared last: while it is still
         * his, a move changes nothing; once cleared, a move is a new takeover with a new count, which Tavi hears and offers
         * Hand back for. (Cleared first, a move in the gap was taken again under the count Tavi was told was handed back,
         * and Tavi ignored it: the hands stayed paused with no Hand back.) Returns the count forgotten.
         */
        static int ForgetOwner()
        {
            POINT p;
            if (Native.GetCursorPos(out p)) { anchorX = p.X; anchorY = p.Y; }
            lastOwnTick = Environment.TickCount;
            int seq = ownerSeq;
            reportedSeq = seq;
            ownerControl = false;
            return seq;
        }

        static Dictionary<string, object> HandBack()
        {
            var r = Ok(); r["seq"] = ForgetOwner();
            return r;
        }

        /** The input desktop is "Default" only while he is signed in and no lock screen or security prompt is up. */
        static bool Locked()
        {
            IntPtr desktop = Native.OpenInputDesktop(0, false, 0x0001);
            if (desktop == IntPtr.Zero) return true;
            try
            {
                var name = new StringBuilder(256);
                int needed;
                if (!Native.GetUserObjectInformationW(desktop, 2, name, name.Capacity * 2, out needed)) return true;
                return !string.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
            }
            finally { Native.CloseDesktop(desktop); }
        }

        /** Before any input: he has not taken over, the PC is not locked, and his own use can be checked. */
        static Dictionary<string, object> InputCheck()
        {
            if (ownerControl) return Owner();
            if (Locked()) return Fail("locked");
            if (watchMode == "hooks") { if (!WatchAlive() || !Probe()) return ownerControl ? Owner() : Fail("watch"); }
            else if (watchMode == "clock") ClockCheck();
            else return Fail("watch");
            return ownerControl ? Owner() : null;
        }

        // ---------------- sending input: the only two places that call SendInput ----------------

        /** Sends input, never while he has the mouse and keyboard. */
        static bool Send(INPUT[] inputs)
        {
            if (ownerControl || inputs.Length == 0) return false;
            uint sent = Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
            lastOwnTick = Environment.TickCount;
            return sent == inputs.Length;
        }

        /** Lets go of keys and buttons the hands pressed, even after he took over: nothing is ever left held down. */
        static void Release(INPUT[] ups)
        {
            foreach (INPUT i in ups)
                if (i.type == 1 ? (i.u.ki.dwFlags & KEYEVENTF_KEYUP) == 0 : (i.u.mi.dwFlags & (LEFTUP | RIGHTUP | MIDDLEUP)) == 0) return;
            Native.SendInput((uint)ups.Length, ups, Marshal.SizeOf(typeof(INPUT)));
            lastOwnTick = Environment.TickCount;
        }

        /** Notes what will need letting go of (key-ups and button-ups) before it is pressed. */
        static void Hold(params INPUT[] ups) { lock (holding) holding.AddRange(ups); }
        /** Let go of: nothing is held any more. */
        static void Held() { lock (holding) holding.Clear(); }
        /** On the way out: lets go of anything still held, so no button or key is ever left down. */
        static void LetGo()
        {
            INPUT[] ups;
            lock (holding) { ups = holding.ToArray(); holding.Clear(); }
            if (ups.Length > 0) Release(ups);
        }

        /** Puts the mouse at a real point (never while he has it), and checks it got there. */
        static bool MoveTo(int x, int y)
        {
            if (ownerControl) return false;
            anchorX = x; anchorY = y;
            if (!Native.SetCursorPos(x, y)) return false;
            POINT p;
            return Native.GetCursorPos(out p) && p.X == x && p.Y == y;
        }

        static INPUT Mouse(uint flags, uint data, IntPtr mark)
        {
            var i = new INPUT();
            i.type = 0;
            i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; i.u.mi.dwExtraInfo = mark;
            return i;
        }

        static INPUT Key(int vk, bool up)
        {
            var i = new INPUT();
            i.type = 1;
            i.u.ki.wVk = (ushort)vk;
            i.u.ki.wScan = (ushort)Native.MapVirtualKeyW((uint)vk, 0);
            i.u.ki.dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (Extended(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
            i.u.ki.dwExtraInfo = OURS;
            return i;
        }

        static INPUT Unicode(char c, bool up)
        {
            var i = new INPUT();
            i.type = 1;
            i.u.ki.wScan = c;
            i.u.ki.dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0);
            i.u.ki.dwExtraInfo = OURS;
            return i;
        }

        // ---------------- windows ----------------

        static IntPtr Root(IntPtr h) { return h == IntPtr.Zero ? IntPtr.Zero : Native.GetAncestor(h, 2); }

        static string Title(IntPtr h)
        {
            int n = Native.GetWindowTextLengthW(h);
            if (n <= 0) return "";
            var sb = new StringBuilder(Math.Min(n, 1000) + 1);
            Native.GetWindowTextW(h, sb, sb.Capacity);
            return sb.ToString();
        }

        /** A window without a title (a browser's drop-down list) is judged by the window that owns it. */
        static string TitleForTavi(IntPtr h, string title)
        {
            if (!string.IsNullOrEmpty(title)) return title;
            IntPtr owner = Native.GetWindow(h, 4);
            return owner == IntPtr.Zero ? "" : Title(owner);
        }

        static string Program(IntPtr h, Dictionary<uint, string> names)
        {
            uint pid;
            Native.GetWindowThreadProcessId(h, out pid);
            string name;
            if (names != null && names.TryGetValue(pid, out name)) return name;
            try { using (Process p = Process.GetProcessById((int)pid)) name = p.ProcessName; } catch (Exception) { name = ""; }
            if (names != null) names[pid] = name;
            return name;
        }

        static bool Cloaked(IntPtr h)
        {
            int cloaked;
            try { return Native.DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0; } catch (Exception) { return false; }
        }

        static bool Listable(IntPtr h, bool listing)
        {
            if (!Native.IsWindowVisible(h)) return false;
            int ex = Native.GetWindowLongW(h, GWL_EXSTYLE);
            if ((ex & WS_EX_TRANSPARENT) != 0 && (ex & WS_EX_LAYERED) != 0) return false;
            if (listing && (ex & WS_EX_TOOLWINDOW) != 0) return false;
            if (Cloaked(h)) return false;
            if (listing && Native.GetWindowTextLengthW(h) == 0) return false;
            uint pid;
            Native.GetWindowThreadProcessId(h, out pid);
            return pid != (uint)ownPid;
        }

        static Dictionary<string, object> WindowInfo(IntPtr h, IntPtr front, Dictionary<uint, string> names)
        {
            var d = new Dictionary<string, object>();
            if (h == IntPtr.Zero) { d["title"] = ""; d["program"] = ""; d["tavi"] = false; return d; }
            RECT r;
            Native.GetWindowRect(h, out r);
            string title = Title(h), program = Program(h, names);
            d["id"] = h.ToInt64(); d["title"] = title; d["program"] = program;
            d["left"] = r.Left; d["top"] = r.Top; d["width"] = r.Right - r.Left; d["height"] = r.Bottom - r.Top;
            d["minimized"] = Native.IsIconic(h); d["front"] = h == front; d["tavi"] = IsTavi(program, TitleForTavi(h, title));
            return d;
        }

        static Dictionary<string, object> WindowInfo(IntPtr h) { return WindowInfo(h, Root(Native.GetForegroundWindow()), null); }

        static bool TaviAt(IntPtr h) { return h != IntPtr.Zero && IsTavi(Program(h, null), TitleForTavi(h, Title(h))); }

        static List<object> ListWindows(int max)
        {
            var list = new List<object>();
            IntPtr front = Root(Native.GetForegroundWindow());
            var names = new Dictionary<uint, string>();
            Native.EnumWindows(delegate(IntPtr h, IntPtr data)
            {
                if (!Listable(h, true)) return true;
                list.Add(WindowInfo(h, front, names));
                return list.Count < max;
            }, IntPtr.Zero);
            return list;
        }

        /**
         * The window a click at a real point lands on: Windows' own hit test (which, as a click does, goes through
         * click-through and see-through windows and follows a window's real shape), then its top-level window. Only if
         * that is one of the helper's own (never: its sign lets clicks through) the top window whose rectangle holds it.
         */
        static IntPtr WindowAt(int x, int y)
        {
            POINT p; p.X = x; p.Y = y;
            IntPtr hit = Root(Native.WindowFromPoint(p));
            if (hit != IntPtr.Zero)
            {
                uint pid;
                Native.GetWindowThreadProcessId(hit, out pid);
                if (pid != (uint)ownPid) return hit;
            }
            return TopAt(x, y);
        }

        /** Tavi's own window under the point by the other look too: the top window whose rectangle holds it. A click is
         *  refused when either look finds Tavi's window there. */
        static bool TaviNear(int x, int y) { return TaviAt(TopAt(x, y)); }

        /** The first window in front whose rectangle holds a real point, from the top of the pile. */
        static IntPtr TopAt(int x, int y)
        {
            IntPtr found = IntPtr.Zero;
            Native.EnumWindows(delegate(IntPtr h, IntPtr data)
            {
                if (!Listable(h, false) || Native.IsIconic(h)) return true;
                RECT r;
                if (!Native.GetWindowRect(h, out r)) return true;
                if (x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom) { found = h; return false; }
                return true;
            }, IntPtr.Zero);
            return found;
        }

        static Dictionary<string, object> Front()
        {
            var r = Ok(); r["window"] = WindowInfo(Root(Native.GetForegroundWindow()));
            return r;
        }

        // ---------------- looking ----------------

        static Dictionary<string, object> Look(Dictionary<string, object> req)
        {
            int left = Num(req, "left"), top = Num(req, "top"), width = Num(req, "width"), height = Num(req, "height"), pw = Num(req, "pw"), ph = Num(req, "ph");
            if (!SizeOk(width, height, pw, ph)) return Fail("size");
            if (Locked()) return Fail("locked");
            string jpeg;
            // Where Tavi's own windows are, just before and just after the capture (one that moved is covered at both).
            List<Rectangle> taviBefore = TaviRects();
            bool hidden = sign != null && !sign.Excluded && sign.HideForCapture();
            try
            {
                using (var shot = new Bitmap(width, height, PixelFormat.Format24bppRgb))
                {
                    using (Graphics g = Graphics.FromImage(shot))
                    {
                        g.CopyFromScreen(left, top, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
                        CoverTavi(g, left, top, width, height, taviBefore);
                        DrawCursor(g, left, top);
                    }
                    if (hidden) { sign.ShowAfterCapture(); hidden = false; }
                    jpeg = Jpeg(shot, pw, ph);
                }
            }
            finally { if (hidden) sign.ShowAfterCapture(); }
            var r = Ok();
            r["jpeg"] = jpeg;
            POINT c;
            if (Native.GetCursorPos(out c)) { var p = new Dictionary<string, object>(); p["x"] = c.X; p["y"] = c.Y; r["cursor"] = p; }
            r["windows"] = ListWindows(40);
            return r;
        }

        /** The parts of windows inside a picture of the area at (left, top), in the picture's own pixels. Pure: the
         *  self-test runs it on made-up rectangles. */
        public static List<Rectangle> CoverRects(List<Rectangle> windows, int left, int top, int width, int height)
        {
            var area = new Rectangle(left, top, width, height);
            var parts = new List<Rectangle>();
            foreach (Rectangle w in windows)
            {
                Rectangle part = Rectangle.Intersect(area, w);
                if (part.Width <= 0 || part.Height <= 0) continue;
                part.Offset(-left, -top);
                parts.Add(part);
            }
            return parts;
        }

        /** Tavi's own windows on his screens now, in real pixels: its program, a browser showing Tavi, and anything they
         *  own (a drop-down is judged by its owner). Minimized and hidden ones are not on screen. */
        static List<Rectangle> TaviRects()
        {
            var found = new List<Rectangle>();
            var names = new Dictionary<uint, string>();
            Native.EnumWindows(delegate(IntPtr h, IntPtr data)
            {
                if (!Listable(h, false) || Native.IsIconic(h)) return true;
                if (!IsTavi(Program(h, names), TitleForTavi(h, Title(h)))) return true;
                RECT r;
                if (Native.GetWindowRect(h, out r) && r.Right > r.Left && r.Bottom > r.Top) found.Add(Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom));
                return true;
            }, IntPtr.Zero);
            return found;
        }

        /**
         * Covers Tavi's own windows in a picture with a flat colour and the words "Tavi (hidden)", before it is made into
         * the JPEG: other bots' conversations and his own photos there never reach the model. A window over part of
         * Tavi's is covered there too (more hidden, never less). If they cannot be found, no picture is given.
         */
        static void CoverTavi(Graphics g, int left, int top, int width, int height, List<Rectangle> before)
        {
            var windows = new List<Rectangle>(before);
            windows.AddRange(TaviRects());
            List<Rectangle> parts = CoverRects(windows, left, top, width, height);
            if (parts.Count == 0) return;
            using (var fill = new SolidBrush(Color.FromArgb(46, 47, 54)))
            using (var words = new StringFormat())
            {
                words.Alignment = StringAlignment.Center; words.LineAlignment = StringAlignment.Center;
                foreach (Rectangle part in parts)
                {
                    g.FillRectangle(fill, part);
                    float size = Math.Max(10f, Math.Min(48f, Math.Min(part.Width / 8f, part.Height / 3f)));
                    using (var font = new Font("Segoe UI", size, GraphicsUnit.Pixel))
                        g.DrawString("Tavi (hidden)", font, Brushes.White, part, words);
                }
            }
        }

        static void DrawCursor(Graphics g, int left, int top)
        {
            var info = new CURSORINFO();
            info.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
            if (!Native.GetCursorInfo(ref info) || (info.flags & 1) == 0 || info.hCursor == IntPtr.Zero) return;
            int hx = 0, hy = 0;
            ICONINFO icon;
            if (Native.GetIconInfo(info.hCursor, out icon))
            {
                hx = icon.xHotspot; hy = icon.yHotspot;
                if (icon.hbmMask != IntPtr.Zero) Native.DeleteObject(icon.hbmMask);
                if (icon.hbmColor != IntPtr.Zero) Native.DeleteObject(icon.hbmColor);
            }
            IntPtr dc = g.GetHdc();
            try { Native.DrawIconEx(dc, info.ptScreenPos.X - left - hx, info.ptScreenPos.Y - top - hy, info.hCursor, 0, 0, 0, IntPtr.Zero, 3); }
            finally { g.ReleaseHdc(dc); }
        }

        static string Jpeg(Bitmap shot, int pw, int ph)
        {
            using (var small = new Bitmap(pw, ph, PixelFormat.Format24bppRgb))
            {
                using (Graphics g = Graphics.FromImage(small))
                using (var edges = new ImageAttributes())
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.CompositingQuality = CompositingQuality.HighQuality;
                    edges.SetWrapMode(WrapMode.TileFlipXY);
                    g.DrawImage(shot, new Rectangle(0, 0, pw, ph), 0, 0, shot.Width, shot.Height, GraphicsUnit.Pixel, edges);
                }
                ImageCodecInfo codec = null;
                foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) codec = c;
                var quality = new EncoderParameters(1);
                quality.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 85L);
                using (var bytes = new MemoryStream())
                {
                    small.Save(bytes, codec, quality);
                    return Convert.ToBase64String(bytes.ToArray());
                }
            }
        }

        // ---------------- the mouse ----------------

        /** The layout Tavi worked from is still the layout, and the point is on a monitor. */
        static Dictionary<string, object> PointCheck(Dictionary<string, object> req, int x, int y)
        {
            var monitors = Monitors();
            if (Str(req, "layout") != Mark(monitors)) { var f = Fail("layout"); var s = Screens(); f["monitors"] = s["monitors"]; f["mark"] = s["mark"]; return f; }
            if (!InsideAny(monitors, x, y)) return Fail("outside");
            return null;
        }

        static Dictionary<string, object> Click(Dictionary<string, object> req)
        {
            int x = Num(req, "x"), y = Num(req, "y"), count = Math.Max(1, Math.Min(2, Num(req, "count")));
            uint down, up;
            switch (Str(req, "button") ?? "left")
            {
                case "left": down = LEFTDOWN; up = LEFTUP; break;
                case "right": down = RIGHTDOWN; up = RIGHTUP; break;
                case "middle": down = MIDDLEDOWN; up = MIDDLEUP; break;
                default: return Fail("bad");
            }
            var bad = PointCheck(req, x, y); if (bad != null) return bad;
            var check = InputCheck(); if (check != null) return check;
            IntPtr target = WindowAt(x, y);
            var info = WindowInfo(target);
            if (TaviAt(target) || TaviNear(x, y)) return Fail("tavi", info);
            if (!MoveTo(x, y)) return ownerControl ? Owner() : Fail("move", info);
            var inputs = new List<INPUT>();
            for (int i = 0; i < count; i++) { inputs.Add(Mouse(down, 0, OURS)); inputs.Add(Mouse(up, 0, OURS)); }
            if (!Send(inputs.ToArray())) { Release(new INPUT[] { Mouse(up, 0, OURS) }); return ownerControl ? Owner() : Fail("blocked", info); }
            var r = Ok(); r["window"] = info;
            return r;
        }

        static Dictionary<string, object> Hover(Dictionary<string, object> req)
        {
            int x = Num(req, "x"), y = Num(req, "y");
            var bad = PointCheck(req, x, y); if (bad != null) return bad;
            var check = InputCheck(); if (check != null) return check;
            IntPtr target = WindowAt(x, y);
            var info = WindowInfo(target);
            if (TaviAt(target) || TaviNear(x, y)) return Fail("tavi", info);
            if (!MoveTo(x, y)) return ownerControl ? Owner() : Fail("move", info);
            Send(new INPUT[] { Mouse(MOUSEEVENTF_MOVE, 0, OURS) });
            var r = Ok(); r["window"] = info;
            return r;
        }

        static Dictionary<string, object> Drag(Dictionary<string, object> req)
        {
            int x = Num(req, "x"), y = Num(req, "y"), x2 = Num(req, "to_x"), y2 = Num(req, "to_y");
            var bad = PointCheck(req, x, y) ?? PointCheck(req, x2, y2); if (bad != null) return bad;
            var check = InputCheck(); if (check != null) return check;
            IntPtr from = WindowAt(x, y), to = WindowAt(x2, y2);
            var info = WindowInfo(from);
            if (TaviAt(from) || TaviNear(x, y)) return Fail("tavi", info);
            if (TaviAt(to) || TaviNear(x2, y2)) return Fail("tavi", WindowInfo(to));
            if (!MoveTo(x, y)) return ownerControl ? Owner() : Fail("move", info);
            // Held from here until the finally below lets go; if the helper is told to go meanwhile, it lets go first.
            Hold(Mouse(LEFTUP, 0, OURS));
            if (!Send(new INPUT[] { Mouse(LEFTDOWN, 0, OURS) })) { Held(); return ownerControl ? Owner() : Fail("blocked", info); }
            bool stopped = false;
            try
            {
                const int steps = 12;
                for (int i = 1; i <= steps; i++)
                {
                    Thread.Sleep(15);
                    if (ownerControl || !MoveTo(x + (x2 - x) * i / steps, y + (y2 - y) * i / steps)) { stopped = true; break; }
                    Send(new INPUT[] { Mouse(MOUSEEVENTF_MOVE, 0, OURS) });
                }
                Thread.Sleep(30);
            }
            finally { Release(new INPUT[] { Mouse(LEFTUP, 0, OURS) }); Held(); }
            if (stopped) return ownerControl ? Owner() : Fail("move", info);
            var r = Ok(); r["window"] = info;
            return r;
        }

        static Dictionary<string, object> Scroll(Dictionary<string, object> req)
        {
            int x = Num(req, "x"), y = Num(req, "y");
            int dx = Math.Max(-30, Math.Min(30, Num(req, "dx"))), dy = Math.Max(-30, Math.Min(30, Num(req, "dy")));
            var bad = PointCheck(req, x, y); if (bad != null) return bad;
            var check = InputCheck(); if (check != null) return check;
            IntPtr target = WindowAt(x, y);
            var info = WindowInfo(target);
            if (TaviAt(target) || TaviNear(x, y)) return Fail("tavi", info);
            if (!MoveTo(x, y)) return ownerControl ? Owner() : Fail("move", info);
            var inputs = new List<INPUT>();
            if (dy != 0) inputs.Add(Mouse(WHEEL, unchecked((uint)(dy * 120)), OURS));
            if (dx != 0) inputs.Add(Mouse(HWHEEL, unchecked((uint)(dx * 120)), OURS));
            if (!Send(inputs.ToArray())) return ownerControl ? Owner() : Fail("blocked", info);
            var r = Ok(); r["window"] = info;
            return r;
        }

        // ---------------- the keyboard ----------------

        /** Whether the place to type is a password box: 1 yes, 0 no, -1 could not tell (in time). */
        static int PasswordFocus()
        {
            int result = -1;
            Thread reader = new Thread(delegate()
            {
                UseMonitorDpi();
                try { AutomationElement e = AutomationElement.FocusedElement; result = e != null && e.Current.IsPassword ? 1 : 0; }
                catch (Exception) { result = -1; }
            });
            reader.IsBackground = true;
            reader.SetApartmentState(ApartmentState.MTA);
            reader.Start();
            if (!reader.Join(1500)) return -1;
            return result;
        }

        /** Before typing or keys: not into Tavi's own window, and not into a password box. front: the window checked. */
        static Dictionary<string, object> KeyboardCheck(out Dictionary<string, object> info, out IntPtr front)
        {
            front = Root(Native.GetForegroundWindow());
            info = WindowInfo(front);
            if (TaviAt(front)) return Fail("tavi", info);
            int password = PasswordFocus();
            if (password == 1) return Fail("password", info);
            if (password < 0) return Fail("unsure", info);
            return null;
        }

        /** Right before the keys go: the window in front is still the one checked (the password-box check can take a
         *  moment and another window can come forward meanwhile), and so still not Tavi's. */
        static Dictionary<string, object> StillInFront(IntPtr front, Dictionary<string, object> info)
        {
            IntPtr now = Root(Native.GetForegroundWindow());
            if (now == front) return null;
            return TaviAt(now) ? Fail("tavi", WindowInfo(now)) : Fail("unsure", info);
        }

        /** Up to 20 characters, as typed keys. Tavi sends text in pieces this size so his own key press stops it part-way. */
        static Dictionary<string, object> TypeText(Dictionary<string, object> req)
        {
            string text = Str(req, "text");
            if (string.IsNullOrEmpty(text) || CodePoints(text) > 20) return Fail("bad");
            var check = InputCheck(); if (check != null) return check;
            Dictionary<string, object> info;
            IntPtr front;
            var refused = KeyboardCheck(out info, out front); if (refused != null) return refused;
            var inputs = new List<INPUT>();
            foreach (char c in text)
            {
                if (c == '\r') continue;
                if (c == '\n') { inputs.Add(Key(0x0D, false)); inputs.Add(Key(0x0D, true)); }
                else if (c == '\t') { inputs.Add(Key(0x09, false)); inputs.Add(Key(0x09, true)); }
                else { inputs.Add(Unicode(c, false)); inputs.Add(Unicode(c, true)); }
            }
            var moved = StillInFront(front, info); if (moved != null) return moved;
            if (!Send(inputs.ToArray())) return ownerControl ? Owner() : Fail("blocked", info);
            var r = Ok(); r["window"] = info;
            return r;
        }

        /** One shortcut: its keys go down in order and come up in reverse, all in one go. */
        static Dictionary<string, object> Keys(Dictionary<string, object> req)
        {
            object raw;
            object[] names = req.TryGetValue("combo", out raw) ? raw as object[] : null;
            if (names == null || names.Length == 0 || names.Length > 5) return Fail("key");
            var codes = new List<int>();
            foreach (object n in names) { int vk = KeyCode(n as string); if (vk < 0) return Fail("key"); codes.Add(vk); }
            var check = InputCheck(); if (check != null) return check;
            Dictionary<string, object> info;
            IntPtr front;
            var refused = KeyboardCheck(out info, out front); if (refused != null) return refused;
            var inputs = new List<INPUT>();
            var ups = new List<INPUT>();
            foreach (int vk in codes) inputs.Add(Key(vk, false));
            for (int i = codes.Count - 1; i >= 0; i--) { inputs.Add(Key(codes[i], true)); ups.Add(Key(codes[i], true)); }
            var moved = StillInFront(front, info); if (moved != null) return moved;
            Hold(ups.ToArray());
            bool sent = Send(inputs.ToArray());
            if (!sent) Release(ups.ToArray());
            Held();
            if (!sent) return ownerControl ? Owner() : Fail("blocked", info);
            var r = Ok(); r["window"] = info;
            return r;
        }

        static Dictionary<string, object> Focus(Dictionary<string, object> req)
        {
            IntPtr h = new IntPtr(Long(req, "window"));
            if (!Native.IsWindow(h) || !Native.IsWindowVisible(h) || Root(h) != h) return Fail("gone");
            var info = WindowInfo(h);
            if (TaviAt(h)) return Fail("tavi", info);
            var check = InputCheck(); if (check != null) return check;
            if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
            // A tap of Alt lets a program in the background bring another window to the front.
            Send(new INPUT[] { Key(0x12, false), Key(0x12, true) });
            Native.SetForegroundWindow(h);
            Thread.Sleep(150);
            if (Root(Native.GetForegroundWindow()) != h) return Fail("focus", info);
            var r = Ok(); r["window"] = WindowInfo(h);
            return r;
        }

        static Dictionary<string, object> Open(Dictionary<string, object> req)
        {
            string target = Str(req, "target");
            if (string.IsNullOrEmpty(target)) return Fail("bad");
            if (ownerControl) return Owner();
            if (Locked()) return Fail("locked");
            try
            {
                var start = new ProcessStartInfo(target);
                start.UseShellExecute = true;
                Process p = Process.Start(start);
                if (p != null) p.Dispose();
            }
            catch (Exception) { return Fail("open"); }
            return Ok();
        }

        // ---------------- the sign ----------------

        static Dictionary<string, object> SignOp(Dictionary<string, object> req)
        {
            if (sign == null) { sign = new Sign(); sign.Start(); }
            object at, frame;
            req.TryGetValue("at", out at);
            req.TryGetValue("frame", out frame);
            var a = at as Dictionary<string, object>;
            sign.Show(Str(req, "text"), RectOf(a), a == null ? 96 : Num(a, "dpi"), RectOf(frame as Dictionary<string, object>));
            var r = Ok(); r["excluded"] = sign.Excluded;
            return r;
        }

        static Rectangle RectOf(Dictionary<string, object> d)
        {
            if (d == null) return Rectangle.Empty;
            return new Rectangle(Num(d, "left"), Num(d, "top"), Num(d, "width"), Num(d, "height"));
        }

        // ---------------- JSON lines ----------------

        static void Write(Dictionary<string, object> message)
        {
            lock (writeLock)
            {
                try { output.Write(json.Serialize(message)); output.Write("\n"); output.Flush(); } catch (Exception) { }
            }
        }

        static void Event(string name, params object[] pairs)
        {
            var d = new Dictionary<string, object>();
            d["event"] = name;
            for (int i = 0; i + 1 < pairs.Length; i += 2) d[(string)pairs[i]] = pairs[i + 1];
            Write(d);
        }

        static Dictionary<string, object> Ok() { var d = new Dictionary<string, object>(); d["ok"] = true; return d; }
        static Dictionary<string, object> Fail(string why) { var d = new Dictionary<string, object>(); d["ok"] = false; d["why"] = why; return d; }
        static Dictionary<string, object> Fail(string why, Dictionary<string, object> window) { var d = Fail(why); d["window"] = window; return d; }
        static Dictionary<string, object> Owner() { var d = Fail("owner"); d["seq"] = ownerSeq; return d; }

        static string Str(Dictionary<string, object> d, string key)
        {
            object v;
            return d != null && d.TryGetValue(key, out v) ? v as string : null;
        }

        /** A whole number that must be there: a missing one is refused, never taken as 0. */
        static int Num(Dictionary<string, object> d, string key)
        {
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null || v is string || v is bool) throw new ArgumentException(key);
            return Convert.ToInt32(v, CultureInfo.InvariantCulture);
        }

        static long Long(Dictionary<string, object> d, string key)
        {
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null || v is string || v is bool) throw new ArgumentException(key);
            return Convert.ToInt64(v, CultureInfo.InvariantCulture);
        }

        static string[] Strings(Dictionary<string, object> d, string key)
        {
            object v;
            var list = new List<string>();
            if (d != null && d.TryGetValue(key, out v) && v is object[])
                foreach (object o in (object[])v) if (o is string) list.Add(((string)o).ToLowerInvariant());
            return list.ToArray();
        }

        // ---------------- the self-test: loads everything, runs the pure parts, never touches his desktop ----------------

        public static int SelfTest()
        {
            json = new JavaScriptSerializer();
            var checks = new List<object>();
            bool all = true;
            Action<string, bool> check = delegate(string name, bool ok)
            {
                var d = new Dictionary<string, object>(); d["check"] = name; d["ok"] = ok; checks.Add(d);
                if (!ok) all = false;
            };

            // This thread's own DPI setting: it changes nothing outside this process.
            check("thread uses real pixels on every monitor", UseMonitorDpi());

            // Every Windows function the helper uses is there (found, never called).
            int imports = 0, functions = 0;
            foreach (MethodInfo m in typeof(Native).GetMethods(BindingFlags.Static | BindingFlags.Public | BindingFlags.DeclaredOnly))
            {
                functions++;
                object[] found = m.GetCustomAttributes(typeof(DllImportAttribute), false);
                if (found.Length == 0) continue;
                imports++;
                var import = (DllImportAttribute)found[0];
                string entry = string.IsNullOrEmpty(import.EntryPoint) ? m.Name : import.EntryPoint;
                IntPtr module = Native.GetModuleHandleW(import.Value);
                if (module == IntPtr.Zero) module = Native.LoadLibraryW(import.Value);
                bool there = module != IntPtr.Zero && (Native.GetProcAddress(module, entry) != IntPtr.Zero || Native.GetProcAddress(module, entry + "W") != IntPtr.Zero);
                check("function " + import.Value + " " + entry, there);
            }
            check("every function was checked (" + imports + " of " + functions + ")", imports == functions && imports >= 40);

            // The parts it needs load (looked up, not started).
            check("forms load", typeof(Form).Assembly != null && typeof(SignForm).BaseType == typeof(Form));
            check("pictures load", typeof(Bitmap).Assembly != null && typeof(ImageCodecInfo).GetMethod("GetImageEncoders") != null);
            check("password box reading loads", typeof(AutomationElement).GetProperty("FocusedElement") != null);
            check("JSON loads", json.Serialize(new Dictionary<string, object>()) == "{}");
            check("input record size", Marshal.SizeOf(typeof(INPUT)) == (IntPtr.Size == 8 ? 40 : 28));

            // Picture sizes.
            check("a 4K screen shown 1456x819", SizeOk(3840, 2160, 1456, 819));
            check("wider than 1456 refused", !SizeOk(3840, 2160, 1457, 819));
            check("more than 1092x1092 pixels refused", !SizeOk(2000, 2000, 1093, 1093) && SizeOk(2000, 2000, 1092, 1092));
            check("never enlarged", !SizeOk(800, 600, 1000, 750) && SizeOk(800, 600, 800, 600));
            check("empty refused", !SizeOk(0, 600, 1, 1) && !SizeOk(800, 600, 0, 600));

            // Made-up monitors: mixed scaling, and screens left of and above the main one (negative numbers).
            var monitors = new List<Monitor>
            {
                new Monitor("\\\\.\\DISPLAY1", 0, 0, 3840, 2160, 144, true),
                new Monitor("\\\\.\\DISPLAY2", -1920, -300, 1920, 1080, 96, false),
                new Monitor("\\\\.\\DISPLAY3", 3840, 0, 1440, 2560, 120, false),
            };
            check("a point on the left screen", InsideAny(monitors, -1920, -300) && InsideAny(monitors, -1, 779));
            check("below the left screen is nowhere", !InsideAny(monitors, -1, 780) && !InsideAny(monitors, -1921, 0));
            check("right edges belong to the next screen", InsideAny(monitors, 3839, 2159) && InsideAny(monitors, 3840, 0) && !InsideAny(monitors, 3840, 2560) && !InsideAny(monitors, 5280, 0));
            check("layout mark", Mark(monitors) == "\\\\.\\DISPLAY1:0,0,3840,2160,144*;\\\\.\\DISPLAY2:-1920,-300,1920,1080,96;\\\\.\\DISPLAY3:3840,0,1440,2560,120");
            var moved = new List<Monitor>(monitors);
            moved[1] = new Monitor("\\\\.\\DISPLAY2", -1920, 0, 1920, 1080, 96, false);
            check("a moved screen changes the mark", Mark(moved) != Mark(monitors));

            // His mouse: more than 8 pixels is him.
            check("8 pixels is not a move", !Moved(100, 100, 108, 92) && !Moved(-5, -5, 3, -13));
            check("9 pixels is a move", Moved(100, 100, 109, 100) && Moved(100, 100, 100, 91) && Moved(-5, -5, -14, -5));

            // Key names.
            check("key codes", KeyCode("ctrl") == 0x11 && KeyCode("alt") == 0x12 && KeyCode("shift") == 0x10 && KeyCode("win") == 0x5B
                && KeyCode("a") == 0x41 && KeyCode("z") == 0x5A && KeyCode("0") == 0x30 && KeyCode("9") == 0x39
                && KeyCode("f1") == 0x70 && KeyCode("f12") == 0x7B && KeyCode("f24") == 0x87 && KeyCode("enter") == 0x0D && KeyCode("delete") == 0x2E);
            check("unknown keys refused", KeyCode("f25") < 0 && KeyCode("f0") < 0 && KeyCode("f01") < 0 && KeyCode("ctrl+s") < 0 && KeyCode("A") < 0
                && KeyCode("") < 0 && KeyCode(null) < 0 && KeyCode("numlock") < 0 && KeyCode("control") < 0 && KeyCode("ff") < 0);
            check("arrows and win are extended keys", Extended(0x26) && Extended(0x5B) && !Extended(0x41));

            // Tavi's own windows.
            SetTaviRule(new string[] { "tavi" }, new string[] { "chrome", "msedge", "firefox" }, "\\bTavi\\b");
            check("Tavi's desktop program", IsTavi("Tavi", "") && IsTavi("tavi", "anything"));
            check("a browser showing Tavi", IsTavi("chrome", "Files · Tavi - Google Chrome") && IsTavi("msedge", "Tavi"));
            check("not Tavi", !IsTavi("chrome", "Octavian's notes - Google Chrome") && !IsTavi("notepad", "Tavi.txt - Notepad") && !IsTavi("", ""));

            check("characters counted, not halves", CodePoints("ab😀") == 3 && CodePoints("") == 0);

            // Tavi's own windows covered in pictures: made-up windows against a made-up picture area.
            List<Rectangle> parts = CoverRects(new List<Rectangle> { new Rectangle(100, 100, 300, 200), new Rectangle(5000, 0, 100, 100), new Rectangle(-50, 700, 200, 200) }, 0, 0, 1920, 800);
            check("Tavi's window covered where it is in the picture", parts.Count == 2 && parts[0] == new Rectangle(100, 100, 300, 200));
            check("Tavi's window off the picture is not covered", CoverRects(new List<Rectangle> { new Rectangle(5000, 0, 100, 100) }, 0, 0, 1920, 800).Count == 0);
            check("Tavi's window across the picture's edge is cut to it", parts.Count == 2 && parts[1] == new Rectangle(0, 700, 150, 100));
            List<Rectangle> left = CoverRects(new List<Rectangle> { new Rectangle(-1800, -200, 400, 300) }, -1920, -300, 1920, 1080);
            check("Tavi's window on a screen left of and above the main one", left.Count == 1 && left[0] == new Rectangle(120, 100, 400, 300));

            var report = new Dictionary<string, object>();
            report["selftest"] = all ? "ok" : "failed";
            report["checks"] = checks;
            Console.Out.WriteLine(json.Serialize(report));
            return all ? 0 : 1;
        }
    }
}
