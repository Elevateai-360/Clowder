/// <reference types="node" />
/**
 * "This PC": agents see and operate other windows through Windows UI
 * Automation, which reports each window's controls as text (name, kind,
 * position). It needs no image model and no native modules: one PowerShell
 * process per app session takes JSON commands on stdin.
 *
 * Clowder's own windows are off limits: an agent can't read them, click them
 * or type into them, so it can never approve its own permission requests.
 */
import { app } from "electron";
import { noteRead, noteSpoiled, noteTyped } from "./judgeView";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { logHelperStderr, MAC_HELPER_MISSING, MAC_NEEDS_INPUT_MONITORING, MAC_NO_ACCESS, macHelperPath } from "./macHelper";
import { macKeyCombo } from "./macKeys";
import { mediaList, mediaResult, pickMedia, type Media, type MediaAction } from "./media";
import { newTabButton, pickApp, pickOpened, type StartApp, type Win } from "./openApp";
import type { ScreenNow } from "./screenSteps";
import type { Pt, Rect } from "./visionGeometry";
import { actingOnScreen, takeoverPaused } from "./takeover";

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public static class ClowderWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  // MOUSEINPUT is the union's largest member, so this has INPUT's size on 32 and 64 bit
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public MOUSEINPUT mi; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

  // "CLDW": the raw input watcher (takeover.ts) knows tagged input is the agent's, not the user's
  public const uint AGENT_TAG = 0x434C4457;

  /** The window as drawn on screen (no invisible resize borders), physical px. */
  public static RECT Frame(IntPtr h) {
    RECT r;
    if (DwmGetWindowAttribute(h, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
    return r;
  }
  public static IntPtr At(int x, int y) { POINT p; p.X = x; p.Y = y; return WindowFromPoint(p); }

  // pointer input: absolute over the whole virtual screen, every event tagged as the agent's
  public static void Mouse(uint flags, int x, int y, int data) {
    long vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = Math.Max(1, GetSystemMetrics(78)), vh = Math.Max(1, GetSystemMetrics(79));
    var i = new INPUT[1];
    i[0].type = 0;
    // the smallest normalised value that lands on pixel x (Windows maps n back as n * width / 65536)
    i[0].mi.dx = (int)(((x - vx) * 65536 + vw - 1) / vw);
    i[0].mi.dy = (int)(((y - vy) * 65536 + vh - 1) / vh);
    i[0].mi.mouseData = unchecked((uint)data);
    i[0].mi.dwFlags = flags | 0x0001 /* MOVE */ | 0x8000 /* ABSOLUTE */ | 0x4000 /* VIRTUALDESK */;
    i[0].mi.dwExtraInfo = (IntPtr)AGENT_TAG;
    if (SendInput(1, i, Marshal.SizeOf(typeof(INPUT))) != 1) throw new Exception("Windows didn't take the pointer input (a window run as administrator may be in the way). Nothing was done.");
  }
  public static void Click(int x, int y, string button, int count) {
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    else if (button == "middle") { down = 0x0020; up = 0x0040; }
    else if (button != "left") throw new Exception("Unknown mouse button '" + button + "'.");
    Mouse(0, x, y, 0);
    for (int n = 0; n < Math.Max(1, Math.Min(3, count)); n++) {
      if (n > 0) Thread.Sleep(40);
      Mouse(down, x, y, 0);
      Mouse(up, x, y, 0);
    }
  }
  public static void Drag(int[] xs, int[] ys) {
    if (xs.Length == 0) return;
    Mouse(0, xs[0], ys[0], 0);
    Mouse(0x0002, xs[0], ys[0], 0);
    try {
      for (int k = 1; k < xs.Length; k++) { Thread.Sleep(8); Mouse(0, xs[k], ys[k], 0); }
    } finally {
      Mouse(0x0004, xs[xs.Length - 1], ys[ys.Length - 1], 0);
    }
  }
  /** dy > 0 scrolls down, dx > 0 right; in notches. */
  public static void Scroll(int x, int y, int dx, int dy) {
    Mouse(0, x, y, 0);
    if (dy != 0) Mouse(0x0800 /* WHEEL */, x, y, -dy * 120);
    if (dx != 0) Mouse(0x1000 /* HWHEEL */, x, y, dx * 120);
  }

  // the isBlank rule of visionGeometry.ts: 98% of every 16th pixel equal to the first (colour only: the 4th byte is unused here)
  public static bool Blank(Bitmap b) {
    long total = (long)b.Width * b.Height;
    if (total <= 0) return true;
    var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
    try {
      var px = new byte[d.Stride * b.Height];
      Marshal.Copy(d.Scan0, px, 0, px.Length);
      long n = 0, same = 0;
      for (long p = 0; p < total; p += 16) {
        long o = (p / b.Width) * d.Stride + (p % b.Width) * 4;
        n++;
        if (px[o] == px[0] && px[o + 1] == px[1] && px[o + 2] == px[2]) same++;
      }
      return same >= n * 0.98;
    } finally { b.UnlockBits(d); }
  }
  /** A window drawn by itself into a bitmap of its frame (no invisible borders); null when PrintWindow fails. */
  static Bitmap PrintOne(IntPtr h) {
    RECT wr; GetWindowRect(h, out wr);
    RECT fr = Frame(h);
    int ww = wr.Right - wr.Left, wh = wr.Bottom - wr.Top;
    if (ww <= 0 || wh <= 0) return null;
    using (var full = new Bitmap(ww, wh, PixelFormat.Format32bppRgb)) {
      bool ok;
      using (var g = Graphics.FromImage(full)) {
        IntPtr dc = g.GetHdc();
        try { ok = PrintWindow(h, dc, 2 /* PW_RENDERFULLCONTENT */); } finally { g.ReleaseHdc(dc); }
      }
      if (!ok) return null;
      var crop = Rectangle.Intersect(new Rectangle(fr.Left - wr.Left, fr.Top - wr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top), new Rectangle(0, 0, ww, wh));
      if (crop.Width <= 0 || crop.Height <= 0) return null;
      return full.Clone(crop, PixelFormat.Format32bppRgb);
    }
  }
  /**
   * The window drawn by itself (works when covered), with its own popups above it drawn in at their places
   * (an open menu, dropdown or dialog); null when the window drew nothing.
   */
  public static Bitmap Printed(IntPtr h) {
    var shot = PrintOne(h);
    if (shot == null) return null;
    if (Blank(shot)) { shot.Dispose(); return null; }
    RECT fr = Frame(h);
    var all = new Rectangle(0, 0, shot.Width, shot.Height);
    var popups = new System.Collections.Generic.List<IntPtr>();
    for (IntPtr w = GetWindow(h, 3 /* GW_HWNDPREV */); w != IntPtr.Zero; w = GetWindow(w, 3)) {
      if (!IsWindowVisible(w) || IsIconic(w) || Cloaked(w) || !Kin(w, h)) continue;
      RECT o = Frame(w);
      if (Rectangle.Intersect(new Rectangle(o.Left - fr.Left, o.Top - fr.Top, o.Right - o.Left, o.Bottom - o.Top), all).IsEmpty) continue;
      popups.Add(w);
    }
    using (var g = Graphics.FromImage(shot)) {
      // the walk goes up the z-order: drawing in its order paints the topmost popup last
      foreach (var w in popups) {
        using (var p = PrintOne(w)) {
          if (p == null) continue;
          RECT o = Frame(w);
          g.DrawImageUnscaled(p, o.Left - fr.Left, o.Top - fr.Top);
        }
      }
    }
    return shot;
  }
  static bool OwnedBy(IntPtr w, IntPtr h) {
    for (IntPtr o = w; o != IntPtr.Zero; o = GetWindow(o, 4 /* GW_OWNER */)) if (o == h) return true;
    return false;
  }
  static int PidOf(IntPtr w) { uint p; GetWindowThreadProcessId(w, out p); return (int)p; }
  // the target's own: in its owner chain, or a same-process popup (WS_POPUP, no caption, not an app window: menus, dropdowns, tooltips), never another of its top-level windows
  static bool Kin(IntPtr w, IntPtr h) {
    if (OwnedBy(w, h)) return true;
    if (PidOf(w) != PidOf(h)) return false;
    uint st = unchecked((uint)GetWindowLong(w, -16 /* GWL_STYLE */));
    int ex = GetWindowLong(w, -20 /* GWL_EXSTYLE */);
    return (st & 0x80000000u) != 0 /* WS_POPUP */ && (st & 0x00C00000u) != 0x00C00000u /* WS_CAPTION */ && (ex & 0x40000) == 0 /* WS_EX_APPWINDOW */;
  }
  static bool Cloaked(IntPtr w) { int c; return DwmGetWindowAttribute(w, 14 /* DWMWA_CLOAKED */, out c, 4) == 0 && c != 0; }
  // Why: a full-monitor click-through overlay (NVIDIA GeForce Overlay, Game Bar) sits above every window and is
  // see-through; blacking it out blacks out the whole picture. Only those are skipped: smaller click-through
  // windows (e.g. Chrome's status bubble) are still blacked out, and Clowder's own windows always are.
  static bool MonitorOverlay(IntPtr w, IntPtr h) {
    int ex = GetWindowLong(w, -20 /* GWL_EXSTYLE */);
    if ((ex & 0x80000) == 0 || (ex & 0x20) == 0) return false; // WS_EX_LAYERED and WS_EX_TRANSPARENT
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2 /* NEAREST */), ref mi)) return false;
    RECT o = Frame(w), m = mi.rcMonitor;
    // 2 px slack: the NVIDIA overlay reports 0,0-2559,1440 on a 2560-wide monitor
    return o.Left <= m.Left + 2 && o.Top <= m.Top + 2 && o.Right >= m.Right - 2 && o.Bottom >= m.Bottom - 2;
  }
  /** Parts of the frame covered by higher windows that aren't the target's own, frame-relative. */
  static System.Collections.Generic.List<Rectangle> Covers(IntPtr h, RECT fr, int self) {
    var list = new System.Collections.Generic.List<Rectangle>();
    var all = new Rectangle(0, 0, fr.Right - fr.Left, fr.Bottom - fr.Top);
    for (IntPtr w = GetWindow(h, 3 /* GW_HWNDPREV */); w != IntPtr.Zero; w = GetWindow(w, 3)) {
      if (!IsWindowVisible(w) || IsIconic(w) || Cloaked(w)) continue;
      bool clowder = PidOf(w) == self;
      if (!clowder && (Kin(w, h) || MonitorOverlay(w, h))) continue;
      RECT o = Frame(w);
      var cover = Rectangle.Intersect(new Rectangle(o.Left - fr.Left, o.Top - fr.Top, o.Right - o.Left, o.Bottom - o.Top), all);
      if (cover.Width > 0 && cover.Height > 0) list.Add(cover);
    }
    return list;
  }
  /** The window's area copied from the screen, with every window above it that isn't its own blacked out (Clowder's always). */
  public static Bitmap FromScreen(IntPtr h, int self) {
    RECT fr = Frame(h);
    int fw = fr.Right - fr.Left, fh = fr.Bottom - fr.Top;
    if (fw <= 0 || fh <= 0) throw new Exception("That window has no size on screen.");
    // covering windows before and after the copy: one that moved or closed meanwhile is blacked out where it was too
    var covers = Covers(h, fr, self);
    var bmp = new Bitmap(fw, fh, PixelFormat.Format32bppRgb);
    using (var g = Graphics.FromImage(bmp)) {
      g.CopyFromScreen(fr.Left, fr.Top, 0, 0, new Size(fw, fh));
      covers.AddRange(Covers(h, fr, self));
      foreach (var c in covers) g.FillRectangle(Brushes.Black, c);
    }
    return bmp;
  }
  /** Crop to the region (window-relative; empty = all), fit the long side to max, JPEG 75, base64. */
  public static string[] Encode(Bitmap src, int rx, int ry, int rw, int rh, int max) {
    var all = new Rectangle(0, 0, src.Width, src.Height);
    var area = rw > 0 && rh > 0 ? Rectangle.Intersect(new Rectangle(rx, ry, rw, rh), all) : all;
    if (area.Width <= 0 || area.Height <= 0) throw new Exception("That area is outside the window.");
    double s = Math.Min(1.0, (double)max / Math.Max(area.Width, area.Height));
    int ow = s >= 1 ? area.Width : Math.Max(1, (int)Math.Round(area.Width * s, MidpointRounding.AwayFromZero));
    int oh = s >= 1 ? area.Height : Math.Max(1, (int)Math.Round(area.Height * s, MidpointRounding.AwayFromZero));
    using (var outBmp = new Bitmap(ow, oh, PixelFormat.Format24bppRgb))
    using (var ms = new MemoryStream()) {
      using (var g = Graphics.FromImage(outBmp))
      using (var wrap = new ImageAttributes()) {
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.CompositingQuality = CompositingQuality.HighQuality;
        wrap.SetWrapMode(WrapMode.TileFlipXY); // no dark fringe at the edges
        g.DrawImage(src, new Rectangle(0, 0, ow, oh), area.X, area.Y, area.Width, area.Height, GraphicsUnit.Pixel, wrap);
      }
      ImageCodecInfo jpeg = null;
      foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) jpeg = c;
      var ep = new EncoderParameters(1);
      ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 75L);
      outBmp.Save(ms, jpeg, ep);
      return new string[] { Convert.ToBase64String(ms.ToArray()), ow.ToString(), oh.ToString() };
    }
  }
}
"@
# per-monitor v2: window rects, UI Automation and pointer input all in physical pixels on every monitor
$aware = $false
try { $aware = [ClowderWin]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
if (-not $aware) { [void][ClowderWin]::SetProcessDPIAware() }
$selfPid = [int]$args[0]
$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$TRUE_ = [System.Windows.Automation.Condition]::TrueCondition
$cache = @{}
$cacheWin = 0
# the window the agent last focused or read: keys only ever go to it
$target = 0
function Send($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 5)); [Console]::Out.Flush() }
function PidOf($h) { $p = [uint32]0; [void][ClowderWin]::GetWindowThreadProcessId([IntPtr]$h, [ref]$p); return [int]$p }
function IsFront($h) { return [int64][ClowderWin]::GetForegroundWindow() -eq [int64]$h }
# Windows only lets the app in front hand over focus; join its input queue for a
# moment so the request is honoured, then check that it actually worked
function BringFront($h) {
  $hw = [IntPtr][int64]$h
  if (-not [ClowderWin]::IsWindow($hw)) { throw "That window is closed. List the windows again (computer_windows)." }
  if ([ClowderWin]::IsIconic($hw)) { [void][ClowderWin]::ShowWindow($hw, 9) }
  if (IsFront $h) { return $true }
  $p = [uint32]0
  $fg = [ClowderWin]::GetWindowThreadProcessId([ClowderWin]::GetForegroundWindow(), [ref]$p)
  $me = [ClowderWin]::GetCurrentThreadId()
  $joined = $false
  if ($fg -and $fg -ne $me) { $joined = [ClowderWin]::AttachThreadInput($me, $fg, $true) }
  try {
    [void][ClowderWin]::BringWindowToTop($hw)
    [void][ClowderWin]::SetForegroundWindow($hw)
  } finally {
    if ($joined) { [void][ClowderWin]::AttachThreadInput($me, $fg, $false) }
  }
  for ($t = 0; $t -lt 8 -and -not (IsFront $h); $t++) { Start-Sleep -Milliseconds 50 }
  return (IsFront $h)
}
function TitleOf($h) { try { return [string]$AE::FromHandle([IntPtr][int64]$h).Current.Name } catch { return 'that window' } }
# A numbered control must still be what computer_read listed: gone or renamed means the window changed
# under the agent, and acting would hit something else (e.g. a "Save" that is now "Delete all").
function Shown($k) { $t, $n = $k -split '\|', 2; if ($n) { return "$t '$n'" } else { return $t } }
function Recheck($i, $e, $did) {
  $now = $null
  try {
    $c = $e.Current
    # a control taken out of the window can still answer: no parent or no area on screen means it's gone
    $r = $c.BoundingRectangle
    $parent = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($e)
    if ($parent -and -not $r.IsEmpty -and $r.Width -gt 0) { $now = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '') + '|' + [string]$c.Name }
  } catch {}
  if ($null -eq $now) { throw "Control [$i] is gone since the last read: the window changed. Nothing was $did. Read the window again (computer_read) and pick from the new list." }
  $was = $script:seen[[int]$i]
  if ($was -and $now -ne $was) { throw "Control [$i] changed since the last read: it was $(Shown $was), now it's $(Shown $now). Nothing was $did. Read the window again (computer_read) and check it's still the one you want." }
}
# Windows' media controls (what the keyboard's play/pause key uses), loaded the first time they're needed
$media = $null
function Await($op, $type) {
  $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(5000)) { throw "Windows' media controls didn't answer." }
  return $task.Result
}
function Sessions() {
  if ($null -eq $script:media) {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*1' })[0]
    $script:mediaProps = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
    $type = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
    $script:media = Await ($type::RequestAsync()) $type
  }
  foreach ($s in $script:media.GetSessions()) {
    $p = $null
    try { $p = Await ($s.TryGetMediaPropertiesAsync()) $script:mediaProps } catch {}
    @{ session = $s; app = [string]$s.SourceAppUserModelId; title = [string]$p.Title; artist = [string]$p.Artist; status = [string]$s.GetPlaybackInfo().PlaybackStatus }
  }
}
function Guard($h) { if ((PidOf $h) -eq $selfPid) { throw "That's Clowder's own window; agents can't use it." } }
# a point the pointer acts at must not be on one of Clowder's windows
function Aim($p) { if ((PidOf ([ClowderWin]::GetAncestor([ClowderWin]::At([int]$p.x, [int]$p.y), 3))) -eq $selfPid) { throw "That point is on Clowder's own window; agents can't use it. Nothing was done." } }
function Cut($s) { $s = [string]$s; if ($s.Length -gt 100) { return $s.Substring(0, 100) } else { return $s } }
# The window's controls, numbered: computer_read lists them and a capture with boxes draws them, from the same
# walk, so control [N] and box N are the same control. Refills the cache computer_click and computer_type use.
function Walk($h, $values, $boxes) {
  $win = $AE::FromHandle([IntPtr][int64]$h)
  $script:cache = @{}
  $script:seen = @{}
  $script:cacheWin = [int64]$h
  $script:target = [int64]$h
  $items = @()
  $i = 0
  $keep = @('Button','Edit','CheckBox','RadioButton','ComboBox','ListItem','MenuItem','TabItem','Hyperlink','TreeItem','Document','Text','DataItem','SplitButton','Slider')
  foreach ($e in $win.FindAll($TS::Descendants, $TRUE_)) {
    if ($i -ge 220) { break }
    $c = $e.Current
    if ($c.IsOffscreen) { continue }
    $type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    if ($keep -notcontains $type) { continue }
    $name = [string]$c.Name
    if (-not $name -and $type -eq 'Text') { continue }
    $value = ''
    if ($values) { try { $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $value = [string]$vp.Current.Value } catch {} }
    $i++
    $script:cache[$i] = $e
    $script:seen[$i] = "$type|$name"
    $box = $null
    if ($boxes) { $r = $c.BoundingRectangle }
    if ($boxes -and -not $r.IsEmpty -and -not [double]::IsInfinity($r.X)) { $box = @{ x = [int][math]::Round($r.X); y = [int][math]::Round($r.Y); w = [int][math]::Round($r.Width); h = [int][math]::Round($r.Height) } }
    $items += [pscustomobject]@{ i = $i; type = $type; name = (Cut $name); value = (Cut $value); box = $box }
  }
  return [pscustomobject]@{ title = $win.Current.Name; items = @($items) }
}
function RectOf($r) { return [ordered]@{ x = $r.Left; y = $r.Top; w = $r.Right - $r.Left; h = $r.Bottom - $r.Top } }
function GuardForeground() { if ((PidOf ([ClowderWin]::GetForegroundWindow())) -eq $selfPid) { throw "Clowder is in front. Focus the window you want first (computer_focus)." } }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    switch ($req.op) {
      'windows' {
        $out = @()
        foreach ($w in $AE::RootElement.FindAll($TS::Children, $TRUE_)) {
          $c = $w.Current
          if (-not $c.Name -or $c.ProcessId -eq $selfPid) { continue }
          $proc = ''
          try { $proc = (Get-Process -Id $c.ProcessId).ProcessName } catch {}
          $out += [ordered]@{ handle = [int64]$c.NativeWindowHandle; title = $c.Name; app = $proc }
        }
        Send @{ id = $req.id; ok = $true; windows = @($out) }
      }
      'apps' {
        $list = @(Get-StartApps | ForEach-Object { [ordered]@{ name = [string]$_.Name; id = [string]$_.AppID } })
        Send @{ id = $req.id; ok = $true; apps = $list }
      }
      'launch' {
        # an id from 'apps' only: the Start menu's own entry, with no arguments
        if (-not (Get-StartApps | Where-Object { $_.AppID -ceq [string]$req.app })) { throw "That app isn't in the Start menu. Nothing was opened." }
        Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"shell:AppsFolder\' + [string]$req.app + '"')
        Send @{ id = $req.id; ok = $true }
      }
      'media' {
        $list = @(Sessions | ForEach-Object { [ordered]@{ app = $_.app; title = $_.title; artist = $_.artist; status = $_.status } })
        Send @{ id = $req.id; ok = $true; media = $list }
      }
      'media-do' {
        $one = Sessions | Where-Object { $_.app -ceq $req.app -and $_.title -ceq $req.title } | Select-Object -First 1
        if (-not $one) { throw "That's no longer playing. Nothing was changed." }
        $done = if ($req.action -eq 'pause') { Await ($one.session.TryPauseAsync()) ([bool]) } else { Await ($one.session.TryPlayAsync()) ([bool]) }
        Send @{ id = $req.id; ok = $true; accepted = [bool]$done }
      }
      'alive' {
        Send @{ id = $req.id; ok = $true; open = [bool][ClowderWin]::IsWindow([IntPtr][int64]$req.handle); title = (TitleOf $req.handle) }
      }
      'read' {
        Guard $req.handle
        $walk = Walk $req.handle $true $false
        $items = @($walk.items | ForEach-Object { [ordered]@{ i = $_.i; type = $_.type; name = $_.name; value = $_.value } })
        Send @{ id = $req.id; ok = $true; title = $walk.title; items = $items }
      }
      'capture' {
        Guard $req.handle
        $hw = [IntPtr][int64]$req.handle
        if (-not [ClowderWin]::IsWindow($hw)) { throw "That window is closed. List the windows again (computer_windows)." }
        if ([ClowderWin]::IsIconic($hw)) { [void](BringFront $req.handle); Start-Sleep -Milliseconds 200 }
        $max = 1280
        if ($req.max) { $max = [int]$req.max }
        $bmp = [ClowderWin]::Printed($hw)
        if ($null -eq $bmp) {
          # some windows (games, video, some browsers) draw nothing when asked: take the screen instead,
          # with the window in front and anything still over it blacked out
          [void](BringFront $req.handle)
          Start-Sleep -Milliseconds 150
          $bmp = [ClowderWin]::FromScreen($hw, $selfPid)
        }
        $fr = [ClowderWin]::Frame($hw)
        $rg = $req.region
        try {
          if ($rg) { $enc = [ClowderWin]::Encode($bmp, [int]$rg.x, [int]$rg.y, [int]$rg.w, [int]$rg.h, $max) }
          else { $enc = [ClowderWin]::Encode($bmp, 0, 0, 0, 0, $max) }
        } finally { $bmp.Dispose() }
        $marks = @()
        if ($req.marks) {
          # every numbered control comes back, so each number stays usable; rect null: nothing on screen to box
          $walk = Walk $req.handle $false $true
          $marks = @($walk.items | ForEach-Object {
            $rc = $null
            if ($_.box) { $rc = [ordered]@{ x = $_.box.x - $fr.Left; y = $_.box.y - $fr.Top; w = $_.box.w; h = $_.box.h } }
            [ordered]@{ i = $_.i; name = $_.name; type = $_.type; rect = $rc }
          })
        }
        Send @{ id = $req.id; ok = $true; data = $enc[0]; width = [int]$enc[1]; height = [int]$enc[2]; rect = (RectOf $fr); marks = $marks }
      }
      'rect' {
        $hw = [IntPtr][int64]$req.handle
        $r = $null
        if ([ClowderWin]::IsWindow($hw) -and -not [ClowderWin]::IsIconic($hw)) { $r = RectOf ([ClowderWin]::Frame($hw)) }
        Send @{ id = $req.id; ok = $true; rect = $r }
      }
      'hit' {
        $x = [int]$req.at.x
        $y = [int]$req.at.y
        $h = [ClowderWin]::At($x, $y)
        $root = [ClowderWin]::GetAncestor($h, 3)
        $top = [ClowderWin]::GetAncestor($h, 2)
        $p = PidOf $h
        $name = ''
        $type = ''
        try {
          $el = $AE::FromPoint((New-Object System.Windows.Point($x, $y)))
          $name = Cut $el.Current.Name
          $type = $el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        } catch {}
        $own = ($p -eq $selfPid) -or ((PidOf $root) -eq $selfPid)
        Send @{ id = $req.id; ok = $true; handle = [int64]$h; top = [int64]$top; root = [int64]$root; pid = $p; own = [bool]$own; name = $name; type = $type }
      }
      'pointer' {
        switch ([string]$req.kind) {
          'click' { Aim $req.at; [ClowderWin]::Click([int]$req.at.x, [int]$req.at.y, [string]$req.button, [int]$req.count) }
          'move' { [ClowderWin]::Mouse(0, [int]$req.at.x, [int]$req.at.y, 0) }
          'drag' {
            $pts = @($req.path)
            if ($pts.Count -lt 2) { throw "A drag needs at least two points. Nothing was done." }
            foreach ($p in $pts) { Aim $p }
            [ClowderWin]::Drag([int[]]@($pts | ForEach-Object { [int]$_.x }), [int[]]@($pts | ForEach-Object { [int]$_.y }))
          }
          'scroll' { Aim $req.at; [ClowderWin]::Scroll([int]$req.at.x, [int]$req.at.y, [int]$req.dx, [int]$req.dy) }
          default { throw "unknown pointer action" }
        }
        Send @{ id = $req.id; ok = $true }
      }
      'focus' {
        Guard $req.handle
        $script:target = [int64]$req.handle
        if (-not (BringFront $req.handle)) { throw "Windows didn't let Clowder bring '$(TitleOf $req.handle)' to the front. Ask the user to click on that window once, then try again. Clicking controls still works without it." }
        Send @{ id = $req.id; ok = $true; title = (TitleOf $req.handle) }
      }
      'click' {
        $e = $script:cache[[int]$req.index]
        if ($null -eq $e) { throw "There's no control [$($req.index)]. Read the window again to get fresh numbers." }
        Guard $script:cacheWin
        Recheck $req.index $e 'clicked'
        $what = ''
        try { $what = ($e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') + ' "' + [string]$e.Current.Name + '"' } catch {}
        $done = $false
        try { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $done = $true } catch {}
        if (-not $done) {
          try { $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); $done = $true } catch {}
        }
        if (-not $done) {
          [void][ClowderWin]::SetForegroundWindow([IntPtr]$script:cacheWin)
          $r = $e.Current.BoundingRectangle
          [ClowderWin]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2), 'left', 1)
        }
        Start-Sleep -Milliseconds 250
        Send @{ id = $req.id; ok = $true; what = $what }
      }
      'crect' {
        # where a numbered control is, for the follow-along ring; nothing is done to it
        $e = $script:cache[[int]$req.index]
        if ($null -eq $e) { throw "There's no control [$($req.index)]." }
        $r = $e.Current.BoundingRectangle
        if ($r.IsEmpty -or $r.Width -le 0) { throw "That control has no place on screen." }
        Send @{ id = $req.id; ok = $true; rect = (RectOf $r) }
      }
      'type' {
        $e = $null
        if ($req.index) {
          $e = $script:cache[[int]$req.index]
          if ($null -eq $e) { throw "There's no control [$($req.index)]. Read the window again." }
          Recheck $req.index $e 'typed'
          $script:target = $script:cacheWin
        }
        if (-not $script:target) { throw "Pick the window first: read it (computer_read) or focus it (computer_focus). Nothing was typed." }
        Guard $script:target
        # keys go to whatever window is in front, so make sure that's the agent's window
        if (-not (BringFront $script:target)) { throw "'$(TitleOf $script:target)' isn't in front and Windows didn't let Clowder bring it forward, so nothing was typed. Ask the user to click on that window once, or use computer_click instead." }
        if ($e) { $e.SetFocus(); Start-Sleep -Milliseconds 120 }
        GuardForeground
        if (-not (IsFront $script:target)) { throw "Another window came to the front, so nothing was typed. Try again." }
        [System.Windows.Forms.SendKeys]::SendWait([string]$req.keys)
        Send @{ id = $req.id; ok = $true; into = (TitleOf $script:target) }
      }
      'forget' {
        # the user used the computer: old control numbers may point at the wrong thing
        $script:cache = @{}
        $script:seen = @{}
        Send @{ id = $req.id; ok = $true }
      }
      default { throw "unknown op" }
    }
  } catch {
    $rid = 0
    if ($req) { $rid = $req.id }
    Send @{ id = $rid; ok = $false; error = $_.Exception.Message }
  }
}
`;

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

let dir = "";
let proc: ChildProcessWithoutNullStreams | null = null;
let buffer = "";
let seq = 0;
const pending = new Map<number, Pending>();

export function initComputer(userData: string): void {
  dir = userData;
}

export function computerSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" || platform === "darwin";
}

const mac = () => process.platform === "darwin";

/** The Swift helper's file: bundled when packaged, the local build in development. */
function macHelper(): string {
  return macHelperPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appRoot: app.getAppPath() });
}

function start(): ChildProcessWithoutNullStreams {
  if (proc && !proc.killed && proc.exitCode === null) return proc;
  if (mac()) {
    proc = spawn(macHelper(), ["serve", String(process.pid)]);
    logHelperStderr(proc, "[mac-helper]");
  } else {
    const file = path.join(dir || process.cwd(), "computer-use.ps1");
    // UTF-8 with BOM so Windows PowerShell 5 reads the script's text correctly
    fs.writeFileSync(file, `\ufeff${SCRIPT}`, "utf8");
    const ps = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    proc = spawn(ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, String(process.pid)], { windowsHide: true });
  }
  buffer = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("{")) continue;
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        const p = pending.get(Number(msg.id));
        if (!p) continue;
        pending.delete(Number(msg.id));
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg);
        else p.reject(new Error(String(msg.error ?? "The action failed.")));
      } catch {
        /* a stray line */
      }
    }
  });
  const child = proc;
  const ended = () => {
    // a late error or exit of an old Mac helper mustn't clear a newer one
    if (mac() && proc !== child) return;
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error("The computer-use helper stopped."));
    }
    pending.clear();
    proc = null;
    // a new helper starts with no window chosen and nothing read
    target = lastRead = 0;
    controls.clear();
    controlNames.clear();
  };
  proc.on("exit", ended);
  // the Mac helper failing to start (e.g. not executable) gives "error" and no "exit": fail what's waiting
  if (mac()) {
    proc.on("error", ended);
    proc.stdin.on("error", () => undefined);
  }
  return proc;
}

/** macOS has been asked to show its Accessibility prompt this session. */
let trustAsked = false;

type SendFn = (op: string, args: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>;
/** Checks replace the helper with this; null puts the real one back. */
let testSend: SendFn | null = null;
export function setComputerSendForTests(fn: SendFn | null): void {
  testSend = fn;
}

function call(op: string, args: Record<string, unknown> = {}, timeoutMs = 25_000): Promise<Record<string, unknown>> {
  if (testSend) return testSend(op, args, timeoutMs);
  if (!computerSupported()) return Promise.reject(new Error("Using this computer's windows is only available on Windows and macOS."));
  if (mac()) {
    if (!fs.existsSync(macHelper())) return Promise.reject(new Error(MAC_HELPER_MISSING));
    return send(op, args, timeoutMs).catch((e: unknown) => {
      // the first time Accessibility is missing, let macOS show its own prompt
      if (!trustAsked && e instanceof Error && e.message.startsWith(MAC_NO_ACCESS)) {
        trustAsked = true;
        void accessTrust(true).catch(() => undefined);
      }
      throw e;
    });
  }
  return send(op, args, timeoutMs);
}

function send(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  const p = start();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("The window took too long to answer."));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    p.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
  });
}

/** Whether this Mac lets Clowder use other apps' windows, watch input and see windows (Screen Recording); Windows needs no permission. */
export async function accessTrust(prompt = false): Promise<{ accessibility: boolean; inputMonitoring: boolean; screenRecording: boolean }> {
  if (!mac()) return { accessibility: true, inputMonitoring: true, screenRecording: true };
  const res = await call("trust", { prompt, input: MAC_NEEDS_INPUT_MONITORING });
  return { accessibility: res.accessibility === true, inputMonitoring: res.inputMonitoring === true, screenRecording: res.screenRecording === true };
}

/** Titles by handle, so an approval card can name the window instead of showing a number. */
const titles = new Map<number, string>();
/** The window keys go to (the last one read, focused, opened or typed into), as the helper has it. */
let target = 0;
/** The window the numbered controls belong to. */
let lastRead = 0;

async function windows(): Promise<Win[]> {
  const res = await call("windows");
  const list = (res.windows as Win[]) ?? [];
  titles.clear();
  for (const w of list) titles.set(w.handle, w.title);
  return list;
}

/** The title of this window, or of the one the next keys go to; with a control, of the window that control is in. */
export function windowTitle(handle?: number): string | undefined {
  return titles.get(handle ?? target) || undefined;
}

export function controlWindow(): number {
  return lastRead;
}

/** The window the next keys and typing go to. */
export function keyTarget(): number {
  return target;
}

export async function listWindows(): Promise<string> {
  const list = await windows();
  if (!list.length) return "No other windows are open.";
  return `Open windows (use the handle number):\n${list.map((w) => `- ${w.handle}: ${w.title}${w.app ? ` (${w.app})` : ""}`).join("\n")}`;
}

/** Names of the numbered controls from the last read, so an approval card can say what a click hits. */
const controlNames = new Map<number, string>();

/** Every numbered control from the last read. */
const controls = new Set<number>();

/** What the next step would act on, for a check before the user is asked about it. */
export function screenNow(): ScreenNow {
  return {
    target,
    controls,
    open: async (handle) => Number.isSafeInteger(handle) && handle > 0 && (await call("alive", { handle })).open === true,
    title: async () => String((await call("alive", { handle: target })).title ?? ""),
    // no media controls on a Mac: a play/pause key isn't caught there
    media: mac() ? undefined : media,
  };
}

/** The name of control [index] from the last computer_read, if it had one. */
export function controlName(index: number): string | undefined {
  return controlNames.get(index) || undefined;
}

export async function readWindow(handle: number): Promise<string> {
  const res = await call("read", { handle }, 40_000);
  const items = (res.items as { i: number; type: string; name: string; value: string }[]) ?? [];
  controlNames.clear();
  controls.clear();
  for (const it of items) controls.add(it.i);
  for (const it of items) if (it.name) controlNames.set(it.i, it.name);
  target = lastRead = handle;
  titles.set(handle, String(res.title ?? ""));
  const lines = items.map((it) => `[${it.i}] ${it.type}${it.name ? ` "${it.name}"` : ""}${it.value ? ` = "${it.value}"` : ""}`);
  noteRead(handle, String(res.title ?? ""), lines); // what the voice risk judge may see
  return `${String(res.title ?? "")}\n\n${lines.length ? lines.join("\n") : "No readable controls found (some apps don't expose them)."}`;
}

/** A numbered control in a picture: `rect` relative to the window, physical px. Its number is its control number. */
export type Mark = { i: number; name: string; type: string; rect: Rect };

/**
 * A picture of one window: base64 JPEG (quality 75), its long side at most `max`. `rect` is the window on screen
 * (physical px), also when `region` (window-relative physical px) zooms into part of it. With `marks`, the controls
 * are walked as computer_read does and their numbers replace the last read's, so box N is control [N].
 */
export async function captureWindow(
  handle: number,
  o: { max?: number; region?: Rect; marks?: boolean } = {},
): Promise<{ data: string; width: number; height: number; rect: Rect; marks: Mark[] }> {
  const args: Record<string, unknown> = { handle, max: o.max ?? 1280 };
  if (o.region) args.region = o.region;
  if (o.marks) args.marks = true;
  const res = await call("capture", args, 40_000);
  // every control the walk numbered comes back; one with no area on screen has rect null and gets no box
  const walked = Array.isArray(res.marks) ? (res.marks as Record<string, unknown>[]) : null;
  if (
    typeof res.data !== "string" ||
    !res.data ||
    !isCount(res.width) ||
    !isCount(res.height) ||
    !isRect(res.rect) ||
    !walked ||
    !walked.every((m) => m && Number.isSafeInteger(m.i) && (m.rect === null || isRect(m.rect)))
  )
    throw unexpected("capture");
  if (o.marks) {
    controlNames.clear();
    controls.clear();
    for (const m of walked) controls.add(m.i as number);
    for (const m of walked) if (m.name) controlNames.set(m.i as number, String(m.name));
    target = lastRead = handle;
  }
  const marks = walked
    .filter((m) => m.rect !== null)
    .map((m) => ({ i: m.i as number, name: String(m.name ?? ""), type: String(m.type ?? ""), rect: m.rect as Rect }));
  return { data: res.data, width: res.width as number, height: res.height as number, rect: res.rect as Rect, marks };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isCount = (v: unknown): v is number => isNum(v) && v > 0;
function isRect(v: unknown): v is Rect {
  const r = v as Record<string, unknown> | null;
  return typeof r === "object" && r !== null && isNum(r.x) && isNum(r.y) && isNum(r.w) && isNum(r.h);
}
const unexpected = (op: string) => new Error(`The computer-use helper gave an unexpected answer to ${op}. Try again.`);

/** Where the window is on screen (physical px); null when it's closed or minimised. */
export async function windowRect(handle: number): Promise<Rect | null> {
  const r = (await call("rect", { handle })).rect;
  if (r === null || r === undefined) return null;
  if (!isRect(r)) throw unexpected("rect");
  return r;
}

/**
 * What is at this screen point: its window (`handle`, on Windows maybe a child control's), the top-level window it is
 * in (`top`), that window's root owner (`root`) and process, and the control there.
 */
export async function hitTest(p: Pt): Promise<{ handle: number; top: number; root: number; pid: number; own: boolean; name?: string; type?: string }> {
  const res = await call("hit", { at: p });
  if (!isNum(res.handle) || !isNum(res.top) || !isNum(res.root) || !isNum(res.pid) || typeof res.own !== "boolean") throw unexpected("hit");
  return {
    handle: res.handle,
    top: res.top,
    root: res.root,
    pid: res.pid,
    own: res.own,
    ...(res.name ? { name: String(res.name) } : {}),
    ...(res.type ? { type: String(res.type) } : {}),
  };
}

export type PointerAction =
  | { kind: "click"; at: Pt; button: "left" | "right" | "middle"; count: 1 | 2 | 3 }
  | { kind: "move"; at: Pt }
  | { kind: "drag"; path: Pt[] }
  | { kind: "scroll"; at: Pt; dx: number; dy: number };

/** Mouse input at screen points (physical px), tagged as the agent's. Scroll `dx`/`dy` in notches; dy > 0 is down, dx > 0 right. */
export async function pointer(o: PointerAction): Promise<void> {
  await call("pointer", { ...o });
}

const OPEN_WAIT_MS = 12_000;
/** how long a window without the app's name is waited past, in case a better one comes */
const OPEN_SETTLE_MS = 4_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Names of the Start-menu apps, for the voice word list; empty when they can't be read. */
export async function startAppNames(): Promise<string[]> {
  if (!computerSupported()) return [];
  try {
    return ((await call("apps")).apps as StartApp[]).map((a) => String(a.name ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

/** the window computer_open opened last */
let opened = 0;
export function openedWindow(): number {
  return opened;
}

/** Start an app from the Start menu, wait for its new window and read it. */
export async function openApp(asked: string, signal?: AbortSignal): Promise<string> {
  const app = pickApp((await call("apps")).apps as StartApp[], asked);
  const before = await windows();
  await call("launch", { app: app.id });
  const started = Date.now();
  let win: Win | null = null;
  while (!win && Date.now() - started < OPEN_WAIT_MS) {
    await sleep(300);
    if (signal?.aborted) return `Started ${app.name}, then the run was stopped. Nothing else was done.`;
    win = pickOpened(before, await windows(), app.name, Date.now() - started > OPEN_SETTLE_MS);
  }
  if (!win)
    return `Started ${app.name}, but no new window appeared. It may have brought up a window that was already open, or still be loading: list the windows (computer_windows). If only an older window is there, it can hold the user's own work: don't type into it unless they asked for that.`;
  if (takeoverPaused()) return `Opened ${app.name}: window ${win.handle} "${win.title}". The user started using the computer, so it wasn't brought to the front. Read it (computer_read) before you act.`;
  // a splash screen can be gone by now, and Windows may keep another window in front: typing brings it forward again
  await call("focus", { handle: win.handle }).catch(() => undefined);
  let shown = await readWindow(win.handle);
  let fresh = "";
  // Notepad brings back the notes from last time: start an empty one, so nothing is added to the user's own
  // with its button, which works even when Windows won't bring Notepad to the front; Ctrl+N needs it in front
  if (/WindowsNotepad/i.test(app.id) && holdsText(shown)) {
    const button = newTabButton(shown);
    const started = await actingOnScreen(button ? "pointer" : "keys", () => (button ? call("click", { index: button }) : call("type", { keys: "^n" }))).then(
      () => true,
      () => false,
    );
    if (started) await sleep(300);
    shown = await readWindow(win.handle);
    fresh = holdsText(shown)
      ? " It shows a note that was already there, and an empty one couldn't be started: don't type into it. Read it, and press its \"Add New Tab\" button if it has one."
      : " It had an older note open, so an empty one was started.";
  }
  opened = win.handle;
  return `Opened ${app.name} in a new window, ${win.handle}.${fresh} computer_type and computer_key now go to it.\n\n${shown}`;
}

/** Whether the document or text box in this reading has something in it. */
function holdsText(reading: string): boolean {
  return /^\[\d+\] (Document|Edit)\b.* = "/m.test(reading);
}

export async function focusWindow(handle: number): Promise<string> {
  target = handle;
  noteSpoiled(handle);
  const res = await call("focus", { handle });
  if (res.title) titles.set(handle, String(res.title));
  return `Brought window ${handle} to the front.`;
}

/**
 * Follow along (followAlong.ts): shows the ring on the target and waits; false when the user took over meanwhile.
 * Wired in index.ts; none in checks.
 */
type BeforeAct = (target: Rect | null) => Promise<boolean>;
let beforeAct: BeforeAct | null = null;
export function setBeforeAct(fn: BeforeAct | null): void {
  beforeAct = fn;
}

/** Where a numbered control from the last read is on screen (physical px); null when unknown (e.g. on a Mac). */
export async function controlRect(index: number): Promise<Rect | null> {
  try {
    const res = await call("crect", { index }, 3_000);
    return isRect(res.rect) ? res.rect : null;
  } catch {
    return null;
  }
}

/** Show the follow-along ring on control [index] first; false when the user started using the computer meanwhile. */
async function followFirst(index: number | undefined): Promise<boolean> {
  if (!beforeAct || !index) return true;
  return beforeAct(await controlRect(index));
}

const TOOK_OVER = "the user started using the computer just before it. Read the window again before you act.";

export async function clickControl(index: number): Promise<string> {
  if (!(await followFirst(index))) return `Didn't click [${index}]: ${TOOK_OVER}`;
  noteSpoiled(lastRead);
  const res = await call("click", { index });
  const what = String(res.what ?? "").trim();
  return `Clicked [${index}]${what ? ` ${what}` : ""}. The numbers can change after a click: read the window again before the next one.`;
}

/** SendKeys treats + ^ % ~ ( ) { } [ ] as commands; wrap them so they type literally. */
export function sendKeysLiteral(text: string): string {
  return text.replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`).replace(/\r?\n/g, "{ENTER}");
}

const KEY_NAMES: Record<string, string> = {
  enter: "{ENTER}",
  return: "{ENTER}",
  tab: "{TAB}",
  esc: "{ESC}",
  escape: "{ESC}",
  backspace: "{BACKSPACE}",
  delete: "{DELETE}",
  del: "{DELETE}",
  up: "{UP}",
  down: "{DOWN}",
  left: "{LEFT}",
  right: "{RIGHT}",
  home: "{HOME}",
  end: "{END}",
  pageup: "{PGUP}",
  pagedown: "{PGDN}",
  space: " ",
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, `{F${i + 1}}`])),
};

/** "ctrl+s", "alt+f4", "enter" → SendKeys syntax. */
export function keyCombo(combo: string): string {
  const parts = combo.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  let prefix = "";
  let key = "";
  for (const part of parts) {
    if (part === "ctrl" || part === "control") prefix += "^";
    else if (part === "shift") prefix += "+";
    else if (part === "alt") prefix += "%";
    else key = KEY_NAMES[part] ?? (part.length === 1 ? sendKeysLiteral(part) : "");
  }
  if (!key) throw new Error(`Unknown key "${combo}". Use names like enter, tab, esc, ctrl+s, alt+tab, f5.`);
  return prefix + key;
}

/** Long text goes in pieces, so the user taking over stops it partway instead of typing into whatever they clicked. */
const TYPE_CHUNK = 24;

/** Split text for typing without cutting a surrogate pair or a CRLF in two. */
export function typingChunks(text: string, size = TYPE_CHUNK): string[] {
  const chars = Array.from(text.replace(/\r\n/g, "\n"));
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(""));
  return out.length ? out : [""];
}

/**
 * Keys only go to the window the agent last focused or read, brought to the front and checked first.
 * A stopped run (Stop, or Esc pressed twice) types nothing more.
 */
export async function typeText(text: string, index?: number, signal?: AbortSignal): Promise<string> {
  const chunks = typingChunks(text);
  let into = "the window";
  let typed = 0;
  // typing that stops partway leaves the window in a state nobody read: the risk judge won't trust the old read
  const window = index ? lastRead : target;
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) {
      noteSpoiled(window);
      return `Stopped after ${typed} of ${Array.from(text).length} characters because the run was stopped. Nothing more was typed.`;
    }
    if (i > 0 && takeoverPaused()) {
      noteSpoiled(window);
      const rest = chunks.slice(i).join("");
      return `Stopped after ${typed} of ${Array.from(text).length} characters because the user started using the computer. The rest wasn't typed: "${rest.slice(0, 300)}${rest.length > 300 ? "…" : ""}". Read the window again before typing the rest.`;
    }
    if (i === 0 && index && !(await followFirst(index))) return `Didn't type into [${index}]: ${TOOK_OVER}`;
    // only the first piece goes into the numbered control; the rest follows the caret
    const piece = mac() ? { text: chunks[i]! } : { keys: sendKeysLiteral(chunks[i]!) };
    const res = await call("type", { ...piece, index: i === 0 ? index : undefined }).catch((e: unknown) => {
      noteSpoiled(window);
      throw e;
    });
    into = String(res.into ?? into);
    if (i === 0 && index) target = lastRead;
    if (res.into) titles.set(target, into);
    typed += Array.from(chunks[i]!).length;
  }
  const name = index ? controlNames.get(index) : undefined;
  noteTyped(index ? lastRead : target, text, index ? `[${index}]${name ? ` "${name}"` : ""}` : undefined);
  return `Typed ${text.length} characters into ${index ? `[${index}] in ` : ""}"${into}". Read the window to check the result.`;
}

/** Drop the numbered controls from the last read, if the helper is running. */
export function forgetControls(): void {
  noteSpoiled();
  controlNames.clear();
  controls.clear();
  if (!proc || proc.exitCode !== null) return;
  void call("forget").catch(() => undefined);
}

export async function pressKey(combo: string): Promise<string> {
  const into = target;
  const res = await call("type", mac() ? { key: macKeyCombo(combo) } : { keys: keyCombo(combo) }).finally(() => noteSpoiled(into));
  return `Pressed ${combo} in "${String(res.into ?? "the window")}". That only says the key was sent: read the window to see what it did before you tell the user it's done.`;
}

async function media(): Promise<Media[]> {
  return ((await call("media")).media as Media[]) ?? [];
}

/** Pause or play a video or music, and report what Windows says happened; no action: what there is. */
export async function controlMedia(action: MediaAction | "list", which?: string): Promise<string> {
  const all = await media();
  if (action === "list") return mediaList(all);
  const m = pickMedia(all, action, which);
  await call("media-do", { app: m.app, title: m.title, action });
  // a browser takes a moment to say it has changed
  let after = "";
  for (let i = 0; i < 8; i++) {
    await sleep(250);
    after = (await media()).find((x) => x.app === m.app && x.title === m.title)?.status ?? "";
    if ((after === "Playing") === (action === "play") && after) break;
  }
  return mediaResult(m, action, after);
}

export function stopComputer(): void {
  if (proc && proc.exitCode === null) proc.kill();
  proc = null;
}
