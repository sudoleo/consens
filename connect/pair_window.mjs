import fs from "node:fs";
import { spawn } from "node:child_process";
import { POWERSHELL } from "./process.mjs";

export function localScreen(env, platform = process.platform) {
  if (env.SSH_TTY || env.SSH_CLIENT || env.SSH_CONNECTION || env.CI || env.WSL_DISTRO_NAME) return false;
  if (platform === "win32") return env.SESSIONNAME?.toLowerCase() !== "services";
  if (platform !== "darwin") return false;
  try {
    return process.getuid() !== 0 && fs.statSync("/dev/console").uid === process.getuid();
  } catch { return false; }
}

const MAC = String.raw`
ObjC.import("AppKit");
ObjC.bindFunction("getppid", ["int", []]);
function run() {
  const io = $.NSFileHandle;
  const raw = $.NSString.alloc.initWithDataEncoding(io.fileHandleWithStandardInput.readDataToEndOfFile, 4);
  const q = JSON.parse(ObjC.unwrap(raw));
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1);
  if (!$.NSScreen.screens.count) return;
  const buttons = [];
  let result = "cancel", shown = 0, armed = false;
  const stop = () => app.stopModal;
  ObjC.registerSubclass({ name: "PairActions", protocols: ["NSWindowDelegate"], methods: {
    "clicked:": { types: ["void", ["id"]], implementation(sender) {
      if (!armed || Date.now() - shown < q.guard) return;
      result = q.buttons[Number(sender.tag)].id;
      stop();
    } },
    "windowWillClose:": { types: ["void", ["id"]], implementation: stop },
    "tick:": { types: ["void", ["id"]], implementation() {
      if ($.getppid() !== q.parent) $.exit(0);
      if (!armed && shown && Date.now() - shown >= q.guard) {
        for (const b of buttons) b.enabled = true;
        armed = true;
      }
    } }
  } });
  const actions = $.PairActions.alloc.init;
  const width = 420, inset = 24, inner = width - 2 * inset;
  const items = [];
  let y = 16;
  const add = (view, height, gap) => {
    y += gap;
    items.push({view, top: y, height});
    y += height;
  };
  const label = (value, size, gap, bold = false, secondary = false) => {
    if (!value) return;
    const field = $.NSTextField.wrappingLabelWithString(value);
    field.font = bold ? $.NSFont.boldSystemFontOfSize(size) : $.NSFont.systemFontOfSize(size);
    field.alignment = 1;
    field.lineBreakMode = value === q.account || value === q.previous ? 1 : 0;
    field.textColor = secondary ? $.NSColor.secondaryLabelColor : $.NSColor.labelColor;
    field.preferredMaxLayoutWidth = inner;
    add(field, Math.ceil(field.intrinsicContentSize.height) + 2, gap);
  };
  label(q.title, 20, 2, true);
  label(q.previous, 13, 12, false, true);
  label(q.account, 15, q.previous ? 3 : 12, true);
  label(q.text, 14, 8);
  label(q.name, 13, 16, false, true);
  label(q.number, 32, 1, true);
  label(q.compare, 14, 2);
  for (const [i, choice] of q.buttons.entries()) {
    const b = $.NSButton.buttonWithTitleTargetAction(choice.label, actions, "clicked:");
    b.tag = i;
    b.keyEquivalent = "";
    b.enabled = false;
    b.bezelStyle = 1;
    b.controlSize = 3;
    b.font = $.NSFont.systemFontOfSize(14);
    if (choice.detail) b.setAccessibilityHelp(choice.detail);
    buttons.push(b);
    add(b, 36, i === 0 ? 20 : q.buttons[i-1].detail ? 12 : 4);
    label(choice.detail, 13, 3, false, true);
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
  for (const {view, top, height:h} of items) {
    view.frame = $.NSMakeRect(inset, height - top - h, inner, h);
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
  if (screen.size.width > width * 2 + 220) win.setFrameOrigin($.NSMakePoint(screen.origin.x + 30, win.frame.origin.y));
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
  app.activateIgnoringOtherApps(true);
  win.makeKeyAndOrderFront($());
  win.orderFrontRegardless;
  win.makeFirstResponder($());
  win.display;
  if (!win.isVisible) return;
  shown = Date.now();
  io.fileHandleWithStandardOutput.writeData($("ready\n").dataUsingEncoding(4));
  app.runModalForWindow(win);
  win.orderOut($());
  $.NSEvent.removeMonitor(monitor);
  timer.invalidate;
  return result;
}`;

const WINDOWS = String.raw`
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 1 }
Add-Type -AssemblyName PresentationFramework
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
if ($area.Width -gt 1060) {
  $win.WindowStartupLocation = 'Manual'
  $win.Left = $area.Left + 24
  $win.Top = $area.Top + 48
}
$scroll = [Windows.Controls.ScrollViewer]::new()
$scroll.MaxHeight = [Math]::Max(180, $area.Height - 110)
$scroll.VerticalScrollBarVisibility = 'Auto'
$scroll.Focusable = $false
$win.Content = $scroll
$panel = [Windows.Controls.StackPanel]::new()
$panel.Width = 380
$panel.Margin = '24,16,24,24'
$scroll.Content = $panel
function Label($value, $size, $gap, $bold = $false) {
  if (!$value) { return }
  $label = [Windows.Controls.TextBlock]::new()
  $label.Text = $value
  $label.FontSize = $size
  $label.TextAlignment = 'Center'
  $label.TextWrapping = 'Wrap'
  $label.Margin = [Windows.Thickness]::new(0,$gap,0,0)
  if ($bold) { $label.FontWeight = 'SemiBold' }
  [void]$panel.Children.Add($label)
}
Label $q.title 22 2 $true
Label $q.previous 14 12
Label $q.account 16 6 $true
Label $q.text 15 8
Label $q.name 14 14
Label $q.number 34 2 $true
Label $q.compare 15 2
$buttons = @()
$watch = [Diagnostics.Stopwatch]::new()
$win.Tag = 'cancel'
foreach ($choice in $q.buttons) {
  $button = [Windows.Controls.Button]::new()
  $button.Content = $choice.label
  $button.Tag = $choice.id
  $button.IsDefault = $false
  $button.IsEnabled = $false
  $button.FontSize = 15
  $button.MinHeight = 38
  $button.Margin = '0,12,0,0'
  if ($choice.detail) { [Windows.Automation.AutomationProperties]::SetHelpText($button, $choice.detail) }
  $button.Add_Click({
    if ($watch.ElapsedMilliseconds -ge $q.guard) {
      $win.Tag = $this.Tag
      $win.Close()
    }
  })
  [void]$panel.Children.Add($button)
  $buttons += $button
  Label $choice.detail 14 3
}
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
$enable = {
  if ($parent.HasExited) { $win.Close(); return }
  if (!$buttons[0].IsEnabled -and $watch.ElapsedMilliseconds -ge $q.guard) {
    foreach ($b in $buttons) { $b.IsEnabled = $true }
  }
}
$timer.Add_Tick($enable)
$win.Add_ContentRendered({
  if (!$win.IsVisible -or $watch.IsRunning) { return }
  [void]$win.Activate()
  [void]$win.Focus()
  $watch.Start()
  $timer.Start()
  [Console]::WriteLine('ready')
})
[void]$win.ShowDialog()
$timer.Stop()
[Console]::WriteLine($win.Tag)
`;

/** Only static script text goes into argv. The helper has no terminal input.
 * A ready line commits to the window. Even a crash after that is a cancellation. */
export async function openPairWindow(question, { signal, ready, platform = process.platform, start = spawn, startup = 8000 }) {
  if (signal.aborted) return "cancel";
  const mac = platform === "darwin";
  const args = mac ? ["-l", "JavaScript", "-e", MAC]
    : ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(WINDOWS, "utf16le").toString("base64")];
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
  child.stdin.end(JSON.stringify({ ...question, parent: process.pid, guard: 650 }));
  const status = await exit;
  clearTimeout(timer);
  signal.removeEventListener("abort", stop);
  const error = await progress;
  if (error) throw error;
  if (signal.aborted) return "cancel";
  // WPF can close before ContentRendered. A close is already a decision.
  if (!opened) return output.trim() === "cancel" ? "cancel" : null;
  const id = output.trim().split(/\r?\n/)[1];
  return !failed && status === 0 && question.buttons.some(b => b.id === id) ? id : "cancel";
}
