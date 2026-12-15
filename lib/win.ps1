# dsh-window-size — Win32 window-bounds helper
#
# Why this exists
# ----------------
# The DSH desktop shell creates its main BrowserWindow with hard-coded
# `width:1280, height:820` and never persists bounds (main.js createWindow).
# Electron deliberately ignores `window.resizeTo()/moveTo()` for a window it
# created itself, so a renderer-only plugin can *read* a size but never restore
# one. What DOES work is the Win32 side: GetWindowRect / SetWindowPos on the
# top-level HWND of the main process. This script is that bridge.
#
# Modes
# -----
#   apply  one-shot: move/resize the window to the saved bounds, then exit
#   watch  long-lived: apply once, then poll and persist every change
#   save   one-shot: persist the window's current bounds (no move)
#
# Called by lib/index.js through powershell.exe, detached, window hidden.

param(
  [ValidateSet('apply', 'watch', 'save')][string]$Mode = 'apply',
  [string]$StateFile = '',
  [string]$LogFile = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# ── logging ────────────────────────────────────────────────────────────────
function Write-Log([string]$message) {
  if (-not $LogFile) { return }
  try {
    $line = '{0} [{1}] {2}' -f (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss.fff'), $Mode, $message
    Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
  } catch { }
}

# ── Win32 ──────────────────────────────────────────────────────────────────
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class DshWin
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    public static IntPtr[] VisibleWindows()
    {
        List<IntPtr> found = new List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr p)
        {
            try { if (IsWindowVisible(h)) found.Add(h); } catch { }
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    public static string Title(IntPtr h)
    {
        int len = GetWindowTextLength(h);
        if (len <= 0) { return ""; }
        StringBuilder sb = new StringBuilder(len + 2);
        GetWindowText(h, sb, sb.Capacity);
        return sb.ToString();
    }

    public static bool Rect(IntPtr h, out int x, out int y, out int w, out int hh)
    {
        x = y = w = hh = 0;
        RECT r;
        if (!GetWindowRect(h, out r)) { return false; }
        x = r.Left; y = r.Top; w = r.Right - r.Left; hh = r.Bottom - r.Top;
        return true;
    }

    public static bool Place(IntPtr h, int x, int y, int w, int hh)
    {
        const uint NOZORDER = 0x0004, NOACTIVATE = 0x0010;
        return SetWindowPos(h, IntPtr.Zero, x, y, w, hh, NOZORDER | NOACTIVATE);
    }
}
'@

# ── bounds validation (mirrors lib/index.js) ───────────────────────────────
$MinW = 400; $MinH = 300; $MaxW = 3840; $MaxH = 2160

function Clamp([double]$v, [double]$lo, [double]$hi) {
  if ($v -lt $lo) { return $lo }
  if ($v -gt $hi) { return $hi }
  return $v
}

function Read-State {
  if (-not $StateFile) { return $null }
  try {
    if (-not (Test-Path -LiteralPath $StateFile)) { return $null }
    $raw = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8
    if (-not $raw) { return $null }
    $o = $raw | ConvertFrom-Json
    if ($null -eq $o) { return $null }
    if ($o.maximized -eq $true) {
      return @{ maximized = $true; x = 0; y = 0; width = 0; height = 0 }
    }
    $x = [double]$o.x; $y = [double]$o.y
    $w = Clamp ([double]$o.width) $MinW $MaxW
    $hh = Clamp ([double]$o.height) $MinH $MaxH
    if ($null -eq $o.x -or $null -eq $o.y) { return $null }
    return @{ maximized = $false; x = $x; y = $y; width = $w; height = $hh }
  } catch {
    Write-Log ('state unreadable: ' + $_.Exception.Message)
    return $null
  }
}

function Write-State([bool]$maximized, [int]$x, [int]$y, [int]$w, [int]$hh) {
  if (-not $StateFile) { return }
  try {
    $dir = Split-Path -Parent $StateFile
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
      New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $payload = [ordered]@{
      x         = $x
      y         = $y
      width     = $w
      height    = $hh
      maximized = $maximized
      updatedAt = (Get-Date).ToString('o')
      source    = 'dsh-window-size/win.ps1'
    }
    $json = $payload | ConvertTo-Json -Depth 4
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($StateFile, $json + "`n", $enc)
  } catch {
    Write-Log ('state write failed: ' + $_.Exception.Message)
  }
}

# ── locate the DSH top-level window ────────────────────────────────────────
$TargetNames = @('DeepSeek Harness', 'electron', 'deepseek-harness')

function Find-DshWindow {
  $pids = @()
  try {
    $pids = @(Get-Process -Name $TargetNames -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
  } catch { }
  if ($pids.Count -eq 0) { return $null }

  $best = $null
  $bestArea = 0
  foreach ($h in [DshWin]::VisibleWindows()) {
    $winPid = [uint32]0
    [void][DshWin]::GetWindowThreadProcessId($h, [ref]$winPid)
    if (-not ($pids -contains [int]$winPid)) { continue }

    $x = 0; $y = 0; $w = 0; $hh = 0
    if (-not [DshWin]::Rect($h, [ref]$x, [ref]$y, [ref]$w, [ref]$hh)) { continue }
    if ($w -lt 500 -or $hh -lt 400) { continue }

    $area = $w * $hh
    if ($area -gt $bestArea) {
      $bestArea = $area
      $best = @{ hwnd = $h; x = $x; y = $y; width = $w; height = $hh }
    }
  }
  return $best
}

function Apply-State($win, $state) {
  if ($null -eq $state) { return }
  if ($state.maximized) {
    if (-not [DshWin]::IsZoomed($win.hwnd)) {
      [void][DshWin]::ShowWindow($win.hwnd, 3)   # SW_MAXIMIZE
      Write-Log 'maximized to saved state'
    }
    return
  }
  if ([DshWin]::IsZoomed($win.hwnd)) {
    [void][DshWin]::ShowWindow($win.hwnd, 9)     # SW_RESTORE
  }
  $ok = [DshWin]::Place($win.hwnd, [int]$state.x, [int]$state.y, [int]$state.width, [int]$state.height)
  Write-Log ("applied {0},{1} {2}x{3} ok={4}" -f [int]$state.x, [int]$state.y, [int]$state.width, [int]$state.height, $ok)
}

# ── main ───────────────────────────────────────────────────────────────────
Write-Log ('start stateFile=' + $StateFile)

$state = Read-State
$win = Find-DshWindow
$waited = 0
while ($null -eq $win -and $waited -lt 90000) {
  Start-Sleep -Milliseconds 500
  $waited += 500
  $win = Find-DshWindow
}

if ($null -eq $win) {
  Write-Log 'no DSH window found within 90s — exiting'
  exit 0
}

switch ($Mode) {
  'apply' {
    Apply-State $win $state
    exit 0
  }
  'save' {
    $zoomed = [DshWin]::IsZoomed($win.hwnd)
    Write-State $zoomed $win.x $win.y $win.width $win.height
    Write-Log ("saved {0},{1} {2}x{3} zoomed={4}" -f $win.x, $win.y, $win.width, $win.height, $zoomed)
    exit 0
  }
  'watch' {
    Apply-State $win $state

    # Seed the record immediately when nothing is stored yet, so the very first
    # restart already restores something.
    if ($null -eq $state) {
      $zoomed = [DshWin]::IsZoomed($win.hwnd)
      Write-State $zoomed $win.x $win.y $win.width $win.height
      Write-Log ("seeded {0},{1} {2}x{3} zoomed={4}" -f $win.x, $win.y, $win.width, $win.height, $zoomed)
    }

    $lastKey = ''
    $misses = 0
    while ($true) {
      Start-Sleep -Milliseconds 1200

      $cur = Find-DshWindow
      if ($null -eq $cur) {
        $misses++
        if ($misses -ge 15) {
          Write-Log 'window gone for ~18s — exiting'
          exit 0
        }
        continue
      }
      $misses = 0

      $zoomed = [DshWin]::IsZoomed($cur.hwnd)
      if ($zoomed) {
        $key = 'max'
      } else {
        $key = '{0},{1},{2},{3}' -f $cur.x, $cur.y, $cur.width, $cur.height
      }

      if ($key -ne $lastKey) {
        Write-State $zoomed $cur.x $cur.y $cur.width $cur.height
        $lastKey = $key
      }
    }
  }
}