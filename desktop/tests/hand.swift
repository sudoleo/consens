// Eyes and hands of the rehearsal on a Mac (rehearse.mjs):
//   hand windows <pid>       every window of that process on the screen: id x y width height
//   hand front 0             the process of the active app, which gets what is typed
//   hand click <x> <y>
//   hand picture <id> <file>
//   hand screen <file>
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
case "screen": try photograph([args[2]])
default: exit(2)
}
