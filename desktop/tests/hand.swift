// Eyes and hands of the rehearsal on a Mac (rehearse.mjs):
//   hand windows <pid>       every window of that process on the screen: id x y width height
//   hand front 0             the process of the active app, which gets what is typed
//   hand click <x> <y>
//   hand picture <id> <file>
//   hand edges <file>        whether the window in that picture has one colour up to both sides: even, striped
//   hand display <w> <h>     switches the main screen to the largest size that fits there, until the session ends, and says which it has then
//   hand screen <file>
//   hand follow <pid>        until that process ends: how long its windows and those of its children stayed the same, as "milliseconds count", one line per change
//   hand hold <pid> <name>   stops the next child of that name and says its pid
//   hand spoken <pid>        what VoiceOver finds in its windows: role and text
//   hand still <on|off>      whether macOS now reduces motion, after asking it to
//   hand usage <pid>         memory in bytes as Activity Monitor counts it, processor time in seconds
import AppKit
import CoreGraphics
import Foundation
import Vision

let args = CommandLine.arguments
func photograph(_ how: [String]) throws -> Never {
  let camera = Process()
  camera.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  camera.arguments = ["-x"] + how
  try camera.run()
  camera.waitUntilExit()
  exit(camera.terminationStatus)
}

func children(of parent: Int32) -> [Int32] {
  var found = [Int32](repeating: 0, count: 256)
  let count = proc_listchildpids(parent, &found, Int32(found.count * MemoryLayout<Int32>.size))
  return Array(found.prefix(max(0, Int(count))))
}
func name(of pid: Int32) -> String {
  var bytes = [CChar](repeating: 0, count: 256)
  return proc_name(pid, &bytes, 256) > 0 ? String(cString: bytes) : ""
}
func now() -> Int { Int(DispatchTime.now().uptimeNanoseconds / 1_000_000) }

switch args.count > 2 ? args[1] : "" {
case "windows":
  for window in CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [] {
    guard window["kCGWindowOwnerPID"] as? Int == Int(args[2]), let id = window["kCGWindowNumber"] as? Int, let place = window["kCGWindowBounds"] as? [String: Double] else { continue }
    if place["Width"]! > 200 { print(id, place["X"]!, place["Y"]!, place["Width"]!, place["Height"]!) }
  }
case "front": print(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0)
case "click":
  let point = CGPoint(x: Double(args[2])!, y: Double(args[3])!)
  for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(80_000)
  }
case "picture": try photograph(["-l\(args[2])", args[3]])
case "icon":
  // Alert screenshots include the window shadow. In the center of the
  // icon, the white mark and the dark tile must both be visible.
  // macOS 15 draws it in the middle, macOS 26 on the left.
  let bitmap = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: args[2])))!
  let width = bitmap.pixelsWide
  let drawn = [45, 21].contains { left in
    var dark = 0, light = 0, samples = 0
    for y in (width * 18 / 100)...(width * 26 / 100) {
      for x in (width * left / 100)...(width * (left + 10) / 100) {
        let shade = bitmap.colorAt(x: x, y: y)!.usingColorSpace(.sRGB)!.brightnessComponent
        if shade < 0.3 { dark += 1 }
        if shade > 0.97 { light += 1 }
        samples += 1
      }
    }
    return dark > samples / 4 && light > samples / 25
  }
  print(drawn ? "consens" : "missing")
case "finder":
  // Sample the title bar away from the title, buttons and transparent window shadow.
  let bitmap = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: args[2])))!
  let title = bitmap.colorAt(x: bitmap.pixelsWide / 3, y: bitmap.pixelsHigh * 52 / 480)!.usingColorSpace(.sRGB)!
  print(title.brightnessComponent < 0.55 ? "dark" : "light")
case "shade":
  // Just inside the left edge, where no text stands.
  let bitmap = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: args[2])))!
  let y = bitmap.pixelsHigh / 2
  let edge = (0..<bitmap.pixelsWide).first { bitmap.colorAt(x: $0, y: y)!.alphaComponent > 0.99 }!
  print(bitmap.colorAt(x: edge + 8, y: y)!.usingColorSpace(.sRGB)!.brightnessComponent < 0.5 ? "dark" : "light")
case "text", "targets":
  // A valid image and a saved Finder window do not prove that Finder drew the instructions.
  let words = VNRecognizeTextRequest()
  words.recognitionLanguages = ["de-DE", "en-US"]
  try VNImageRequestHandler(url: URL(fileURLWithPath: args[2]), options: [:]).perform([words])
  for line in words.results ?? [] {
    if let text = line.topCandidates(1).first?.string {
      if args[1] == "targets" {
        print("\(line.boundingBox.midX) \(1 - line.boundingBox.midY):\(text)")
      } else {
        print(text)
      }
    }
  }
case "display":
  let screen = CGMainDisplayID()
  let wish = (width: Int(args[2])!, height: Int(args[3])!)
  let all = CGDisplayCopyAllDisplayModes(screen, [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as! [CGDisplayMode]
  let fits = all.filter { $0.width <= wish.width && $0.height <= wish.height && $0.isUsableForDesktopGUI() }
  if let mode = fits.max(by: { $0.width * $0.height < $1.width * $1.height }) {
    var change: CGDisplayConfigRef?
    CGBeginDisplayConfiguration(&change)
    CGConfigureDisplayWithDisplayMode(change, screen, mode, nil)
    if CGCompleteDisplayConfiguration(change, .forSession) != .success { exit(1) }
  }
  let sizes = Set(all.map { "\($0.width)x\($0.height)" }).sorted().joined(separator: " ")
  FileHandle.standardError.write("This screen can have \(sizes)\n".data(using: .utf8)!)
  let now = CGDisplayBounds(screen)
  print(Int(now.width), Int(now.height))
case "edges":
  let bitmap = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: args[2])))!
  let y = bitmap.pixelsHigh * 3 / 10
  let window = (0..<bitmap.pixelsWide).filter { bitmap.colorAt(x: $0, y: y)!.alphaComponent > 0.99 }
  let shade = { (x: Int) in bitmap.colorAt(x: x, y: y)!.usingColorSpace(.sRGB)!.brightnessComponent }
  // A scroll bar is 15 points wide, and no text begins before 36.
  let (left, right) = (window.first!, window.last!)
  let even = [(left + 8, left + 25), (right - 8, right - 25)].allSatisfy { abs(shade($0) - shade($1)) < 0.01 }
  print(even ? "even" : "striped")
case "usage":
  var used = rusage_info_v2()
  let read = withUnsafeMutablePointer(to: &used) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(Int32(args[2])!, RUSAGE_INFO_V2, $0) } }
  if read != 0 { exit(1) }
  var clock = mach_timebase_info()
  mach_timebase_info(&clock)
  print(used.ri_phys_footprint, Double(used.ri_user_time + used.ri_system_time) * Double(clock.numer) / Double(clock.denom) / 1e9)
case "follow":
  let parent = Int32(args[2])!
  var last = -1
  var since = now()
  while kill(parent, 0) == 0 && name(of: parent) != "" {
    let family = Set([parent] + children(of: parent))
    let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).filter { window in
      guard let owner = window["kCGWindowOwnerPID"] as? Int, let place = window["kCGWindowBounds"] as? [String: Double] else { return false }
      return family.contains(Int32(owner)) && place["Width"]! > 200
    }
    if windows.count != last {
      if last >= 0 { print(now() - since, last) }
      last = windows.count
      since = now()
    }
    usleep(25_000)
  }
  print(now() - since, last)
case "hold":
  let end = now() + 120_000
  while now() < end {
    if let child = children(of: Int32(args[2])!).first(where: { name(of: $0) == args[3] }), kill(child, SIGSTOP) == 0 {
      print(child)
      exit(0)
    }
    usleep(1_000)
  }
  exit(1)
case "spoken":
  func read(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
  }
  func walk(_ element: AXUIElement) {
    let text = [kAXValueAttribute, kAXDescriptionAttribute, kAXTitleAttribute].compactMap { read(element, $0) as? String }.first { !$0.isEmpty } ?? ""
    print(read(element, kAXRoleAttribute) as? String ?? "?", text)
    for child in read(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] { walk(child) }
  }
  for window in read(AXUIElementCreateApplication(Int32(args[2])!), kAXWindowsAttribute) as? [AXUIElement] ?? [] { walk(window) }
case "still":
  // A setting of whoever sits at this Mac.
  guard ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted" else { exit(3) }
  let change = Process()
  change.executableURL = URL(fileURLWithPath: "/usr/bin/defaults")
  change.arguments = ["write", "com.apple.universalaccess", "reduceMotion", "-bool", args[2] == "on" ? "true" : "false"]
  try change.run()
  change.waitUntilExit()
  DistributedNotificationCenter.default().postNotificationName(.init("com.apple.universalaccess.reduceMotion"), object: nil, userInfo: nil, deliverImmediately: true)
  RunLoop.main.run(until: Date(timeIntervalSinceNow: 1))
  print(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? "on" : "off")
case "screen": try photograph([args[2]])
default: exit(2)
}
