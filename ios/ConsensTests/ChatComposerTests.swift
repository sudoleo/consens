import ConsensKit
import Testing
import UIKit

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
        let chat = ChatSession()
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
        let chat = ChatSession()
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
            return try #require(field.superview).convert(field.superview!.bounds, to: dock).maxY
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

    @Test func theStartHasRoomForTwoLinesAndSaysWhoChecks() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        dock.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        let field = try #require(chat.field)
        let glass = try #require(field.superview)
        let row = try #require(dock.subviews.compactMap { $0 as? ReviewersRow }.first)
        func layout(
            _ surface: ChatControls.Surface = .start, submit: ChatControls.Submit = .disabled,
            providers: String = "anthropic,deepseek", reviewers: String = "2 KIs prüfen mit",
            named: String = "Claude und DeepSeek prüfen mit", launching: Bool = false
        ) throws -> CGRect {
            let json = """
                {"channel":"test","revision":0,"focus":0,"surface":"\(surface.rawValue)","language":"de",
                 "text":"","placeholder":"Frag, was du willst","title":"","model":"","newChat":false,
                 "editable":true,"attach":true,"dictate":true,"guest":false,"submit":"\(submit.rawValue)",
                 "reviewers":"\(reviewers)","named":"\(named)","providers":"\(providers)"}
                """
            let controls = try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8))
            dock.update(launching ? nil : controls, launching: launching, start: launching ? controls : nil)
            // This dock has no window to schedule its passes.
            for _ in 0..<2 {
                dock.setNeedsLayout()
                dock.layoutIfNeeded()
            }
            return glass.convert(glass.bounds, to: dock)
        }
        func words() -> String? {
            let line = row.subviews.compactMap { $0 as? UIStackView }.first
            return line?.arrangedSubviews.compactMap { $0 as? UILabel }.first?.text
        }
        func takesTap() -> Bool {
            dock.hitTest(CGPoint(x: row.frame.minX + 30, y: row.frame.midY), with: nil) === row
        }

        // The remembered start already has the shape and the words, but its
        // menu comes from a page that is not there yet.
        let launch = try layout(launching: true)
        #expect(launch.height == 120)
        #expect(words() == "Claude und DeepSeek prüfen mit")
        #expect(row.isEnabled && !takesTap())
        let start = try layout()
        #expect(start == launch)
        #expect(takesTap() && row.menu != nil)
        #expect(row.frame.maxX <= start.maxX && row.frame.height >= 44)
        // Demo, Send and Stop never narrow the text.
        let width = field.bounds.width
        for action in [ChatControls.Submit.demo, .send, .stop] {
            #expect(try layout(submit: action) == start)
            #expect(field.bounds.width == width)
        }
        // Two lines fit without a move, a third one grows the field.
        field.text = "Zwei\nZeilen"
        dock.textViewDidChange(field)
        #expect(try layout() == start)
        #expect(takesTap())
        field.text = "Zwei\nZeilen\nund noch eine"
        dock.textViewDidChange(field)
        #expect(try layout().height > start.height)
        // The handle of a long draft takes the row's place.
        field.text = String(repeating: "Zeile\n", count: 14)
        dock.textViewDidChange(field)
        _ = try layout()
        #expect(!row.isEnabled && !takesTap())
        field.text = ""
        dock.textViewDidChange(field)

        // Names that do not fit give way to their number.
        let all = "openai,anthropic,gemini,grok,deepseek,mistral"
        _ = try layout(providers: all, reviewers: "6 KIs prüfen mit", named: "")
        #expect(words() == "6 KIs prüfen mit" && row.frame.maxX <= start.maxX)
        dock.frame.size.width = 320
        _ = try layout()
        #expect(row.frame.maxX <= 304)
        dock.frame.size.width = 402
        _ = try layout(providers: "", reviewers: "Prüfer aus", named: "")
        #expect(words() == "Prüfer aus" && takesTap())

        #expect(try layout(.thread).height == 50)
        #expect(!row.isEnabled && !takesTap())
        #expect(try layout() == start)
    }

    @Test func aSoftWrapKeepsTheWideLineUntilItFitsBetweenTheButtons() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        dock.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        let json = """
            {"channel":"test","revision":0,"focus":0,"surface":"thread","language":"de",
             "text":"","placeholder":"Frage","title":"","model":"","newChat":false,"editable":true,
             "attach":true,"dictate":false,"guest":false,"submit":"disabled"}
            """
        dock.update(try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8)), launching: false)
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
