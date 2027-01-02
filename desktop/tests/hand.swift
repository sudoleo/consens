// Eyes and hands of the rehearsal on a Mac (rehearse.mjs):
//   hand windows <pid>       every window of that process on the screen: id x y width height
//   hand front 0             the process of the active app, which gets what is typed
//   hand click <x> <y>
//   hand picture <id> <file>
//   hand edges <file>        whether the window in that picture has one colour up to both sides: even, striped
//   hand screen <file>
//   hand usage <pid>         memory in bytes as Activity Monitor counts it, processor time in seconds
import AppKit
import CoreGraphics
import Foundation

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
