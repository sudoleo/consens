import Testing
import UIKit
import WebKit

@testable import Consens

@MainActor @Suite struct ChatComposerTests {
    @Test func aSoftWrapKeepsTheWideLineUntilItFitsBetweenTheButtons() throws {
        let chat = ChatSession(page: WebPage(), origin: try #require(URL(string: "https://consens.io")))
        let dock = ChatComposer.Dock(chat: chat)
        dock.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        dock.update(nil, launching: true)
        let field = try #require(chat.field)
        func enter(_ text: String) -> CGRect {
            field.text = text
            dock.textViewDidChange(field)
            // This dock has no window to schedule its constraint pass.
            dock.setNeedsLayout()
            dock.layoutIfNeeded()
            return field.convert(field.bounds, to: dock)
        }
        let compact = enter("")
        let font = try #require(field.font)
        let advance = ("M" as NSString).size(withAttributes: [.font: font]).width
        let line = String(repeating: "M", count: Int(compact.width / advance) + 2)
        let wide = enter(line)
        #expect(wide.width > compact.width)
        #expect(abs(wide.maxY - compact.minY - 1) < 0.5)
        #expect(enter(line + "M").width == wide.width)
        #expect(enter("Hallo 👋") == compact)
        #expect(enter("A\n").width == wide.width)
        let long = enter(String(repeating: "Zeile\n", count: 15))
        #expect(long.width == wide.width)
        #expect(field.isScrollEnabled)
        #expect(enter("") == compact)
        #expect(!field.isScrollEnabled)
        #expect(field.contentOffset == .zero)
    }
}
