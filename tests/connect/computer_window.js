// A window with one of everything, for computer.real.mjs on a Mac. It writes how
// its parts stand into the file it is given.
ObjC.import("AppKit");
function run([file]) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(0);
  const counts = { presses: 0, doubles: 0, rights: 0, saves: 0 };
  const parts = {};
  ObjC.registerSubclass({
    name: "Hears", methods: {
      "press:": { types: ["void", ["id"]], implementation() { counts.presses += 1; } },
      "save:": { types: ["void", ["id"]], implementation() { counts.saves += 1; } },
      "tick:": {
        types: ["void", ["id"]], implementation() {
          const say = (field) => ObjC.unwrap(field.stringValue);
          const now = { ...counts, agree: Number(parts.agree.state) === 1, name: say(parts.name), secret: say(parts.secret), notes: ObjC.unwrap(parts.notes.string), color: ObjC.unwrap(parts.color.titleOfSelectedItem), volume: Number(parts.volume.doubleValue), top: Number(parts.scroll.contentView.bounds.origin.y) };
          $(JSON.stringify(now)).writeToFileAtomicallyEncodingError(file, true, 4, $());
        },
      },
    },
  });
  ObjC.registerSubclass({
    name: "Pad", superclass: "NSView", methods: {
      "mouseDown:": { types: ["void", ["id"]], implementation(event) { if (Number(event.clickCount) === 2) counts.doubles += 1; } },
      "rightMouseDown:": { types: ["void", ["id"]], implementation() { counts.rights += 1; } },
      "isAccessibilityElement": { types: ["bool", []], implementation() { return true; } },
      "accessibilityRole": { types: ["id", []], implementation() { return $("AXGroup"); } },
      "accessibilityLabel": { types: ["id", []], implementation() { return $("Pad"); } },
    },
  });
  const hears = $.Hears.alloc.init;
  const at = (x, y, w, h) => $.NSMakeRect(x, y, w, h);
  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(at(300, 300, 560, 420), 15, 2, false);
  window.title = "consens test window";
  const put = (view, name) => { if (name) view.setAccessibilityLabel(name); window.contentView.addSubview(view); return view; };
  const button = $.NSButton.buttonWithTitleTargetAction("Press me", hears, "press:");
  button.frame = at(20, 370, 120, 32);
  put(button);
  parts.agree = $.NSButton.checkboxWithTitleTargetAction("Agree", $(), $());
  parts.agree.frame = at(160, 375, 100, 22);
  put(parts.agree);
  parts.name = put($.NSTextField.alloc.initWithFrame(at(20, 330, 240, 24)), "Name");
  parts.name.stringValue = "old";
  parts.secret = put($.NSSecureTextField.alloc.initWithFrame(at(20, 295, 240, 24)), "Secret");
  // Set by hand, the order of the tabulator stays. macOS works out its own only without this.
  window.initialFirstResponder = parts.name;
  parts.name.nextKeyView = parts.secret;
  parts.color = put($.NSPopUpButton.alloc.initWithFramePullsDown(at(20, 255, 160, 28), false), "Color");
  for (const one of ["Red", "Green", "Blue"]) parts.color.addItemWithTitle(one);
  parts.volume = put($.NSSlider.alloc.initWithFrame(at(20, 220, 240, 24)), "Volume");
  parts.volume.maxValue = 100;
  const pad = $.Pad.alloc.initWithFrame(at(20, 20, 240, 180));
  pad.wantsLayer = true;
  pad.layer.backgroundColor = $.NSColor.systemTealColor.CGColor;
  put(pad);
  const notes = $.NSTextView.scrollableTextView;
  notes.frame = at(290, 240, 250, 160);
  parts.notes = notes.documentView;
  parts.notes.setAccessibilityLabel("Notes");
  for (const each of ["AutomaticSpellingCorrection", "AutomaticQuoteSubstitution", "AutomaticDashSubstitution", "AutomaticTextReplacement"]) parts.notes[`set${each}Enabled`](false);
  put(notes);
  parts.scroll = $.NSScrollView.alloc.initWithFrame(at(290, 20, 250, 200));
  parts.scroll.hasVerticalScroller = true;
  const rows = $.NSStackView.alloc.initWithFrame(at(0, 0, 230, 1500));
  rows.orientation = 1;
  rows.setFrameSize($.NSMakeSize(230, 1500));
  const list = $.NSView.alloc.initWithFrame(at(0, 0, 230, 1500));
  for (let i = 0; i < 60; i += 1) {
    const row = $.NSTextField.labelWithString(`Row ${60 - i}`);
    row.frame = at(6, i * 25, 200, 20);
    list.addSubview(row);
  }
  parts.scroll.documentView = list;
  put(parts.scroll);
  list.scrollPoint($.NSMakePoint(0, 1300));
  const bar = $.NSMenu.alloc.init;
  for (const [title, items] of [["Test", []], ["File", [["Save…", "save:", "s"]]], ["Edit", [["Undo", "undo:", "z"], ["Cut", "cut:", "x"], ["Copy", "copy:", "c"], ["Paste", "paste:", "v"], ["Select All", "selectAll:", "a"]]]]) {
    const item = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, $(), "");
    const menu = $.NSMenu.alloc.initWithTitle(title);
    for (const [name, action, key] of items) { const entry = menu.addItemWithTitleActionKeyEquivalent(name, action, key); if (action === "save:") entry.target = hears; }
    item.submenu = menu;
    bar.addItem(item);
  }
  app.mainMenu = bar;
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(0.1, hears, "tick:", $(), true);
  window.makeKeyAndOrderFront($());
  app.activateIgnoringOtherApps(true);
  app.run;
}
