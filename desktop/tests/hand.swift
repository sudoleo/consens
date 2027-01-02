// Eyes and hands of the rehearsal on a Mac (rehearse.mjs):
//   hand windows <pid>       every window of that process on the screen: id x y width height
//   hand front 0             the process of the active app, which gets what is typed
//   hand click <x> <y>
//   hand picture <id> <file>
//   hand edges <file>        whether the window in that picture has one colour up to both sides: even, striped
//   hand display <w> <h>     switches the main screen to the largest size that fits there, until the session ends, and says which it has then
//   hand screen <file>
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
  let bitmap = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: args[2])))!
  let width = bitmap.pixelsWide
  var dark = 0, light = 0, samples = 0
  for y in (width * 18 / 100)...(width * 26 / 100) {
    for x in (width * 45 / 100)...(width * 55 / 100) {
      let shade = bitmap.colorAt(x: x, y: y)!.usingColorSpace(.sRGB)!.brightnessComponent
      if shade < 0.3 { dark += 1 }
      if shade > 0.97 { light += 1 }
      samples += 1
    }
  }
  print(dark > samples / 4 && light > samples / 25 ? "consens" : "missing")
case "finder":
  // Sample the title bar away from the title, buttons and transparent window shadow.
  let bitmap = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: args[2])))!
  let title = bitmap.colorAt(x: bitmap.pixelsWide / 3, y: bitmap.pixelsHigh * 52 / 480)!.usingColorSpace(.sRGB)!
  print(title.brightnessComponent < 0.55 ? "dark" : "light")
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
case "screen": try photograph([args[2]])
default: exit(2)
}
