import fs from "node:fs";
import { spawn } from "node:child_process";
import { picker } from "./folder_window.mjs";
import { registerPrompt } from "./local_prompt.mjs";
import { POWERSHELL } from "./process.mjs";

export function localScreen(env, platform = process.platform) {
  if (env.SSH_TTY || env.SSH_CLIENT || env.SSH_CONNECTION || env.CI || env.WSL_DISTRO_NAME) return false;
  if (platform === "win32") return env.SESSIONNAME?.toLowerCase() !== "services";
  if (platform !== "darwin") return false;
  try {
    return process.getuid() !== 0 && fs.statSync("/dev/console").uid === process.getuid();
  } catch { return false; }
}

// 2× copy of static/brand/icon-192.png. The standalone program has no web assets.
const ICON = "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";

const CONSOLE = String.raw`
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.import("Security");
ObjC.bindFunction("CGSessionCopyCurrentDictionary", ["id", []]);
ObjC.bindFunction("SessionGetInfo", ["int", ["unsigned int", "unsigned int *", "unsigned int *"]]);
function consoleSession() {
  const d = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary());
  const id = Ref(), flags = Ref();
  return $.SessionGetInfo(0xffffffff, id, flags) === 0 && !(flags[0] & 0x1000)
    && d && d.kCGSSessionOnConsoleKey === true && d.kCGSessionLoginDoneKey === true
    && !d.CGSSessionScreenIsLocked && !d.CGSSessionScreenIsShared && !d.kCGSSessionIsRemote;
}
ObjC.bindFunction("getppid", ["int", []]);
`;

const MAC = String.raw`${CONSOLE}
function run() {
  const io = $.NSFileHandle;
  const raw = $.NSString.alloc.initWithDataEncoding(io.fileHandleWithStandardInput.readDataToEndOfFile, 4);
  const q = JSON.parse(ObjC.unwrap(raw));
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1);
  if (!$.NSScreen.screens.count) return;
  const buttons = [];
  let result = "cancel", shown = 0, armed = false;
  let activating = 0;
  const stop = () => app.stopModal;
  const here = () => app.isActive && win.isKeyWindow && consoleSession();
  const pause = () => {
    shown = 0;
    armed = false;
    for (const b of buttons) b.enabled = false;
    win.makeFirstResponder($());
  };
  ObjC.registerSubclass({ name: "PairActions", protocols: ["NSWindowDelegate"], methods: {
    "clicked:": { types: ["void", ["id"]], implementation(sender) {
      if (!here()) { pause(); return; }
      if (!armed || Date.now() - shown < q.guard) return;
      result = q.buttons[Number(sender.tag)].id;
      stop();
    } },
    "windowDidResignKey:": { types: ["void", ["id"]], implementation: pause },
    "windowWillClose:": { types: ["void", ["id"]], implementation: stop },
    "tick:": { types: ["void", ["id"]], implementation() {
      if ($.getppid() !== q.parent) $.exit(0);
      if (!here()) {
        if (shown) pause();
        if (activating && Date.now() - activating > 2500) { result = "away"; stop(); }
        return;
      }
      if (activating) {
        activating = 0;
        io.fileHandleWithStandardOutput.writeData($("ready\n").dataUsingEncoding(4));
      }
      if (!shown) shown = Date.now();
      if (!armed && Date.now() - shown >= q.guard) {
        for (const b of buttons) b.enabled = true;
        armed = true;
      }
    } }
  } });
  const actions = $.PairActions.alloc.init;
  const scale = Math.max(1, $.NSFont.systemFontSize / 13);
  const width = 408, inset = 24, inner = width - 2 * inset;
  const items = [];
  let y = 14;
  const add = (view, height, gap, left = inset, size = inner) => {
    y += gap;
    items.push({view, top: y, height, left, size});
    y += height;
  };
  const label = (value, size, gap, bold = false, secondary = false) => {
    if (!value) return;
    const field = $.NSTextField.wrappingLabelWithString(value);
    size *= scale;
    field.font = bold ? $.NSFont.boldSystemFontOfSize(size) : $.NSFont.systemFontOfSize(size);
    field.alignment = 1;
    field.lineBreakMode = value === q.account || value === q.previous || (q.folders && q.folders.includes(value)) ? 1 : 0;
    field.textColor = secondary ? $.NSColor.secondaryLabelColor : $.NSColor.labelColor;
    // NSTextField also uses horizontal insets when drawing wrapped text.
    field.preferredMaxLayoutWidth = inner - 8;
    add(field, Math.ceil(field.intrinsicContentSize.height) + 2, gap);
  };
  const image = $.NSImage.alloc.initWithData($.NSData.alloc.initWithBase64EncodedStringOptions(q.icon, 0));
  const mark = $.NSImageView.imageViewWithImage(image);
  mark.imageScaling = 3;
  mark.setAccessibilityElement(false);
  add(mark, 48, 0, (width - 48) / 2, 48);
  label(q.title, 18, 12, true);
  label(q.previous, 15, 12, true);
  label(q.account, 15, q.previous ? 3 : 12, true);
  label(q.current, 13, 6, false, true);
  label(q.text, 13, 8);
  for (const folder of q.folders || []) label(folder, 13, 3);
  label(q.hint, 13, 8, false, true);
  label(q.name, 13, 16, false, true);
  label(q.number, 32, 2, true);
  label(q.compare, 13, 4);
  for (const [i, choice] of q.buttons.entries()) {
    const b = $.NSButton.buttonWithTitleTargetAction(choice.label, actions, "clicked:");
    b.tag = i;
    b.keyEquivalent = "";
    b.enabled = false;
    b.bezelStyle = 1;
    b.controlSize = 3;
    b.font = $.NSFont.systemFontOfSize(14 * scale);
    if (choice.detail) {
      const title = $.NSMutableAttributedString.alloc.init;
      title.mutableString.appendString(choice.label + "\n" + choice.detail);
      const all = $.NSMakeRange(0, title.length);
      title.addAttributeValueRange($.NSFontAttributeName, $.NSFont.systemFontOfSize(13 * scale), all);
      title.addAttributeValueRange($.NSFontAttributeName, $.NSFont.boldSystemFontOfSize(14 * scale), $.NSMakeRange(0, choice.label.length));
      title.addAttributeValueRange($.NSForegroundColorAttributeName, $.NSColor.labelColor, all);
      const style = $.NSMutableParagraphStyle.alloc.init;
      style.alignment = 0;
      style.firstLineHeadIndent = style.headIndent = 12;
      style.tailIndent = -12;
      style.paragraphSpacing = 3;
      title.addAttributeValueRange($.NSParagraphStyleAttributeName, style, all);
      b.bezelStyle = 6;
      b.bordered = false;
      b.wantsLayer = true;
      b.layer.cornerRadius = 10;
      b.layer.backgroundColor = $.NSColor.systemGrayColor.colorWithAlphaComponent(0.14).CGColor;
      b.alignment = 0;
      b.cell.wraps = true;
      b.attributedTitle = title;
      b.setAccessibilityLabel(choice.label);
      b.setAccessibilityHelp(choice.detail);
    }
    buttons.push(b);
  }
  const compact = q.buttons.length === 2 && !q.number && scale <= 1 && buttons.every(b => b.intrinsicContentSize.width <= (inner - 8) / 2);
  for (const [i, b] of buttons.entries()) {
    if (compact) {
      // The action belongs on the right. Keep the same tab order as the other questions.
      const half = (inner - 8) / 2;
      if (i === 0) add(b, 36, 18, inset + half + 8, half);
      else add(b, 36, -36, inset, half);
    } else {
      const h = q.buttons[i].detail
        ? Math.ceil(b.attributedTitle.boundingRectWithSizeOptions($.NSMakeSize(inner - 36, 2000), 3).size.height) + 26
        : Math.ceil(Math.max(36 * scale, b.intrinsicContentSize.height));
      add(b, h, i === 0 ? 18 : 6);
    }
  }
  const height = y + 20;
  const screen = $.NSScreen.mainScreen.visibleFrame;
  const visible = Math.min(height, screen.size.height - 70);
  const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(0,0,width,visible), 3, 2, false);
  win.title = "consens";
  win.delegate = actions;
  win.releasedWhenClosed = false;
  win.level = 8;
  win.collectionBehavior = 1 | 256;
  const panel = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, height));
  for (const {view, top, height:h, left, size} of items) {
    view.frame = $.NSMakeRect(left, height - top - h, size, h);
    panel.addSubview(view);
  }
  if (height > visible) {
    const scroll = $.NSScrollView.alloc.initWithFrame(win.contentView.bounds);
    scroll.hasVerticalScroller = true;
    scroll.documentView = panel;
    win.contentView.addSubview(scroll);
    panel.scrollPoint($.NSMakePoint(0, height - visible));
  } else win.contentView.addSubview(panel);
  win.center;
  if (q.number && screen.size.width > width + 20) win.setFrameOrigin($.NSMakePoint(screen.origin.x + 10, win.frame.origin.y));
  // macOS may skip buttons entirely in the Tab order. Move only on an explicit Tab.
  const keyDown = e => {
    const key = Number(e.keyCode);
    if (key === 53) { stop(); return $(); }
    const selected = buttons.findIndex(b => b.isEqual(win.firstResponder));
    if (key === 48) {
      const back = Number(e.modifierFlags) & 131072;
      const i = selected < 0 ? (back ? buttons.length-1 : 0) : (selected + (back ? -1 : 1) + buttons.length) % buttons.length;
      if (buttons[i].enabled) {
        win.makeFirstResponder(buttons[i]);
        panel.scrollRectToVisible(buttons[i].frame);
      }
      return $();
    }
    if (key === 36 || key === 76 || key === 49) {
      if (!e.isARepeat && selected >= 0 && buttons[selected].enabled) buttons[selected].performClick($());
      return $();
    }
    return e;
  };
  const keyHandler = ObjC.block("id", ["id"], keyDown);
  const monitor = $.NSEvent.addLocalMonitorForEventsMatchingMaskHandler(1 << 10, keyHandler);
  const timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.1, actions, "tick:", $(), true);
  $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSRunLoopCommonModes);
  app.finishLaunching;
  if (!consoleSession()) return "away";
  app.activateIgnoringOtherApps(true);
  win.makeKeyAndOrderFront($());
  win.orderFrontRegardless;
  win.makeFirstResponder($());
  win.display;
  if (!win.isVisible) return "away";
  activating = Date.now();
  app.runModalForWindow(win);
  win.orderOut($());
  $.NSEvent.removeMonitor(monitor);
  timer.invalidate;
  return result;
}`;

const SEAT = String.raw`
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 1 }
Add-Type -AssemblyName PresentationFramework
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LocalSeat {
  [DllImport("kernel32")] static extern uint WTSGetActiveConsoleSessionId();
  [DllImport("user32")] static extern int GetSystemMetrics(int i);
  [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint f, bool inherit, uint access);
  [DllImport("user32")] static extern bool CloseDesktop(IntPtr desk);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder s, int size, out int used);
  public static bool Active(int id) {
    if (id != WTSGetActiveConsoleSessionId() || GetSystemMetrics(0x1000) != 0 || GetSystemMetrics(0x2001) != 0) return false;
    var desk = OpenInputDesktop(0,false,1);
    if (desk == IntPtr.Zero) return false;
    try {
      int used;
      var name = new StringBuilder(128);
      return GetUserObjectInformation(desk,2,name,256,out used) && name.ToString() == "Default";
    } finally { CloseDesktop(desk); }
  }
}
'@
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
`;

const WINDOWS = String.raw`${SEAT}
function Here { $win.IsActive -and [LocalSeat]::Active($session) }
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$q = [Console]::In.ReadToEnd() | ConvertFrom-Json
$parent = [Diagnostics.Process]::GetProcessById($q.parent)
$win = [Windows.Window]::new()
$win.Title = 'consens'
$win.SizeToContent = 'WidthAndHeight'
$win.ResizeMode = 'NoResize'
$win.Topmost = $true
$win.WindowStartupLocation = 'CenterScreen'
$area = [Windows.SystemParameters]::WorkArea
if ($q.number -and $area.Width -gt 480) {
  $win.WindowStartupLocation = 'Manual'
  $win.Left = $area.Left + 8
  $win.Top = $area.Top + 48
}
$scroll = [Windows.Controls.ScrollViewer]::new()
$scroll.MaxHeight = [Math]::Max(180.0, $area.Height - 110)
$scroll.VerticalScrollBarVisibility = 'Auto'
$scroll.Focusable = $false
$win.Content = $scroll
$win.UseLayoutRounding = $true
$win.SnapsToDevicePixels = $true
$win.FontFamily = 'Segoe UI Variable Text, Segoe UI'
$scale = 1.0
try { $scale = [Math]::Max(1.0, (Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Accessibility' TextScaleFactor -ErrorAction Stop) / 100.0) } catch {}
$win.FontSize = 14 * $scale
$contrast = [Windows.SystemParameters]::HighContrast
$dark = $false
try {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
  $dark = (Get-ItemPropertyValue $key AppsUseLightTheme -ErrorAction Stop) -eq 0
} catch {}
if (!$contrast) {
  $win.Background = if ($dark) { '#252525' } else { '#FFFFFF' }
  $win.Foreground = if ($dark) { '#FFFFFF' } else { '#1A1A1A' }
  $template = [Windows.Markup.XamlReader]::Parse(@'
<ControlTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" TargetType="Button">
  <Grid>
    <Border Background="{TemplateBinding Background}" CornerRadius="4"
            BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1" />
    <Border Name="tint" Background="{TemplateBinding Foreground}" Opacity="0" CornerRadius="4"/>
    <ContentPresenter Margin="{TemplateBinding Padding}" VerticalAlignment="Center"
                      HorizontalAlignment="{TemplateBinding HorizontalContentAlignment}"/>
    <Border Name="ring" CornerRadius="4" BorderBrush="{TemplateBinding Foreground}"/>
  </Grid>
  <ControlTemplate.Triggers>
    <Trigger Property="IsMouseOver" Value="True">
      <Setter TargetName="tint" Property="Opacity" Value="0.05"/>
    </Trigger>
    <Trigger Property="IsPressed" Value="True">
      <Setter TargetName="tint" Property="Opacity" Value="0.12"/>
    </Trigger>
    <Trigger Property="IsKeyboardFocused" Value="True">
      <Setter TargetName="ring" Property="BorderThickness" Value="2"/>
    </Trigger>
    <Trigger Property="IsEnabled" Value="False">
      <Setter Property="Opacity" Value="0.5"/>
    </Trigger>
  </ControlTemplate.Triggers>
</ControlTemplate>
'@)
}
$logo = [Windows.Media.Imaging.BitmapFrame]::Create([IO.MemoryStream]::new([Convert]::FromBase64String($q.icon)))
$win.Icon = $logo
$sheet = [Windows.Controls.Border]::new()
$sheet.Background = $win.Background
$sheet.Padding = '24,20,24,24'
$scroll.Content = $sheet
$panel = [Windows.Controls.StackPanel]::new()
$panel.Width = [Math]::Min(384.0, $area.Width - 100)
$sheet.Child = $panel
function Label($value, $size, $gap, $bold = $false, $box = $panel) {
  if (!$value) { return }
  $label = [Windows.Controls.TextBlock]::new()
  $label.Text = $value
  $label.FontSize = $size * $scale
  $label.TextWrapping = 'Wrap'
  $label.Margin = [Windows.Thickness]::new(0,$gap,0,0)
  if ($bold) { $label.FontWeight = 'SemiBold' }
  [void]$box.Children.Add($label)
}
$heading = [Windows.Controls.DockPanel]::new()
$mark = [Windows.Controls.Image]::new()
$mark.Source = $logo
$mark.Width = $mark.Height = 28
$mark.Margin = '0,0,12,0'
[void]$heading.Children.Add($mark)
Label $q.title 20 0 $true $heading
[void]$panel.Children.Add($heading)
Label $q.previous 16 16 $true
Label $q.account 16 8 $true
Label $q.current 14 6
Label $q.text 14 8
foreach ($folder in $q.folders) { Label $folder 14 4 }
Label $q.hint 14 10
Label $q.name 14 16
Label $q.number 32 0 $true
Label $q.compare 14 4
$row = [Windows.Controls.Primitives.UniformGrid]::new()
$row.Columns = if ($panel.Width -lt 360 -or $scale -gt 1) { 1 } else { 2 }
$row.Margin = '-4,16,-4,0'
$buttons = @()
$watch = [Diagnostics.Stopwatch]::new()
$win.Tag = 'cancel'
foreach ($choice in $q.buttons) {
  $button = [Windows.Controls.Button]::new()
  $caption = [Windows.Controls.TextBlock]::new()
  $caption.Text = $choice.label
  $caption.TextWrapping = 'Wrap'
  $button.Content = $caption
  $button.Tag = $choice.id
  $button.IsDefault = $false
  $button.IsEnabled = $false
  $button.MinHeight = 34
  $button.Padding = '10,6'
  $button.Margin = '0,8,0,0'
  [Windows.Automation.AutomationProperties]::SetName($button, $choice.label)
  if (!$contrast) {
    $button.Template = $template
    $button.FocusVisualStyle = $null
    $button.Foreground = $win.Foreground
    $button.Background = if ($dark) { '#343434' } else { '#FAFAFA' }
    $button.BorderBrush = if ($dark) { '#595959' } else { '#CECECE' }
  }
  if ($choice.detail) {
    $info = [Windows.Controls.StackPanel]::new()
    $button.Content = $info
    $button.HorizontalContentAlignment = 'Stretch'
    $button.Padding = '14,10'
    Label $choice.label 14 0 $true $info
    Label $choice.detail 14 3 $false $info
    [Windows.Automation.AutomationProperties]::SetHelpText($button, $choice.detail)
  }
  if ($q.buttons.Count -eq 2 -and !$q.number) {
    $button.Margin = if ($row.Columns -eq 1) { '4,4' } else { '4,0' }
    [void]$row.Children.Add($button)
  } else {
    if (!$buttons.Count) { $button.Margin = '0,20,0,0' }
    if ($choice.id -eq 'cancel') {
      $button.HorizontalAlignment = 'Right'
      $button.MinWidth = 120
      $button.Margin = '0,16,0,0'
    }
    [void]$panel.Children.Add($button)
  }
  $button.Add_Click({
    if (!(Here)) { Disarm; return }
    if ($this.IsEnabled -and $watch.ElapsedMilliseconds -ge $q.guard) {
      $win.Tag = $this.Tag
      $win.Close()
    }
  })
  $buttons += $button
}
if ($row.Children.Count) { [void]$panel.Children.Add($row) }
$onKey = {
  param($sender, $eventArgs)
  if ($eventArgs.Key -eq 'Escape') { $eventArgs.Handled = $true; $win.Close() }
  if ($eventArgs.Key -in 'Return','Space' -and ($eventArgs.IsRepeat -or !$buttons.Contains([Windows.Input.Keyboard]::FocusedElement))) {
    $eventArgs.Handled = $true
  }
}
$win.Add_PreviewKeyDown($onKey)
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(100)
function Disarm {
  $watch.Reset()
  foreach ($b in $buttons) { $b.IsEnabled = $false }
  [Windows.Input.Keyboard]::ClearFocus()
}
$win.Add_Deactivated({ Disarm })
$enable = {
  if ($parent.HasExited) { $win.Close(); return }
  if (!(Here)) { if ($watch.IsRunning) { Disarm }; return }
  if (!$watch.IsRunning) { $watch.Start() }
  if (!$buttons[0].IsEnabled -and $watch.ElapsedMilliseconds -ge $q.guard) {
    foreach ($b in $buttons) { $b.IsEnabled = $true }
  }
}
$timer.Add_Tick($enable)
$win.Add_ContentRendered({
  if (!$win.IsVisible -or $watch.IsRunning) { return }
  if (!$win.Activate() -or !(Here)) { $win.Tag = 'away'; $win.Close(); return }
  [void]$win.Focus()
  $watch.Start()
  $timer.Start()
  [Console]::WriteLine('ready')
})
if (![LocalSeat]::Active($session)) { [Console]::WriteLine('away'); exit }
[void]$win.ShowDialog()
$timer.Stop()
[Console]::WriteLine($win.Tag)
`;

/** Only static script text goes into argv. The helper has no terminal input.
 * A ready line commits to the window. Even a crash after that is a cancellation. */
export async function openPairWindow(question, { signal, ready, dir, changing, platform = process.platform, start = spawn, startup = 8000 }) {
  if (signal.aborted) return "cancel";
  const mac = platform === "darwin";
  const source = question.folder ? picker(mac, CONSOLE, SEAT) : mac ? MAC : WINDOWS;
  const args = mac ? ["-l", "JavaScript", "-e", source]
    : ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")];
  let child;
  try {
    child = start(mac ? "/usr/bin/osascript" : POWERSHELL, args, { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  } catch { return null; }
  let opened = false, output = "", failed = false, progress;
  const stop = () => child.kill("SIGKILL");
  const timer = setTimeout(() => { failed = true; stop(); }, startup);
  signal.addEventListener("abort", stop, { once: true });
  const exit = new Promise(resolve => {
    child.once("error", () => { failed = true; });
    child.once("close", resolve);
  });
  child.stdout.setEncoding("utf8").on("data", chunk => {
    output += chunk;
    if (!opened && /^ready\r?\n/.test(output)) {
      opened = true;
      clearTimeout(timer);
      progress = Promise.resolve().then(ready).catch(error => { stop(); return error; });
    }
  });
  child.stdin.on("error", stop);
  let unregister;
  if (dir && child.pid) {
    try { unregister = await registerPrompt(dir, child.pid, signal); }
    catch { /* Without a reservation the helper gets no question. */ }
    if (!unregister) { failed = true; stop(); }
  }
  if (!failed && !signal.aborted) child.stdin.end(JSON.stringify({ ...question, icon: ICON, parent: process.pid, guard: 650 }));
  const status = await exit;
  try { unregister?.(); } catch { /* A dead process is ignored by the next owner. */ }
  clearTimeout(timer);
  signal.removeEventListener("abort", stop);
  const error = await progress;
  if (error) throw error;
  if (signal.aborted || (dir && child.pid && !unregister)) return changing ? "failed" : "cancel";
  // WPF can close before ContentRendered. A close is already a decision.
  if (!opened && output.trim() === "away") return "away";
  if (!opened) return output.trim() === "cancel" ? "cancel" : null;
  const id = output.trim().split(/\r?\n/)[1];
  if (question.folder) {
    if (failed || status !== 0) return "failed";
    if (["away", "cancel"].includes(id)) return id;
    try {
      const path = JSON.parse(id);
      if (typeof path === "string" && path) return { path };
    } catch { /* No choice. */ }
    return "failed";
  }
  return !failed && status === 0 && question.buttons.some(b => b.id === id) ? id : changing ? "failed" : "cancel";
}
