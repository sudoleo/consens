/** Build the actual controls off screen, also on the Windows runner without a login session. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

import { PairQuestions } from "../../connect/pair_questions.mjs";
import { openPairWindow } from "../../connect/pair_window.mjs";

const mac = process.platform === "darwin";
const appKit = `
  if (scale > 1 && buttons[0].frame.origin.y === buttons[1].frame.origin.y) throw Error("not stacked");
  if (buttons.some(b => b.enabled || ObjC.unwrap(b.keyEquivalent))) throw Error("default");
  if (buttons.some(b => !q.buttons[Number(b.tag)].detail && b.intrinsicContentSize.width > b.frame.size.width)) throw Error("clipped button");
  if (buttons.some((b,i) => !ObjC.unwrap(b.title).startsWith(q.buttons[i].label))) throw Error("button text");
  if (buttons.some((b,i) => q.buttons[i].detail && ObjC.unwrap(b.accessibilityHelp) !== q.buttons[i].detail)) throw Error("missing help");
  actions.tick($());
  if (buttons.some(b => b.enabled)) throw Error("enabled before display");
  keyDown({keyCode:53});
  actions.windowWillClose($());
  if (stops !== 2 || result !== "cancel") throw Error("Escape or close");
  shown = Date.now();
  actions.clicked(buttons[0]);
  if (result !== "cancel") throw Error("early click");
  shown -= q.guard + 1;
  actions.tick($());
  if (!buttons.every(b => b.enabled)) throw Error("still locked");
  if (q.buttons.some(c => c.detail) && !buttons.every((b,i) => !q.buttons[i].detail || ObjC.unwrap(b.title).includes(q.buttons[i].detail))) throw Error("unattached help");
  local = false;
  actions.clicked(buttons[0]);
  if (result !== "cancel" || armed || buttons[0].enabled) throw Error("away");
  local = true;
  actions.tick($());
  actions.clicked(buttons[0]);
  if (result !== "cancel" || armed) throw Error("early return");
  shown -= q.guard + 1;
  actions.tick($());
  for (const keyCode of [36,49,76]) keyDown({keyCode});
  if (result !== "cancel" || stops !== 2) throw Error("initial keyboard focus");
  keyDown({keyCode:48, modifierFlags:131072});
  if (!buttons[buttons.length-1].isEqual(win.firstResponder)) throw Error("Shift+Tab");
  keyDown({keyCode:48, modifierFlags:0});
  if (!buttons[0].isEqual(win.firstResponder)) throw Error("Tab");
  keyDown({keyCode:49, isARepeat:true});
  if (result !== "cancel") throw Error("held key");
  keyDown({keyCode:49});
  if (result !== q.buttons[0].id) throw Error("Space");
  return "ready\\n" + result;
}`;

const wpf = String.raw`
$script:localHere = $true
if ($scale -gt 1 -and $row.Columns -ne 1) { throw 'not stacked' }
if ($buttons | Where-Object { $_.IsEnabled -or $_.IsDefault -or $_.IsFocused }) { throw 'default' }
$click = [Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent)
$buttons[0].RaiseEvent($click)
if ($win.Tag -ne 'cancel') { throw 'early click' }
foreach ($key in 'Return','Space','Escape') {
  $eventArgs = [pscustomobject]@{ Key=$key; IsRepeat=$false; Handled=$false }
  & $onKey $win $eventArgs
  if (!$eventArgs.Handled -or $win.Tag -ne 'cancel') { throw $key }
}
$watch.Start()
Start-Sleep -Milliseconds ($q.guard + 20)
& $enable
if ($buttons | Where-Object { !$_.IsEnabled }) { throw 'still locked' }
$script:localHere = $false
$buttons[0].RaiseEvent($click)
if ($win.Tag -ne 'cancel' -or $buttons[0].IsEnabled) { throw 'away' }
$script:localHere = $true
& $enable
if ($buttons[0].IsEnabled) { throw 'early return' }
Start-Sleep -Milliseconds ($q.guard + 20)
& $enable
for ($i = 0; $i -lt $buttons.Count; $i++) {
  if ([Windows.Automation.AutomationProperties]::GetName($buttons[$i]) -ne $q.buttons[$i].label) { throw 'button text' }
  if ($q.buttons[$i].detail -and [Windows.Automation.AutomationProperties]::GetHelpText($buttons[$i]) -ne $q.buttons[$i].detail) { throw 'missing help' }
}
$sheet.Measure([Windows.Size]::new(480,2000))
$size = $sheet.DesiredSize
$sheet.Arrange([Windows.Rect]::new($size))
$sheet.UpdateLayout()
if ($buttons | Where-Object { $_.ActualWidth -lt 110 -or $_.ActualHeight -lt 30 }) { throw 'clipped button' }
$bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new([int]($size.Width * 2), [int]($size.Height * 2), 192, 192, [Windows.Media.PixelFormats]::Pbgra32)
$bitmap.Render($sheet)
$encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
$encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
$file = [IO.File]::Create($env:PAIR_PREVIEW)
try { $encoder.Save($file) } finally { $file.Dispose() }
$buttons[0].RaiseEvent($click)
[Console]::WriteLine('ready')
[Console]::WriteLine($win.Tag)
`;

for (const lang of ["de", "en"]) {
  for (const kind of ["account", "switch", "access", "all", "legacy", "switch-legacy", "saved", "change", "off", "auto", "whole"]) {
    for (const mode of ["light", "dark", ...(["access", "all"].includes(kind) ? ["large"] : [])]) {
      test(lang + " " + kind + " " + mode, { skip: !mac && process.platform !== "win32" }, async () => {
        const pair = Object.assign(new PairQuestions({ lang }), { name: mac ? "Safari" : "Edge", number: kind.endsWith("legacy") ? "" : "4186 0927",
          account: "alex@example.org", previous: kind.startsWith("switch") ? "kim@example.org" : "" });
        if (kind === "saved") pair.folders = [mac ? "/Users/Alex/Studio" : "C:\\Users\\Alex\\Studio"];
        if (["change", "off", "auto", "whole"].includes(kind)) Object.assign(pair, { changing: true, running: kind === "change", most: "folder", auto: kind === "off" });
        const question = pair.question(["change", "off", "saved"].includes(kind) ? "access" : kind === "whole" ? "all" : kind);
        assert.match(question.title, /\?$/);
        assert.ok(question.buttons.every(b => b.label && !/^(?:yes|no|ja|nein|ok)$/i.test(b.label)));
        const answer = await openPairWindow(question, { signal: AbortSignal.timeout(20000), startup: 18000,
          ready: async () => {}, start(file, args, opts) {
            const script = mac ? args.at(-1) : Buffer.from(args.at(-1), "base64").toString("utf16le");
            // Never enter the modal loop or touch another window, even on a developer machine.
            if (mac) {
              const style = mode === "dark" ? "DarkAqua" : "Aqua";
              args[args.length - 1] = script.split("  app.finishLaunching;")[0]
                .replace(/const scale = .*;/, line => mode === "large" ? "const scale = 1.3;" : line)
                .replace(/const here = .*;/, "let local = true; const here = () => local;")
                .replace("win.title", "win.appearance = $.NSAppearance.appearanceNamed($.NSAppearanceName" + style + "); win.title")
                .replace("const stop = () => app.stopModal", "let stops = 0; const stop = () => { stops++; }") + appKit;
            } else {
              const controls = script.slice(script.indexOf("Add-Type"), script.indexOf("if (![LocalSeat]::Active"))
                .replace("$win.FontSize =", line => mode === "large" ? "$scale = 1.3\n" + line : line)
                .replace(/function Here .*$/m, "function Here { $script:localHere }")
                .replace("if (!$contrast)", "$dark = $" + (mode === "dark") + "\nif (!$contrast)");
              args[args.length - 1] = Buffer.from((controls + wpf).replaceAll("$win.Close()", "return"), "utf16le").toString("base64");
            }
            assert.ok(file.length + args.join(" ").length < 32000);
            return spawn(file, args, { ...opts, env: { ...process.env, PAIR_PREVIEW: process.cwd() + "/pair-" + kind + "-" + lang + "-" + mode + ".png" },
              stdio: ["pipe", "pipe", "inherit"] });
          } });
        assert.equal(answer, question.buttons[0].id);
      });
    }
  }
}

test("the native helper recognizes the registered process across accounts", { skip: !mac && process.platform !== "win32" }, async t => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { MAC, WINDOWS } = await import("../../connect/computer_source.mjs");
  const { promptFile, registerPrompt } = await import("../../connect/local_prompt.mjs");
  const { POWERSHELL } = await import("../../connect/process.mjs");
  const dir = fs.mkdtempSync(path.join(tmpdir(), "local-choice-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const probe = mac ? `
    ObjC.import("AppKit");
    const PERSONS = new Set(), bundleOf = () => "";
    ${MAC.slice(MAC.indexOf("const promptFile ="), MAC.indexOf("\n", MAC.indexOf("const persons =")))}
    function run() {
      $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
      const pid = Number($.NSProcessInfo.processInfo.processIdentifier);
      return persons({pid,app:"Sample"}) && !persons({pid:pid + 1,app:"Sample"}) ? "match" : "other";
    }` : `
    $ErrorActionPreference = 'Stop'
    [void][Console]::In.ReadToEnd()
    Add-Type @'
using System;
using System.IO;
using System.Collections.Generic;
public static class Check {
  class Window { public uint Process; }
  static HashSet<string> Theirs = new HashSet<string>();
  static string ProgramOf(uint id) { return "Sample"; }
  ${WINDOWS.slice(WINDOWS.indexOf("static readonly string PromptFile"), WINDOWS.indexOf("\n", WINDOWS.indexOf("static bool Persons")))}
  public static bool Match(uint id) { return Persons(new Window { Process=id }) && !Persons(new Window { Process=id+1 }); }
}
'@
    if ([Check]::Match($PID)) { [Console]::WriteLine("match") }`;
  const child = spawn(mac ? "/usr/bin/osascript" : POWERSHELL,
    mac ? ["-l", "JavaScript", "-e", probe] : ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(probe, "utf16le").toString("base64")],
    { env: { ...process.env, CONSENS_PROMPT: promptFile(dir) }, stdio: ["pipe", "pipe", "inherit"], timeout: 15000 });
  const result = new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.on("error", reject);
    child.once("close", () => resolve(output.trim()));
  });
  const done = await registerPrompt(dir, child.pid, AbortSignal.timeout(1000));
  child.stdin.end();
  assert.equal(await result, "match");
  done();
});

// Capture only the dialog owned by this test process on a disposable runner.
const preview = String.raw`
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out System.Drawing.Rectangle bounds);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  static void Preview(IntPtr window) {
    System.Drawing.Rectangle r;
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    if (pid != Process.GetCurrentProcess().Id || !GetWindowRect(window, out r)
        || window != GetForegroundWindow() || !IsWindowVisible(window)) throw new Exception("dialog");
    using (var picture = new System.Drawing.Bitmap(r.Width - r.X, r.Height - r.Y)) {
      using (var g = System.Drawing.Graphics.FromImage(picture))
        g.CopyFromScreen(r.X, r.Y, 0, 0, picture.Size);
      if (GetForegroundWindow() != window) throw new Exception("foreground");
      var first = picture.GetPixel(0, 0);
      for (int y = 0; y < picture.Height; y += 7)
        for (int x = 0; x < picture.Width; x += 7)
          if (picture.GetPixel(x, y) != first) {
            picture.Save(Environment.GetEnvironmentVariable("PAIR_PREVIEW"), System.Drawing.Imaging.ImageFormat.Png);
            return;
          }
      throw new Exception("empty preview");
    }
  }`;

for (const kind of ["switch", "access", "folder-de", "folder-en"]) {
  test("local session and process for " + kind, { skip: process.env.RUNNER_ENVIRONMENT !== "github-hosted" || !(mac || process.platform === "win32") }, async t => {
    const { Computer } = await import("../../connect/computer.mjs");
    const { prompting } = await import("../../connect/local_prompt.mjs");
    const { say } = await import("../../connect/text.mjs");
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = fs.mkdtempSync(path.join(tmpdir(), "local-window-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const lang = kind.endsWith("en") ? "en" : "de";
    const folder = kind.startsWith("folder");
    const q = new PairQuestions({ lang, account: "alex@example.org", previous: kind === "switch" ? "kim@example.org" : "", number: "4186 0927" });
    const question = folder ? { folder: { text: say("window.folder", lang), button: say("window.allow", lang) } } : q.question(kind);
    const stop = new AbortController();
    const worker = new Computer({ dir });
    worker.start = worker.send = () => assert.fail("unexpected dispatch");
    let opened = false;
    const answer = await openPairWindow(question, { dir, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(20000)]), startup: 16000,
      ready: async () => {
        opened = true;
        assert.ok(prompting(dir));
        for (const action of ["click", "key", "type"]) await assert.rejects(worker.ask(action, {}), { code: "persons" });
        stop.abort();
      },
      start(file, args, opts) {
        if (mac && folder) {
          args[args.length - 1] = args.at(-1)
            .replace("let began = 0", "let shown = 0; let began = 0")
            .replace("began = Date.now();", `
              if (!shown) shown = Date.now();
              if (Date.now() - shown < 750) return;
              began = Date.now();
              try {
                const view = panel.contentView;
                const image = view.bitmapImageRepForCachingDisplayInRect(view.bounds);
                view.cacheDisplayInRectToBitmapImageRep(view.bounds, image);
                const out = $.NSProcessInfo.processInfo.environment.objectForKey("PAIR_PREVIEW");
                image.representationUsingTypeProperties(4, $()).writeToFileAtomically(out, true);
              } catch (error) { console.log("No folder preview"); }`);
        } else if (folder) {
          const script = Buffer.from(args.at(-1), "base64").toString("utf16le")
            .replace("System.Windows.Forms -TypeDefinition", "System.Windows.Forms,System.Drawing -TypeDefinition")
            .replace("public static class FolderChoice {", "public static class FolderChoice {" + preview)
            // Let the Explorer controls finish painting on the dialog thread.
            .replace("age.Start();", "if (opening.ElapsedMilliseconds < 1000) return; age.Start(); Preview(window);")
            .replace(/if \(-not \[Environment\]::UserInteractive.*$/m, "")
            .replace("if (![LocalSeat]::Active", "if (-not [Environment]::UserInteractive -or $session -eq 0) { [Console]::WriteLine('away'); exit }\nif (![LocalSeat]::Active");
          args[args.length - 1] = Buffer.from(script, "utf16le").toString("base64");
        }
        return spawn(file, args, { ...opts, env: { ...process.env, PAIR_PREVIEW: path.resolve("pair-" + kind + ".png") }, stdio: ["pipe", "pipe", "inherit"] });
      } });
    assert.ok(!prompting(dir));
    if (answer === "away" || (!folder && answer === null && !mac)) return t.skip("no active local desktop");
    assert.ok(opened);
    assert.equal(answer, "cancel");
  });
}
