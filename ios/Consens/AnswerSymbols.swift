import UIKit
import WebKit

/// An answer can move while a finger is scrolling or the text is streaming.
/// Its actions stay in WebKit's scroll view, with the system's glyphs drawn
/// once locally. A missing symbol leaves the entire SVG row intact.
enum AnswerSymbols {
    private static let masks = Task.detached { () -> [String: String]? in
        let names = [
            "copy": "square.on.square", "share": "square.and.arrow.up", "notes": "bubble.left",
            "sources": "link", "watch": "eye", "watching": "eye.fill", "more": "ellipsis",
            "clear": "checkmark", "answers": "bubble.left.and.bubble.right", "differences": "arrow.triangle.branch",
            "branch": "arrow.turn.down.right", "side": "bubble.right", "listen": "speaker.wave.2",
        ]
        let configuration = UIImage.SymbolConfiguration(pointSize: 16, weight: .regular)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let size = CGSize(width: 22, height: 22)
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        var result: [String: String] = [:]
        for (key, name) in names {
            guard let icon = UIImage(systemName: name, withConfiguration: configuration) else { return nil }
            let scale = min(1, 21 / max(icon.size.width, icon.size.height))
            let width = icon.size.width * scale
            let height = icon.size.height * scale
            let rect = CGRect(x: (22 - width) / 2, y: (22 - height) / 2, width: width, height: height)
            result[key] = renderer.pngData { _ in icon.draw(in: rect) }.base64EncodedString()
        }
        return result
    }

    static func install(in page: WebPage, origin: String) async {
        guard let icons = await masks.value else { return }
        _ = try? await page.callJavaScript(
            """
            if (location.origin !== new URL(origin).origin || location.pathname !== "/app") return;
            const root = document.documentElement;
            for (const [key, mask] of Object.entries(icons)) {
                root.style.setProperty("--answer-icon-" + key, "url(data:image/png;base64," + mask + ")");
            }
            root.classList.add("native-answer-icons");
            """,
            arguments: ["origin": origin, "icons": icons], contentWorld: .defaultClient)
    }
}
