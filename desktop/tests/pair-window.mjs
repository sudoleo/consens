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
        if (["change", "off", "auto", "whole"].includes(kind)) Object.assign(pair, { changing: true, most: "folder", auto: kind === "off" });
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
