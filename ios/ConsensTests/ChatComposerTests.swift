import ConsensKit
import Testing
import UIKit
import WebKit

@testable import Consens

@MainActor @Suite struct ChatComposerTests {
    @Test func aReversingPullHasTwoStableStopsAndSoftLimits() {
        let stops = DraftStops(compact: 120, open: 320)
        #expect(!stops.shouldOpen(220, wasOpen: false))
        #expect(stops.shouldOpen(245, wasOpen: false))
        #expect(stops.shouldOpen(205, wasOpen: true))
        #expect(!stops.shouldOpen(195, wasOpen: true))
        #expect(stops.following(256) == 256)
        #expect((110..<120).contains(stops.following(-300)))
        #expect((320..<330).contains(stops.following(620)))
        #expect(stops.position(90) == 0 && stops.position(440) == 1)
    }

    @Test func anExpandedDraftKeepsTheFieldAndSelectionAndYieldsToTheTray() throws {
        let chat = ChatSession(page: WebPage(), origin: try #require(URL(string: "https://consens.io")))
        let dock = ChatComposer.Dock(chat: chat)
        dock.frame = CGRect(x: 0, y: 0, width: 375, height: 812)
        let field = try #require(chat.field)
        func layout(tray: Int = 0) throws {
            let json = """
                {"channel":"test","revision":0,"focus":0,"surface":"thread","language":"de",
                 "text":"","placeholder":"Frage","title":"","model":"","newChat":false,"editable":true,
                 "attach":true,"dictate":true,"guest":false,"submit":"send","trayHeight":\(tray)}
                """
            dock.update(try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8)), launching: false)
            dock.setNeedsLayout()
            dock.layoutIfNeeded()
            dock.layoutIfNeeded()
        }
        try layout()
        let handle = try #require(dock.subviews.compactMap { $0 as? DraftHandle }.first)
        #expect(handle.isHidden)
        field.text = "Zwei\nZeilen"
        dock.textViewDidChange(field)
        try layout()
        #expect(handle.isHidden)
        let text = String(repeating: "Wien 🚞\n", count: 12)
        field.text = text
        dock.textViewDidChange(field)
        try layout()
        let range = NSRange(location: 2, length: 5)
        field.selectedRange = range
        let compact = field.frame.height
        #expect(!handle.isHidden && handle.bounds.height >= 44)
        #expect(dock.hitTest(CGPoint(x: handle.frame.midX, y: handle.frame.minY + 1), with: nil) === handle)
        #expect(field.isScrollEnabled)
        func resize() throws {
            UIView.performWithoutAnimation { handle.sendActions(for: .touchUpInside) }
            try layout()
        }
        try resize()
        #expect(field.frame.height > compact)
        #expect(!field.isScrollEnabled)
        #expect(field === chat.field && field.selectedRange == range)
        #expect(field.text == text)
        let tall = field.frame.height
        try layout(tray: 350)
        #expect(field.frame.height < tall)
        #expect(field.frame.height > compact)
        try resize()
        #expect(field.frame.height == compact)
        #expect(field.isScrollEnabled)
        #expect(field.selectedRange == range)
        try layout(tray: 650)
        #expect(handle.isHidden)
        #expect(field.text == text && field === chat.field)
    }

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
