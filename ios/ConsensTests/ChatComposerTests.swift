import ConsensKit
import Testing
import UIKit
import WebKit

@testable import Consens

@MainActor @Suite struct ChatComposerTests {
    @Test func switchingTabsKeepsTheEditorAboveTheBar() throws {
        let chat = ChatSession(page: WebPage(), origin: try #require(URL(string: "https://consens.io")))
        let dock = ChatComposer.Dock(chat: chat)
        dock.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        let field = try #require(chat.field)
        func position(_ surface: ChatControls.Surface) throws -> CGFloat {
            let json = """
                {"channel":"test","revision":0,"focus":0,"surface":"\(surface.rawValue)","language":"de",
                 "text":"","placeholder":"Frage","title":"","model":"","newChat":false,"editable":true,
                 "attach":true,"dictate":true,"guest":false,"submit":"disabled"}
                """
            let controls = try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8))
            dock.update(controls, launching: false)
            dock.setNeedsLayout()
            dock.layoutIfNeeded()
            #expect(dock.isHidden == !controls.visible)
            return field.convert(field.bounds, to: dock).maxY
        }
        let start = try position(.start)
        for surface in [ChatControls.Surface.covered, .web, .start] {
            #expect(try position(surface) == start)
        }
        let thread = try position(.thread)
        #expect(thread - start == CGFloat(BridgeManifest.current.tabBarHeight))
        #expect(try position(.covered) == thread)
        #expect(try position(.start) == start)
    }

    @Test func demoLabelOnlyBorrowsSpaceFromTheEmptyField() throws {
        let chat = ChatSession(page: WebPage(), origin: try #require(URL(string: "https://consens.io")))
        let dock = ChatComposer.Dock(chat: chat)
        dock.frame = CGRect(x: 0, y: 0, width: 375, height: 812)
        let field = try #require(chat.field)
        func width(_ action: ChatControls.Submit) throws -> CGFloat {
            let json = """
                {"channel":"test","revision":0,"focus":0,"surface":"start","language":"de",
                 "text":"","placeholder":"Frag, was du willst","title":"","model":"","newChat":false,
                 "editable":true,"attach":true,"dictate":false,"guest":true,"submit":"\(action.rawValue)"}
                """
            let controls = try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8))
            dock.update(controls, launching: false)
            dock.setNeedsLayout()
            dock.layoutIfNeeded()
            #expect(field === chat.field)
            return field.bounds.width
        }
        let demo = try width(.demo)
        #expect(demo >= 150)
        let typing = try width(.send)
        #expect(typing > demo + 30)
        #expect(try width(.stop) == typing)
        #expect(try width(.disabled) == typing)
        #expect(try width(.demo) == demo)
    }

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
