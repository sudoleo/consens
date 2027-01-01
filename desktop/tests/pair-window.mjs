/** Build the actual controls off screen, also on the Windows runner without a login session. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

import { PairQuestions } from "../../connect/pair_questions.mjs";
import { openPairWindow } from "../../connect/pair_window.mjs";

const mac = process.platform === "darwin";
const appKit = `
  if (buttons.some(b => b.enabled || ObjC.unwrap(b.keyEquivalent))) throw Error("default");
  if (buttons.some(b => b.intrinsicContentSize.width > b.frame.size.width)) throw Error("clipped button");
  if (buttons.some((b,i) => ObjC.unwrap(b.title) !== q.buttons[i].label)) throw Error("button text");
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
  for (const kind of ["account", "switch", "access", "all", "legacy", "switch-legacy"]) {
    for (const mode of ["light", "dark"]) {
      test(lang + " " + kind + " " + mode, { skip: !mac && process.platform !== "win32" }, async () => {
        const pair = Object.assign(new PairQuestions({ lang }), { name: mac ? "Safari" : "Edge", number: kind.endsWith("legacy") ? "" : "4186 0927",
          account: "alex@example.org", previous: kind.startsWith("switch") ? "kim@example.org" : "" });
        const question = pair.question(kind);
        assert.match(question.title, /\?$/);
        assert.ok(question.buttons.every(b => b.label && !/^(?:yes|no|ja|nein|ok)$/i.test(b.label)));
        const answer = await openPairWindow(question, { signal: AbortSignal.timeout(20000), startup: 18000,
          ready: async () => {}, start(file, args, opts) {
            const script = mac ? args.at(-1) : Buffer.from(args.at(-1), "base64").toString("utf16le");
            // Never enter the modal loop or touch another window, even on a developer machine.
            if (mac) {
              const style = mode === "dark" ? "DarkAqua" : "Aqua";
              args[args.length - 1] = script.split("  app.finishLaunching;")[0]
                .replace("win.title", "win.appearance = $.NSAppearance.appearanceNamed($.NSAppearanceName" + style + "); win.title")
                .replace("const stop = () => app.stopModal", "let stops = 0; const stop = () => { stops++; }") + appKit;
            } else {
              const controls = script.slice(script.indexOf("Add-Type"), script.indexOf("[void]$win.ShowDialog()"))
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
