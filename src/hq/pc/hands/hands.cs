// The screen helper's Windows side, compiled by helper.ps1 with Add-Type (Windows PowerShell 5.1: C# 5, so no newer syntax).
// It is kept dumb: Tavi works out every position and picture size and sends real pixels; this only does what it is told,
// and refuses by itself, at the last moment, when:
//   - he has taken the mouse and keyboard (his own input, seen by low-level hooks; the code of a key is never read),
//   - his own input cannot be checked (the hooks' heartbeat is missing, or their probe is not seen even after the hooks
//     are put back),
//   - Windows will not take its input (a window running as administrator is in front),
//   - the PC is locked or showing a security prompt (the input desktop is not "Default"),
//   - the target is Tavi's own window, or the place to type is a password box.
// Every thread it starts works in real pixels on every monitor (per-monitor DPI awareness, version 2).
// The sign on his screen is kept out of every screenshot (SetWindowDisplayAffinity), or hidden while one is taken.
// A small log of its own (HandsLog: times, event codes and numbers only) says afterwards why the hands stopped.
using System;
using System.Collections.Concurrent;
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
    [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx; public int cy; }
    [StructLayout(LayoutKind.Sequential)] public struct BLENDFUNCTION { public byte BlendOp; public byte BlendFlags; public byte SourceConstantAlpha; public byte AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFOHEADER { public int biSize; public int biWidth; public int biHeight; public short biPlanes; public short biBitCount; public int biCompression; public int biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter; public int biClrUsed; public int biClrImportant; }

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
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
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
        [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
        // The glow round the screen: each strip's own see-through pixels, its brightness while it pulses, the pill kept in front.
        [DllImport("user32.dll")] public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT dst, ref SIZE size, IntPtr hdcSrc, ref POINT src, uint key, ref BLENDFUNCTION blend, uint flags);
        [DllImport("user32.dll", EntryPoint = "UpdateLayeredWindow")] public static extern bool UpdateLayeredAlpha(IntPtr hwnd, IntPtr hdcDst, IntPtr dst, IntPtr size, IntPtr hdcSrc, IntPtr src, uint key, ref BLENDFUNCTION blend, uint flags);
        [DllImport("user32.dll")] public static extern bool SystemParametersInfoW(uint action, uint param, out bool value, uint ini);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] public static extern int SetWindowLongW(IntPtr hwnd, int index, int value);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFOHEADER info, uint usage, out IntPtr bits, IntPtr section, uint offset);
        // Whether the program in front runs with more rights than the helper (as administrator): read, never changed.
        [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
        [DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr info, int length, out int needed);
        [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
        [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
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

    /** One strip of the glow: where it sits in the frame, and its pixels (premultiplied 32-bit ARGB, top row first). */
    public class GlowStrip
    {
        public int Left; public int Top; public int Width; public int Height; public int[] Pixels;
        public GlowStrip(int left, int top, int width, int height) { Left = left; Top = top; Width = width; Height = height; Pixels = new int[width * height]; }
    }

    /**
     * The glow round the screen being driven, worked out from plain numbers only (the self-test and the preview script
     * run it too; nothing here shows anything): the bot's colour, strongest at the very edge and fading to nothing about
     * 40 px in, more on a screen with higher scaling. Four strips that never overlap: the top and bottom run the full
     * width and the sides fit between them. Every pixel's strength comes from its distance to the nearest edge, so where
     * strips meet there is no seam, no gap and no doubled corner.
     */
    public static class Glow
    {
        /** The colour when none is given, or one that is not exactly "#rrggbb": the frame's old orange. */
        public const int ORANGE = 0xF28C28;
        /** Its strength at the very edge, of 255. */
        public const int PEAK = 210;
        /** How far in it fades to nothing, in pixels at 100% scaling. */
        public const int DEPTH = 40;
        /** The pulse: one slow breath every 2.4 seconds, about 15 steps a second, between 55% and all of it. */
        public const int PERIOD_MS = 2400, TICK_MS = 66;
        public const double LOW = 0.55;

        /** "#rrggbb" exactly (either case), else the old orange. */
        public static int Colour(string text)
        {
            if (text == null || text.Length != 7 || text[0] != '#') return ORANGE;
            int value = 0;
            for (int i = 1; i < 7; i++)
            {
                char c = text[i];
                int digit = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
                if (digit < 0) return ORANGE;
                value = value * 16 + digit;
            }
            return value;
        }

        /** How far in the glow fades to nothing on a frame this size: scaled with the screen, at most a fifth of its shorter side. */
        public static int Reach(int width, int height, int dpi)
        {
            int reach = (int)Math.Round(DEPTH * Math.Max(1.0, dpi / 96.0));
            return Math.Max(1, Math.Min(reach, Math.Min(width, height) / 5));
        }

        /** How deep each strip is: a little more than the reach, so the rounded inner corners fit inside the strips too. */
        public static int Depth(int width, int height, int dpi)
        {
            return (int)Math.Ceiling(Reach(width, height, dpi) * CORNER) + 1;
        }

        /** 2^(1/4): on a corner's diagonal the distance From() gives is the nearer edge's divided by this. */
        public const double CORNER = 1.189207115002721;

        /**
         * A pixel's distance from the edge, from its distances to the nearest side (dx) and to the nearest top or bottom
         * (dy): the nearer of the two along the edges, blended near a corner (1 / (1/dx^4 + 1/dy^4)^(1/4)) so the glow's
         * inner corner is gently rounded. The plain nearer of the two leaves a visible crease along each corner's diagonal.
         * It is never further than the nearer of the two, and never nearer than 84% of it.
         */
        public static double From(int dx, int dy)
        {
            if (dx <= 0 || dy <= 0) return 0;
            double x = dx, y = dy;
            return x * y / Math.Sqrt(Math.Sqrt(x * x * x * x + y * y * y * y));
        }

        /** Its strength at a distance from the edge, of 255: PEAK at the edge, easing out to nothing at the reach. */
        public static int Strength(double from, int reach)
        {
            if (from <= 0) return PEAK;
            if (from >= reach) return 0;
            double left = 1 - from / reach;
            return (int)Math.Round(PEAK * left * left);
        }

        /** The four strips (top, bottom, left, right) for a frame of this size, placed from the frame's top left. */
        public static GlowStrip[] Paint(int colour, int width, int height, int dpi)
        {
            if (width < 8 || height < 8) throw new ArgumentException("frame");
            int reach = Reach(width, height, dpi), d = Depth(width, height, dpi);
            int r = (colour >> 16) & 255, g = (colour >> 8) & 255, b = colour & 255;
            var strips = new GlowStrip[] { new GlowStrip(0, 0, width, d), new GlowStrip(0, height - d, width, d), new GlowStrip(0, d, d, height - 2 * d), new GlowStrip(width - d, d, d, height - 2 * d) };
            foreach (GlowStrip s in strips)
                for (int y = 0; y < s.Height; y++)
                {
                    int fy = s.Top + y, dy = Math.Min(fy, height - 1 - fy);
                    for (int x = 0; x < s.Width; x++)
                    {
                        int fx = s.Left + x, dx = Math.Min(fx, width - 1 - fx);
                        // Far enough from both a side and the top or bottom: nothing (no need to work it out).
                        int a = Math.Min(dx, dy) >= reach * CORNER ? 0 : Strength(From(dx, dy), reach);
                        s.Pixels[y * s.Width + x] = (a << 24) | (((r * a + 127) / 255) << 16) | (((g * a + 127) / 255) << 8) | ((b * a + 127) / 255);
                    }
                }
            return strips;
        }

        /** The pulse's strength at a moment of its breath, of 255: all of it at the start and the end, LOW halfway. */
        public static byte Level(int ms)
        {
            double phase = (double)(((ms % PERIOD_MS) + PERIOD_MS) % PERIOD_MS) / PERIOD_MS;
            return (byte)Math.Round(255 * (LOW + (1 - LOW) * (0.5 + 0.5 * Math.Cos(2 * Math.PI * phase))));
        }

        /** What is wrong with the glow for a frame, in a few words, or "" when nothing is. The self-test and the preview use it. */
        public static string Problem(int colour, int width, int height, int dpi)
        {
            GlowStrip[] s = Paint(colour, width, height, dpi);
            int d = Depth(width, height, dpi);
            if (s.Length != 4) return "not four strips";
            int[][] sizes = { new int[] { 0, 0, width, d }, new int[] { 0, height - d, width, d }, new int[] { 0, d, d, height - 2 * d }, new int[] { width - d, d, d, height - 2 * d } };
            long area = 0;
            for (int i = 0; i < 4; i++)
            {
                if (s[i].Left != sizes[i][0] || s[i].Top != sizes[i][1] || s[i].Width != sizes[i][2] || s[i].Height != sizes[i][3]) return "strip " + i + " in the wrong place";
                if (s[i].Pixels.Length != s[i].Width * s[i].Height) return "strip " + i + " has the wrong number of pixels";
                area += (long)s[i].Width * s[i].Height;
            }
            if (area != (long)width * height - (long)(width - 2 * d) * (height - 2 * d)) return "the strips overlap or leave a gap";
            int r = (colour >> 16) & 255, g = (colour >> 8) & 255, b = colour & 255, top = 0;
            foreach (GlowStrip strip in s)
                foreach (int p in strip.Pixels)
                {
                    int a = (p >> 24) & 255;
                    if (((p >> 16) & 255) != (r * a + 127) / 255 || ((p >> 8) & 255) != (g * a + 127) / 255 || (p & 255) != (b * a + 127) / 255) return "a pixel is not premultiplied";
                    top = Math.Max(top, a);
                }
            Func<int, int, int, int> alpha = delegate(int i, int x, int y) { return (s[i].Pixels[y * s[i].Width + x] >> 24) & 255; };
            int mid = width / 2;
            // Nowhere, corners included, is stronger than the middle of an edge.
            if (alpha(0, mid, 0) != top || top < 200 || top > 220) return "not strongest at the very edge";
            for (int y = 1; y < d; y++) if (alpha(0, mid, y) > alpha(0, mid, y - 1)) return "stronger further in";
            // Nothing at all where the strips meet the middle of the screen (no line where the glow stops).
            for (int x = d - 1; x <= width - d; x++) if (alpha(0, x, d - 1) != 0 || alpha(1, x, 0) != 0) return "not nothing where the glow meets the middle";
            for (int y = 0; y < height - 2 * d; y++) if (alpha(2, d - 1, y) != 0 || alpha(3, 0, y) != 0) return "not nothing where the glow meets the middle";
            for (int k = 0; k < d; k++)
            {
                // The very corner is as strong as the edge, no more and no less: no doubled square and no gap.
                if (alpha(0, k, 0) != top || alpha(0, 0, k) != top || alpha(1, k, d - 1) != top || alpha(3, d - 1, k) != top) return "a corner not as strong as the edge";
                // Inside, it is gently rounded, never doubled: on the diagonal at most a tenth of the edge's strength more
                // than the straight edge at the same depth.
                if (alpha(0, k, k) > alpha(0, mid, k) + PEAK / 10) return "a corner much stronger than the edge (" + alpha(0, k, k) + " to " + alpha(0, mid, k) + " at " + k + ")";
            }
            // Where a side strip meets the top or bottom one, the change from one pixel to the next is no bigger than just
            // before it: no step, no gap.
            Func<int, int, int> step = delegate(int one, int next) { return Math.Abs(one - next); };
            for (int x = 0; x < d; x++)
                if (step(alpha(0, x, d - 1), alpha(2, x, 0)) > step(alpha(0, x, d - 2), alpha(0, x, d - 1)) + 1
                    || step(alpha(1, x, 0), alpha(2, x, height - 2 * d - 1)) > step(alpha(1, x, 1), alpha(1, x, 0)) + 1
                    || step(alpha(0, width - 1 - x, d - 1), alpha(3, d - 1 - x, 0)) > step(alpha(0, width - 1 - x, d - 2), alpha(0, width - 1 - x, d - 1)) + 1)
                    return "a step where strips meet";
            return "";
        }
    }

    /** A window of the sign: click-through, never focused, on top, and kept out of screenshots. */
    public class SignForm : Form
    {
        public bool Excluded;
        public SignForm() : this(0.92) { }
        /** At 1 the window's see-through comes from its own pixels instead (the glow's strips), and Opacity is never set:
         *  Windows does not take both kinds on one window. */
        protected SignForm(double opacity)
        {
            FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual;
            if (opacity < 1) Opacity = opacity;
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

    /**
     * One strip of the glow: a sign window shown with its own see-through pixels (UpdateLayeredWindow), so it never sets
     * Opacity. If Windows will not take its pixels, it becomes the old thin solid strip instead, in the same colour.
     */
    public class GlowForm : SignForm
    {
        const uint ULW_ALPHA = 2;
        public bool Solid;
        public GlowForm() : base(1.0) { }

        static BLENDFUNCTION Blend(byte level)
        {
            // AC_SRC_OVER, with the pixels' own alpha (AC_SRC_ALPHA), all of them at the pulse's strength
            var b = new BLENDFUNCTION(); b.BlendOp = 0; b.BlendFlags = 0; b.SourceConstantAlpha = level; b.AlphaFormat = 1;
            return b;
        }

        /** Its pixels, put at (left, top) on the desktop at this strength of the pulse. False when Windows would not take them. */
        public bool Put(GlowStrip s, int left, int top, byte level)
        {
            if (Solid) return false;
            var to = new POINT(); to.X = left + s.Left; to.Y = top + s.Top;
            IntPtr dc = Native.CreateCompatibleDC(IntPtr.Zero), bitmap = IntPtr.Zero, old = IntPtr.Zero;
            bool done = false;
            try
            {
                if (dc == IntPtr.Zero) return false;
                var info = new BITMAPINFOHEADER();
                info.biSize = Marshal.SizeOf(typeof(BITMAPINFOHEADER)); info.biWidth = s.Width; info.biHeight = -s.Height; info.biPlanes = 1; info.biBitCount = 32;
                IntPtr bits;
                bitmap = Native.CreateDIBSection(dc, ref info, 0, out bits, IntPtr.Zero, 0);
                if (bitmap == IntPtr.Zero || bits == IntPtr.Zero) return false;
                Marshal.Copy(s.Pixels, 0, bits, s.Pixels.Length);
                old = Native.SelectObject(dc, bitmap);
                var size = new SIZE(); size.cx = s.Width; size.cy = s.Height;
                var from = new POINT();
                var blend = Blend(level);
                done = Native.UpdateLayeredWindow(Handle, IntPtr.Zero, ref to, ref size, dc, ref from, 0, ref blend, ULW_ALPHA);
            }
            finally
            {
                // Windows keeps its own copy of the pixels: these go at once.
                if (old != IntPtr.Zero) Native.SelectObject(dc, old);
                if (bitmap != IntPtr.Zero) Native.DeleteObject(bitmap);
                if (dc != IntPtr.Zero) Native.DeleteDC(dc);
            }
            if (!done) return false;
            // UpdateLayeredWindow moved and sized the window without WinForms knowing (and setting Bounds now would ask
            // Windows for no change, which it ignores): WinForms reads where the window really is.
            UpdateBounds();
            // It was kept out of screenshots when it was made. If painting it this way undid that, the sign is hidden for
            // each picture instead.
            uint affinity;
            if (!Native.GetWindowDisplayAffinity(Handle, out affinity) || affinity != 0x11) Excluded = false;
            return true;
        }

        /** The pulse: the same pixels, all a little fainter or stronger. */
        public void Fade(byte level)
        {
            if (Solid) return;
            var blend = Blend(level);
            Native.UpdateLayeredAlpha(Handle, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, ref blend, ULW_ALPHA);
        }

        /** The old thin solid strip, in the bot's colour: when the glow could not be painted. */
        public void MakeSolid(Color colour, Rectangle bounds)
        {
            if (!Solid)
            {
                Solid = true;
                if (Visible) Hide();
                // Out of layered painting and back in: only then does Windows let Opacity (SetLayeredWindowAttributes) show it.
                int ex = Native.GetWindowLongW(Handle, -20);
                Native.SetWindowLongW(Handle, -20, ex & ~0x80000);
                Native.SetWindowLongW(Handle, -20, ex | 0x80000);
                Opacity = 0.92;
                Excluded = Native.SetWindowDisplayAffinity(Handle, 0x11);
            }
            BackColor = colour;
            Bounds = bounds;
        }
    }

    /**
     * The helper's own small log, to tell afterwards why the hands stopped: one line for each event, its time, a short
     * event code and numbers only. Never a key, a window title, typed text or anything he said: a line takes nothing
     * else. It is in Tavi's data folder (Tavi says where at hello); past about 1 MB it starts again and keeps the one
     * before as ".1". Any thread may add a line without waiting (nothing here holds a lock); the reporter writes them.
     */
    public static class HandsLog
    {
        public const long MAX_BYTES = 1024 * 1024;
        /** Lines waiting while the file is not yet known: at most this many, the oldest dropped first. */
        public const int MAX_WAITING = 500;
        static readonly ConcurrentQueue<string> waiting = new ConcurrentQueue<string>();
        static volatile string file;

        /** One line: "2026-12-18T09:15:02.123Z probe-missed 1 40". A code that is not plain small letters and dashes is "bad-code". */
        public static string Line(DateTime utc, string code, long[] numbers)
        {
            var b = new StringBuilder(64);
            b.Append(utc.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture)).Append(' ').Append(Code(code));
            if (numbers != null) foreach (long n in numbers) b.Append(' ').Append(n.ToString(CultureInfo.InvariantCulture));
            return b.ToString();
        }

        static string Code(string code)
        {
            if (string.IsNullOrEmpty(code) || code.Length > 24) return "bad-code";
            foreach (char c in code) if (!((c >= 'a' && c <= 'z') || c == '-')) return "bad-code";
            return code;
        }

        /** Whether the file starts again before these bytes are added: only past MAX_BYTES, and never an empty file. */
        public static bool Rotate(long size, long adding) { return size > 0 && size + adding > MAX_BYTES; }

        /** An event, now, from any thread. */
        public static void Add(string code, params long[] numbers)
        {
            waiting.Enqueue(Line(DateTime.UtcNow, code, numbers));
            if (file != null) return;
            string dropped;
            while (waiting.Count > MAX_WAITING && waiting.TryDequeue(out dropped)) { }
        }

        /** Where the log is: a full path, from Tavi. */
        public static void Use(string path) { if (!string.IsNullOrEmpty(path) && Path.IsPathRooted(path)) file = path; }

        /** Writes what is waiting (the reporter's thread only). When the file cannot be written, those lines are lost, nothing more. */
        public static void Flush()
        {
            string path = file;
            if (path == null || waiting.IsEmpty) return;
            var b = new StringBuilder();
            string line;
            while (waiting.TryDequeue(out line)) b.Append(line).Append('\n');
            try
            {
                byte[] bytes = Encoding.ASCII.GetBytes(b.ToString());
                var info = new FileInfo(path);
                if (info.Exists && Rotate(info.Length, bytes.Length))
                {
                    string old = path + ".1";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(path, old);
                }
                using (var f = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) f.Write(bytes, 0, bytes.Length);
            }
            catch (Exception) { }
        }
    }

    /**
     * Putting the hooks back: how many times in the last minute. Windows takes a slow hook off without saying so; put back,
     * it usually stays. More than MAX in a minute and putting them back is not holding: the rest of the access reads his
     * use from Windows' idle clock instead. Times are Environment.TickCount, which wraps.
     */
    public class ReHooks
    {
        public const int MAX = 3, MINUTE_MS = 60000;
        readonly Queue<int> times = new Queue<int>();

        public int InLastMinute(int now)
        {
            while (times.Count > 0 && unchecked(now - times.Peek()) >= MINUTE_MS) times.Dequeue();
            return times.Count;
        }

        /** Whether one more now would be too many; when it would not, it is counted. */
        public bool TooMany(int now)
        {
            if (InLastMinute(now) >= MAX) return true;
            times.Enqueue(now);
            return false;
        }
    }

    /** The sign: a pill while full hands is open, and a glow in the bot's colour round the screen being driven. */
    public class Sign
    {
        SignForm pill; Label label; GlowForm[] edges; Thread thread;
        readonly ManualResetEvent ready = new ManualResetEvent(false);
        List<Form> hiddenForCapture = new List<Form>();
        // The glow as last painted (painted again only when the screen, its scaling or the colour changes), whether it
        // had to fall back to the old solid strips, and its pulse: where it is in its breath and its strength now.
        Rectangle painted = Rectangle.Empty;
        int paintedDpi, paintedColour = -1;
        bool solid, pulsing;
        System.Windows.Forms.Timer pulse;
        int phase, lastTick;
        byte level = 255;
        // Kept from one change to the next, so a change makes nothing new it does not need (each new font and outline was
        // a Windows drawing object that stayed until the next clean-up): the pill's font at its scaling, the outline at its
        // size, and the glow's strips for a screen of one size, scaling and colour (moved, they are only put again).
        Font font;
        float fontScale;
        Size outline = Size.Empty;
        GlowStrip[] strips;
        int stripsWidth, stripsHeight, stripsDpi, stripsColour = -1;
        bool paintedNow;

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
            edges = new GlowForm[4];
            for (int i = 0; i < 4; i++) edges[i] = new GlowForm();
            pulse = new System.Windows.Forms.Timer();
            pulse.Interval = Glow.TICK_MS;
            pulse.Tick += delegate { Breathe(); };
            // Create every window now, so each is kept out of screenshots before it is ever shown.
            IntPtr made = pill.Handle;
            foreach (SignForm e in edges) made = e.Handle;
            ready.Set();
            Application.Run();
        }

        /** The pill's words where "at" says; the glow round "frame" (none when it is empty) in the bot's colour, pulsing
         *  gently while the bot is acting and still otherwise. */
        public void Show(string text, Rectangle at, int dpi, Rectangle frame, int frameDpi, int colour, bool acting)
        {
            if (pill == null) return;
            pill.Invoke((MethodInvoker)delegate
            {
                // How long each change takes on the sign's own thread goes in the log (the hooks never wait for it).
                long started = Stopwatch.GetTimestamp();
                paintedNow = false;
                try { ShowNow(text, at, dpi, frame, frameDpi, colour, acting); }
                finally { HandsLog.Add("sign-paint", (Stopwatch.GetTimestamp() - started) * 1000 / Stopwatch.Frequency, paintedNow ? 1 : 0); }
            });
        }

        void ShowNow(string text, Rectangle at, int dpi, Rectangle frame, int frameDpi, int colour, bool acting)
        {
            if (string.IsNullOrEmpty(text)) { pill.Hide(); HideGlow(); return; }
            float scale = Math.Max(1f, dpi / 96f);
            if (font == null || fontScale != scale)
            {
                Font old = font;
                font = new Font("Segoe UI", 13f * scale, GraphicsUnit.Pixel);
                fontScale = scale;
                label.Font = font;
                if (old != null) old.Dispose();
            }
            label.Text = text;
            Size size = TextRenderer.MeasureText(text, font);
            int width = size.Width + (int)(32 * scale), height = (int)(30 * scale);
            pill.Bounds = new Rectangle(at.Left + Math.Max(0, (at.Width - width) / 2), at.Top + (int)(10 * scale), width, height);
            if (outline.Width != width || outline.Height != height)
            {
                Region old = pill.Region;
                using (GraphicsPath path = new GraphicsPath())
                {
                    int r = height;
                    path.AddArc(0, 0, r, r, 90, 180); path.AddArc(width - r, 0, r, r, 270, 180); path.CloseFigure();
                    pill.Region = new Region(path);
                }
                outline = new Size(width, height);
                if (old != null) old.Dispose();
            }
            if (!pill.Visible) pill.Show();
            if (frame.Width <= 0 || frame.Height <= 0) { HideGlow(); return; }
            ShowGlow(frame, frameDpi, colour, acting);
        }

        /** The glow's strips for a screen this size: the ones kept when nothing but its place has changed. */
        GlowStrip[] StripsFor(int colour, int width, int height, int dpi)
        {
            if (strips == null || width != stripsWidth || height != stripsHeight || dpi != stripsDpi || colour != stripsColour)
            {
                strips = null;
                strips = Glow.Paint(colour, width, height, dpi);
                stripsWidth = width; stripsHeight = height; stripsDpi = dpi; stripsColour = colour;
            }
            return strips;
        }

        void ShowGlow(Rectangle frame, int dpi, int colour, bool acting)
        {
            if (!solid && (frame != painted || dpi != paintedDpi || colour != paintedColour))
            {
                painted = Rectangle.Empty;
                paintedNow = true;
                bool ok;
                try
                {
                    GlowStrip[] glow = StripsFor(colour, frame.Width, frame.Height, dpi);
                    ok = true;
                    for (int i = 0; i < 4 && ok; i++) ok = edges[i].Put(glow[i], frame.Left, frame.Top, level);
                }
                catch (Exception) { ok = false; }
                if (ok) { painted = frame; paintedDpi = dpi; paintedColour = colour; }
                else solid = true;
            }
            if (solid)
            {
                // The glow could not be painted: the old thin strips, in the bot's colour, rather than nothing.
                StopPulse();
                int t = Math.Max(3, (int)(4 * Math.Max(1f, dpi / 96f)));
                Color c = Color.FromArgb((colour >> 16) & 255, (colour >> 8) & 255, colour & 255);
                edges[0].MakeSolid(c, new Rectangle(frame.Left, frame.Top, frame.Width, t));
                edges[1].MakeSolid(c, new Rectangle(frame.Left, frame.Bottom - t, frame.Width, t));
                edges[2].MakeSolid(c, new Rectangle(frame.Left, frame.Top, t, frame.Height));
                edges[3].MakeSolid(c, new Rectangle(frame.Right - t, frame.Top, t, frame.Height));
            }
            bool shown = false;
            foreach (GlowForm e in edges) if (!e.Visible) { e.Show(); shown = true; }
            if (shown) PillInFront();
            if (!solid) Pulse(acting && AnimationsOn());
        }

        void HideGlow()
        {
            foreach (GlowForm e in edges) e.Hide();
            StopPulse();
        }

        /** The glow's top strip reaches under the pill: the pill stays in front of it. */
        void PillInFront()
        {
            // HWND_TOPMOST; SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOOWNERZORDER: only its place in the pile changes
            if (pill.Visible) Native.SetWindowPos(pill.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0200);
        }

        /** Windows' own setting for animations (Settings, Accessibility, Visual effects): off, or unknown, and it stays still. */
        static bool AnimationsOn()
        {
            bool on;
            try { return Native.SystemParametersInfoW(0x1042, 0, out on, 0) && on; } catch (Exception) { return false; }
        }

        /** Start the pulse, or let it finish: it rises back to full strength along its own curve, never with a jump. */
        void Pulse(bool on)
        {
            if (on)
            {
                pulsing = true;
                if (!pulse.Enabled) { phase = 0; lastTick = Environment.TickCount; pulse.Start(); }
                return;
            }
            if (!pulsing) return;
            pulsing = false;
            // On its way down: turn round here, at the same strength, and rise from it.
            int p = phase % Glow.PERIOD_MS;
            phase = p < Glow.PERIOD_MS / 2 ? Glow.PERIOD_MS - p : p;
        }

        void Breathe()
        {
            int now = Environment.TickCount, step = unchecked(now - lastTick);
            lastTick = now;
            // A late tick moves it on by two at most: slower for a moment, never a jump.
            phase += Math.Max(0, Math.Min(step, 2 * Glow.TICK_MS));
            if (!pulsing && phase >= Glow.PERIOD_MS) { pulse.Stop(); phase = 0; SetLevel(255); return; }
            if (pulsing) phase %= Glow.PERIOD_MS;
            SetLevel(Glow.Level(phase));
        }

        void StopPulse()
        {
            pulsing = false;
            if (pulse != null) pulse.Stop();
            phase = 0;
            SetLevel(255);
        }

        void SetLevel(byte value)
        {
            if (value == level) return;
            level = value;
            foreach (GlowForm e in edges) e.Fade(value);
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
            pill.Invoke((MethodInvoker)delegate
            {
                foreach (Form f in hiddenForCapture) f.Show();
                if (hiddenForCapture.Count > 0) PillInFront();
                hiddenForCapture.Clear();
            });
        }

        public void Close()
        {
            if (pill == null) return;
            try { pill.Invoke((MethodInvoker)delegate { if (pulse != null) pulse.Stop(); Application.ExitThread(); }); } catch (Exception) { }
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
        // Putting the hooks back (HooksCheck asks, the hook thread does it): the message, the answer, and how often.
        const uint WM_PUT_BACK = 0x8001;
        static readonly AutoResetEvent putBack = new AutoResetEvent(false);
        static volatile bool keyboardOn, mouseOn;
        static readonly ReHooks rehooks = new ReHooks();
        // Where a mouse hook's numbers are (read one by one: nothing is made for each move of his mouse).
        static readonly int FLAGS_AT = (int)Marshal.OffsetOf(typeof(MSLLHOOKSTRUCT), "flags");
        static readonly int EXTRA_AT = (int)Marshal.OffsetOf(typeof(MSLLHOOKSTRUCT), "dwExtraInfo");
        // The probe's answer, and Windows' own error number when it would not take the last input.
        const int SEEN = 0, MISSED = 1, REFUSED = 2;
        static int sendError;
        static bool wasLocked;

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
                sendError = 0;
                try { reply = Handle(op, req); }
                catch (ArgumentException) { reply = Fail("bad"); }
                catch (Exception) { reply = Fail("failed"); }
                Refused(op, reply);
                reply["id"] = id;
                Write(reply);
            }
            // "bye", or Tavi gone (its input closed): nothing is left held down, then it ends. Tavi gives it half a second.
            LetGo();
            if (hookThreadId != 0) Native.PostThreadMessageW(hookThreadId, 0x0012, IntPtr.Zero, IntPtr.Zero);
            if (sign != null) sign.Close();
            HandsLog.Add("end");
            HandsLog.Flush();
            return 0;
        }

        static readonly string[] OPS = { "hello", "screens", "look", "front", "windows", "click", "hover", "drag", "scroll", "type", "keys", "focus", "open", "sign", "hand-back" };
        static readonly string[] WHYS = { "owner", "locked", "watch", "blocked", "send-refused", "tavi", "password", "unsure", "layout", "bad", "failed" };
        /** A refusal goes in the log as numbers: which (WHYS, from 1), for which request (OPS, from 1), and Windows' own error
         *  number when it would not take input. */
        static void Refused(string op, Dictionary<string, object> reply)
        {
            object ok, why;
            if (!reply.TryGetValue("ok", out ok) || !(ok is bool) || (bool)ok) return;
            reply.TryGetValue("why", out why);
            HandsLog.Add("refused", Array.IndexOf(WHYS, why as string) + 1, Array.IndexOf(OPS, op) + 1, sendError);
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
            HandsLog.Use(Str(req, "log"));
            HandsLog.Add("hello", watchMode == "hooks" ? 1 : watchMode == "clock" ? 2 : 0, dpiOk ? 1 : 0);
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
            // Above the helper's other work: a hook that answers late is one Windows takes off without saying so.
            hooks.Priority = ThreadPriority.Highest;
            hooks.Start();
            ready.WaitOne(5000);
            if (watchMode != "hooks")
            {
                // The plan's fallback: no hooks, so his use is read from Windows' idle clock against the hands' own sends.
                lastOwnTick = Environment.TickCount;
                watchMode = "clock";
                HandsLog.Add("mode-clock", 1);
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
            HandsLog.Add("hook-on", keyboardHook != IntPtr.Zero ? 1 : 0, mouseHook != IntPtr.Zero ? 1 : 0);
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
            HandsLog.Add("mode-hooks");
            ready.Set();
            MSG msg;
            while (Native.GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                if (msg.message == 0x0113) loopTick = Environment.TickCount;
                else if (msg.message == WM_PUT_BACK && msg.hwnd == IntPtr.Zero) { PutHooksBack(); continue; }
                Native.TranslateMessage(ref msg);
                Native.DispatchMessageW(ref msg);
            }
            if (keyboardHook != IntPtr.Zero) Native.UnhookWindowsHookEx(keyboardHook);
            if (mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(mouseHook);
        }

        /**
         * On the hook thread, when HooksCheck asks: both hooks taken off and set again (a hook belongs to the thread that set
         * it, and is called on it). The anchor is set first to where the mouse is now: his moves while they were gone were
         * never seen, so the next move is measured from here, not taken as a takeover.
         */
        static void PutHooksBack()
        {
            POINT p;
            if (Native.GetCursorPos(out p)) { anchorX = p.X; anchorY = p.Y; }
            if (keyboardHook != IntPtr.Zero) Native.UnhookWindowsHookEx(keyboardHook);
            if (mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(mouseHook);
            IntPtr module = Native.GetModuleHandleW(null);
            keyboardHook = Native.SetWindowsHookExW(13, keyboardProc, module, 0);
            mouseHook = Native.SetWindowsHookExW(14, mouseProc, module, 0);
            keyboardOn = keyboardHook != IntPtr.Zero;
            mouseOn = mouseHook != IntPtr.Zero;
            loopTick = Environment.TickCount;
            putBack.Set();
        }

        /** Asks the hook thread to put both hooks back, and waits a second at most. True when both are set again. */
        static bool ReHook()
        {
            uint thread = hookThreadId;
            putBack.Reset();
            bool done = thread != 0 && Native.PostThreadMessageW(thread, WM_PUT_BACK, IntPtr.Zero, IntPtr.Zero) && putBack.WaitOne(1000);
            bool on = done && keyboardOn && mouseOn;
            HandsLog.Add("hook-again", done ? 1 : 0, keyboardOn ? 1 : 0, mouseOn ? 1 : 0, rehooks.InLastMinute(Environment.TickCount));
            return on;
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
                MSLLHOOKSTRUCT m;
                m.pt.X = Marshal.ReadInt32(lParam, 0); m.pt.Y = Marshal.ReadInt32(lParam, 4);
                m.flags = (uint)Marshal.ReadInt32(lParam, FLAGS_AT); m.dwExtraInfo = Marshal.ReadIntPtr(lParam, EXTRA_AT);
                m.mouseData = 0; m.time = 0;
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
            // What kind as a number (1 key, 2 move, 3 wheel, 4 click, 5 the idle clock): never which key or where.
            HandsLog.Add("owner-taken", ownerSeq, kind == "key" ? 1 : kind == "move" ? 2 : kind == "wheel" ? 3 : kind == "click" ? 4 : 5);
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

        /**
         * Proves the hooks are still there before acting: Windows removes a slow hook without saying so. SEEN, MISSED (not
         * seen within 300 ms), or REFUSED (Windows would not take it: its own reason, not a lost hook).
         */
        static int Probe()
        {
            int before = Thread.VolatileRead(ref probeSeen);
            var probe = new INPUT[] { Mouse(MOUSEEVENTF_MOVE, 0, PROBE) };
            long started = Stopwatch.GetTimestamp();
            if (!Send(probe)) { if (!ownerControl) HandsLog.Add("probe-refused", sendError); return REFUSED; }
            int until = unchecked(Environment.TickCount + 300);
            while (unchecked(Environment.TickCount - until) < 0)
            {
                if (Thread.VolatileRead(ref probeSeen) != before) { HandsLog.Add("probe-ok", (Stopwatch.GetTimestamp() - started) * 1000 / Stopwatch.Frequency); return SEEN; }
                Thread.Sleep(5);
            }
            return MISSED;
        }

        /**
         * In hooks mode, before any input: null when the hooks are proved there. A probe Windows refused is its own reason.
         * A probe missed with a window running as administrator in front is "blocked": Windows keeps the hands' input (the
         * probe's too) from that window, and putting the hooks back cannot change that. Otherwise Windows may have taken the
         * hooks off: they are put back once and proved again. Past ReHooks.MAX times in a minute, the rest of this access
         * reads his use from the idle clock instead. Only when none of that works is it "watch".
         */
        static Dictionary<string, object> HooksCheck()
        {
            if (!WatchAlive()) { HandsLog.Add("watch-stuck", unchecked(Environment.TickCount - loopTick)); return Fail("watch"); }
            int probe = Probe();
            if (probe == SEEN || ownerControl) return null;
            if (probe == REFUSED) return Fail("send-refused");
            int front = FrontHigher();
            HandsLog.Add("probe-missed", front, unchecked(Environment.TickCount - loopTick));
            if (front == 1 || front == 2) return Fail("blocked");
            if (rehooks.TooMany(Environment.TickCount)) { UseClock(2); return null; }
            bool back = ReHook();
            int again = back ? Probe() : MISSED;
            if (again == SEEN || ownerControl) return null;
            if (again == REFUSED) return Fail("send-refused");
            HandsLog.Add("probe-missed", FrontHigher(), unchecked(Environment.TickCount - loopTick));
            var r = Fail("watch"); r["rehooked"] = back;
            return r;
        }

        /** For the rest of this access, his use is read from Windows' idle clock (the plan's fallback). Why, for the log:
         *  1, the hooks could not be set; 2, Windows kept taking them off. */
        static void UseClock(int why)
        {
            lastOwnTick = Environment.TickCount;
            watchMode = "clock";
            HandsLog.Add("mode-clock", why);
            ClockCheck();
        }

        /**
         * Whether the program whose window is in front runs with more rights than the helper (as administrator), so that
         * Windows keeps the hands' input from it: 0 no, 1 yes, 2 its rights could not be read (a program with more rights
         * than the helper, or a protected one), 3 no window in front. Read, never changed.
         */
        static int FrontHigher()
        {
            IntPtr front = Native.GetForegroundWindow();
            uint pid = 0;
            if (front != IntPtr.Zero) Native.GetWindowThreadProcessId(front, out pid);
            if (pid == 0) return 3;
            int theirs = Integrity(pid), ours = Integrity((uint)ownPid);
            if (theirs < 0 || ours < 0) return 2;
            return theirs > ours ? 1 : 0;
        }

        /** A program's integrity level (Windows' measure of its rights: 0x2000 usual, 0x3000 as administrator), or -1. */
        static int Integrity(uint pid)
        {
            // PROCESS_QUERY_LIMITED_INFORMATION, TOKEN_QUERY, TokenIntegrityLevel
            IntPtr process = Native.OpenProcess(0x1000, false, pid);
            if (process == IntPtr.Zero) return -1;
            IntPtr token = IntPtr.Zero, buffer = IntPtr.Zero;
            try
            {
                if (!Native.OpenProcessToken(process, 0x0008, out token)) return -1;
                int needed;
                Native.GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
                if (needed <= 0 || needed > 4096) return -1;
                buffer = Marshal.AllocHGlobal(needed);
                if (!Native.GetTokenInformation(token, 25, buffer, needed, out needed)) return -1;
                IntPtr sid = Marshal.ReadIntPtr(buffer);
                int count = Marshal.ReadByte(Native.GetSidSubAuthorityCount(sid));
                if (count < 1) return -1;
                return Marshal.ReadInt32(Native.GetSidSubAuthority(sid, (uint)(count - 1)));
            }
            finally
            {
                if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
                if (token != IntPtr.Zero) Native.CloseHandle(token);
                Native.CloseHandle(process);
            }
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
                    bool locked = Locked();
                    if (locked != wasLocked) { wasLocked = locked; HandsLog.Add("locked", locked ? 1 : 0); }
                }
                HandsLog.Flush();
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
            HandsLog.Add("handed-back", (int)r["seq"]);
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
            if (watchMode == "hooks") { var no = HooksCheck(); if (no != null) return ownerControl ? Owner() : no; }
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
            sendError = sent == inputs.Length ? 0 : Marshal.GetLastWin32Error();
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
            object at, frame, acting;
            req.TryGetValue("at", out at);
            req.TryGetValue("frame", out frame);
            req.TryGetValue("acting", out acting);
            var a = at as Dictionary<string, object>;
            var f = frame as Dictionary<string, object>;
            int dpi = a == null ? 96 : Num(a, "dpi");
            // The bot's colour only as "#rrggbb", else the old orange; "acting" only as true.
            sign.Show(Str(req, "text"), RectOf(a), dpi, RectOf(f), f != null && f.ContainsKey("dpi") ? Num(f, "dpi") : dpi,
                Glow.Colour(Str(req, "colour")), acting is bool && (bool)acting);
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

            // The glow round the screen being driven, painted for made-up screens (painted only: nothing is shown).
            check("glow colour: exactly #rrggbb, in either case", Glow.Colour("#2876c8") == 0x2876C8 && Glow.Colour("#E96324") == 0xE96324 && Glow.Colour("#000000") == 0 && Glow.Colour("#FfFfFf") == 0xFFFFFF);
            bool refused = true;
            foreach (string bad in new string[] { null, "", "#", "2876c8", "#2876c", "#2876c80", " #2876c8", "#2876c8 ", "#gg76c8", "#2876c٨", "#+12345", "#-12345", "red", "rgb(1,2,3)", "##2876c" })
                if (Glow.Colour(bad) != Glow.ORANGE) refused = false;
            check("glow colour: anything else is the old orange", refused && Glow.ORANGE == 0xF28C28);
            check("glow fades over 40 pixels at 100% and 80 at 200%", Glow.Reach(1920, 1080, 96) == 40 && Glow.Reach(3840, 2160, 192) == 80 && Glow.Reach(1920, 1080, 72) == 40 && Glow.Reach(100, 60, 192) == 12);
            check("glow strongest at the edge, nothing at its reach", Glow.Strength(0, 40) == Glow.PEAK && Glow.Strength(39.5, 40) == 0 && Glow.Strength(40, 40) == 0 && Glow.Strength(20, 40) < Glow.PEAK / 3 && Glow.PEAK >= 200 && Glow.PEAK <= 220);
            int[][] frames = { new int[] { 1920, 1080, 96 }, new int[] { 3840, 2160, 192 }, new int[] { 1440, 2560, 120 }, new int[] { 1366, 768, 144 } };
            foreach (int[] f in frames)
            {
                string problem = Glow.Problem(0x526D88, f[0], f[1], f[2]);
                check("glow on a " + f[0] + "x" + f[1] + " screen at " + (f[2] * 100 / 96) + "%" + (problem.Length > 0 ? ": " + problem : ""), problem.Length == 0);
            }
            check("glow in the old orange too", Glow.Problem(Glow.ORANGE, 1920, 1080, 96).Length == 0);
            int lowest = 255, steepest = 0;
            for (int ms = 0; ms <= 2 * Glow.PERIOD_MS; ms++)
            {
                lowest = Math.Min(lowest, Glow.Level(ms));
                steepest = Math.Max(steepest, Math.Abs(Glow.Level(ms + Glow.TICK_MS) - Glow.Level(ms)));
            }
            check("pulse: from all of it down to 55% and back every 2.4 seconds", Glow.Level(0) == 255 && Glow.Level(Glow.PERIOD_MS) == 255 && Glow.Level(Glow.PERIOD_MS / 2) == 140 && lowest == 140 && Glow.Level(-Glow.PERIOD_MS / 2) == 140);
            check("pulse: never more than a small step at a time (no flashing)", steepest <= 11 && Glow.TICK_MS >= 60 && Glow.TICK_MS <= 70 && Glow.PERIOD_MS == 2400);

            // The helper's own log: a line's form, and when the file starts again (made-up times, codes and sizes; nothing is written).
            var when = new DateTime(2026, 12, 18, 9, 15, 2, 123, DateTimeKind.Utc);
            check("log line: the time, the event code and numbers only", HandsLog.Line(when, "probe-missed", new long[] { 1, 40 }) == "2026-12-18T09:15:02.123Z probe-missed 1 40"
                && HandsLog.Line(when, "end", new long[0]) == "2026-12-18T09:15:02.123Z end" && HandsLog.Line(when, "sign-paint", new long[] { -3, 0 }) == "2026-12-18T09:15:02.123Z sign-paint -3 0");
            check("log line: any other code is bad-code", HandsLog.Line(when, "Probe missed", null) == "2026-12-18T09:15:02.123Z bad-code" && HandsLog.Line(when, "a\nb", null).EndsWith(" bad-code")
                && HandsLog.Line(when, "", null).EndsWith(" bad-code") && HandsLog.Line(when, null, null).EndsWith(" bad-code") && HandsLog.Line(when, "probe-ok-2", null).EndsWith(" bad-code")
                && HandsLog.Line(when, new string('a', 25), null).EndsWith(" bad-code"));
            check("log starts again past 1 MB, keeping the one before", HandsLog.MAX_BYTES == 1048576 && !HandsLog.Rotate(0, 2000000) && !HandsLog.Rotate(1000, 60)
                && !HandsLog.Rotate(1048576 - 60, 60) && HandsLog.Rotate(1048576 - 60, 61) && HandsLog.Rotate(2000000, 1));
            var put = new ReHooks();
            check("hooks put back at most 3 times a minute, then the idle clock", !put.TooMany(0) && !put.TooMany(10000) && !put.TooMany(20000) && put.TooMany(30000)
                && put.InLastMinute(30000) == 3 && put.TooMany(59999) && !put.TooMany(60000) && put.InLastMinute(60000) == 3 && ReHooks.MAX == 3);
            var wraps = new ReHooks();
            check("hooks put back: counted right across the clock's wrap", !wraps.TooMany(int.MaxValue - 1000) && !wraps.TooMany(int.MaxValue - 500) && !wraps.TooMany(int.MinValue + 100)
                && wraps.TooMany(int.MinValue + 200) && wraps.InLastMinute(int.MinValue + 70000) == 0 && !wraps.TooMany(int.MinValue + 70000));

            var report = new Dictionary<string, object>();
            report["selftest"] = all ? "ok" : "failed";
            report["checks"] = checks;
            Console.Out.WriteLine(json.Serialize(report));
            return all ? 0 : 1;
        }
    }
}
