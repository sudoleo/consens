/** Use the system's folder picker in the same registered process as other local decisions. */
export function picker(mac, consoleSession, seat) {
  return mac ? consoleSession + MAC : seat + WINDOWS;
}

const MAC = String.raw`
function run() {
  const io = $.NSFileHandle;
  const raw = $.NSString.alloc.initWithDataEncoding(io.fileHandleWithStandardInput.readDataToEndOfFile, 4);
  const q = JSON.parse(ObjC.unwrap(raw));
  if (!consoleSession()) return "away";
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1);
  const panel = $.NSOpenPanel.openPanel;
  Object.assign(panel, { canChooseFiles: false, canChooseDirectories: true, allowsMultipleSelection: false,
    canCreateDirectories: true, message: q.folder.text, prompt: q.folder.button, level: 8 });
  panel.directoryURL = $.NSURL.fileURLWithPath($.NSHomeDirectory());
  let began = 0, away = false;
  ObjC.registerSubclass({ name: "FolderSeat", methods: {
    "tick:": { types: ["void", ["id"]], implementation() {
      if ($.getppid() !== q.parent) $.exit(0);
      if (!consoleSession()) { away = true; panel.cancel($()); return; }
      if (!began && panel.isVisible && app.isActive) {
        began = Date.now();
        io.fileHandleWithStandardOutput.writeData($("ready\n").dataUsingEncoding(4));
      }
    } }
  } });
  const timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.1, $.FolderSeat.alloc.init, "tick:", $(), true);
  $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSRunLoopCommonModes);
  app.finishLaunching;
  app.activateIgnoringOtherApps(true);
  const picked = Number(panel.runModal) === 1;
  timer.invalidate;
  if (away || !consoleSession()) return "away";
  if (!picked || !began || Date.now() - began < q.guard) return "cancel";
  return JSON.stringify(ObjC.unwrap(panel.URL.path));
}`;

// Windows PowerShell runs on the .NET Framework. Its FolderBrowserDialog
// is a tree view. IFileDialog opens the same picker as File Explorer.
const WINDOWS = String.raw`
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$q = [Console]::In.ReadToEnd() | ConvertFrom-Json
$parent = [Diagnostics.Process]::GetProcessById($q.parent)
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class FolderChoice {
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class OpenDialog {}
  [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
    void SetOptions(uint flags); void GetOptions(out uint flags);
    void SetDefaultFolder(); void SetFolder(); void GetFolder(); void GetCurrentSelection();
    void SetFileName(); void GetFileName();
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void SetFileNameLabel();
    void GetResult(out IShellItem item);
    void AddPlace(); void SetDefaultExtension(); void Close(int status);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(); void GetParent();
    void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  }
  [DllImport("user32")] static extern IntPtr GetActiveWindow();
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32")] static extern IntPtr GetForegroundWindow();
  public static string Pick(IntPtr owner, string title, string label, int guard, Process parent, Func<bool> here) {
    var dialog = (IFileDialog)new OpenDialog();
    try {
      uint flags;
      dialog.GetOptions(out flags);
      dialog.SetOptions(flags | 0x20 | 0x40 | 0x800 | 0x2000000 | 8);
      dialog.SetTitle(title);
      dialog.SetOkButtonLabel(label);
      bool away = false;
      var opening = Stopwatch.StartNew();
      var age = new Stopwatch();
      using (var timer = new Timer { Interval = 100 }) {
        timer.Tick += delegate {
          if (parent.HasExited || !here() || (!age.IsRunning && opening.ElapsedMilliseconds > 3000)) {
            timer.Stop();
            away = true;
            dialog.Close(unchecked((int)0x800704C7));
            return;
          }
          if (age.IsRunning) return;
          var window = GetActiveWindow();
          if (window == IntPtr.Zero || window == owner || !IsWindowVisible(window)) return;
          SetForegroundWindow(window);
          if (GetForegroundWindow() != window) return;
          age.Start();
          Console.WriteLine("ready");
        };
        timer.Start();
        int status = dialog.Show(owner);
        timer.Stop();
        if (away || !here()) return "away";
        if (status == unchecked((int)0x800704C7)) return "cancel";
        Marshal.ThrowExceptionForHR(status);
        if (!age.IsRunning || age.ElapsedMilliseconds < guard) return "cancel";
        IShellItem item;
        dialog.GetResult(out item);
        try {
          string path;
          item.GetDisplayName(0x80058000, out path);
          return path;
        } finally { Marshal.ReleaseComObject(item); }
      }
    } finally { Marshal.ReleaseComObject(dialog); }
  }
}
'@
if (![LocalSeat]::Active($session)) { [Console]::WriteLine('away'); exit }
# The service has no window to own the modal picker. Check foreground access
# on that same desktop before asking Explorer to start a modal loop.
$owner = [Windows.Window]::new()
$owner.Title = 'consens'
$owner.Icon = [Windows.Media.Imaging.BitmapFrame]::Create([IO.MemoryStream]::new([Convert]::FromBase64String($q.icon)))
$owner.ShowInTaskbar = $false
$owner.WindowStyle = 'None'
$owner.WindowStartupLocation = 'CenterScreen'
$owner.Width = $owner.Height = 1
$owner.Opacity = 0
$owner.Topmost = $true
try {
  $owner.Show()
  if (!$owner.Activate() -or !$owner.IsActive -or ![LocalSeat]::Active($session)) {
    [Console]::WriteLine('away')
    return
  }
  $handle = [Windows.Interop.WindowInteropHelper]::new($owner).Handle
  $result = [FolderChoice]::Pick($handle, "consens " + [char]0x2013 + " " + $q.folder.text, $q.folder.button, $q.guard, $parent, { [LocalSeat]::Active($session) })
} finally { $owner.Close() }
if ($result -eq 'cancel' -or $result -eq 'away') { [Console]::WriteLine($result) }
else { [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $result)) }
`;
