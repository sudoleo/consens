# Eyes and hands of the rehearsal on Windows (rehearse.mjs):
#   windows <pid>        every visible window of that process: handle x y width height, without title bar and frame
#   front 0              the process of the window that gets what is typed
#   click <x> <y>
#   picture <handle> <file>
#   screen <file>
#   usage <pid>          private working set in bytes, processor time in seconds
param([string]$what, [string]$one, [string]$two)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Hand {
  public struct Rect { public int Left, Top, Right, Bottom; }
  public struct Point { public int X, Y; }
  delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern IntPtr GetDesktopWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr more);
  public static uint Front() { uint process; GetWindowThreadProcessId(GetForegroundWindow(), out process); return process; }
  public static List<string> Windows(uint wanted) {
    var found = new List<string>();
    EnumWindows((window, more) => {
      uint process; GetWindowThreadProcessId(window, out process);
      Rect rect; Point point = new Point();
      if (process == wanted && IsWindowVisible(window) && GetClientRect(window, out rect) && rect.Right > 150) {
        ClientToScreen(window, ref point);
        found.Add(window.ToInt64() + " " + point.X + " " + point.Y + " " + rect.Right + " " + rect.Bottom);
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[void][Hand]::SetProcessDPIAware()
function Save-Picture([IntPtr]$window, [string]$file) {
    $rect = New-Object Hand+Rect
    [void][Hand]::GetWindowRect($window, [ref]$rect)
    $image = New-Object System.Drawing.Bitmap ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top)
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($rect.Left, $rect.Top, 0, 0, $image.Size)
    $image.Save($file)
}
switch ($what) {
    'windows' { [Hand]::Windows([uint32]$one) }
    'front' { [Hand]::Front() }
    'click' {
        [void][Hand]::SetCursorPos([int]$one, [int]$two)
        Start-Sleep -Milliseconds 150
        [Hand]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 80
        [Hand]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    }
    'picture' { Save-Picture ([IntPtr][long]$one) $two }
    'screen' { Save-Picture ([Hand]::GetDesktopWindow()) $one }
    'usage' {
        $memory = (Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "IDProcess = $one").WorkingSetPrivate
        $time = (Get-Process -Id $one).TotalProcessorTime.TotalSeconds.ToString([Globalization.CultureInfo]::InvariantCulture)
        "$memory $time"
    }
    default { exit 2 }
}
