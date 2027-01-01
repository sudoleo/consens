import AppKit

// The app itself is Finder's only clickable item, at the center of the clear space.
let image = NSImage(size: NSSize(width: 560, height: 368))
for scale in [1, 2] {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 560 * scale, pixelsHigh: 368 * scale,
                                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    bitmap.size = image.size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    let rect = NSRect(origin: .zero, size: image.size)
    NSGradient(starting: .white, ending: NSColor(srgbRed: 0.94, green: 0.96, blue: 1, alpha: 1))!.draw(in: rect, angle: -90)
    let ink = NSColor(srgbRed: 0.08, green: 0.12, blue: 0.2, alpha: 1)
    let detail = NSColor(srgbRed: 0.27, green: 0.32, blue: 0.41, alpha: 1)
    func line(_ text: String, y: CGFloat, size: CGFloat, weight: NSFont.Weight, color: NSColor) {
        let style: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color]
        let extent = text.size(withAttributes: style)
        precondition(extent.width < rect.width - 30)
        text.draw(at: NSPoint(x: (rect.width - extent.width) / 2, y: rect.height - y - extent.height / 2), withAttributes: style)
    }
    // Finder draws the file name in black or white according to the user's appearance.
    NSColor(srgbRed: 0.46, green: 0.46, blue: 0.46, alpha: 1).setFill()
    NSBezierPath(roundedRect: NSRect(x: 237, y: 118, width: 86, height: 26), xRadius: 13, yRadius: 13).fill()
    line("Doppelklick auf consens", y: 45, size: 23, weight: .semibold, color: ink)
    line("Double-click consens", y: 74, size: 18, weight: .medium, color: detail)
    line("Die App kopiert sich selbst in „Programme“.", y: 286, size: 16, weight: .medium, color: ink)
    line("The app copies itself to Applications.", y: 311, size: 15, weight: .regular, color: detail)
    NSGraphicsContext.restoreGraphicsState()
    image.addRepresentation(bitmap)
}
try image.tiffRepresentation!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
