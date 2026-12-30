import ConsensKit
import Testing
import UIKit

@testable import Consens

@MainActor @Suite struct ChatComposerTests {
    @Test func helpersRideWithTheFieldAndLeaveTheJumpButtonFree() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        let glass = try #require(chat.field?.superview?.superview)
        let tray = try #require(dock.subviews.compactMap { $0 as? HelperTray }.first)
        let jump = try #require(dock.subviews.first { $0.accessibilityIdentifier == "chat.latest" })
        func render(_ open: Bool) throws {
            let height = open ? 90 : 38
            let json = """
                {"channel":"test","revision":0,"focus":0,"surface":"thread","language":"de",
                 "text":"","placeholder":"Frage","title":"","model":"","newChat":false,"editable":true,
                 "attach":true,"dictate":true,"guest":false,"submit":"stop","trayHeight":\(height + 8),
                 "latestInset":\(height + 8),"helpers":{"height":\(height),"gap":8,"open":\(open),
                 "summary":"1 Helfer","detail":"","time":"2:14","state":"","rows":[
                 {"id":"00000000000000000000000000000001","title":"Astra","detail":"Prüft die Antwort",
                 "time":"2:14","state":"running","status":"","provider":"openai"}]}}
                """
            let state = try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8))
            #expect(state.presentation.helpers == nil)
            dock.update(state, launching: false)
            dock.layoutIfNeeded()
        }
        try render(false)
        let window = try show(dock)
        defer { window.isHidden = true }
        for open in [true, false] {
            var last = tray.frame.height
            let film = Film(window)
            try render(open)
            try film.play(seconds: 0.25) {
                let shown = try #require(film.frame(of: tray))
                let button = try #require(film.frame(of: jump))
                #expect(abs(shown.height - last) < 5)
                #expect(abs(glass.frame.minY - shown.maxY - 8) < 0.5)
                #expect(abs(shown.minY - button.maxY - 10) < 0.5)
                last = shown.height
            }
            #expect(abs(last - tray.frame.height) < 0.5)
            for offset in [0, 62, 155, 201, 130, 48, 0] {
                dock.frame.size.height = window.bounds.height - CGFloat(offset)
                dock.layoutIfNeeded()
                #expect(!tray.isHidden && tray.frame.height == (open ? 90 : 38))
                #expect(abs(glass.frame.minY - tray.frame.maxY - 8) < 0.5)
                #expect(jump.frame.maxY < tray.frame.minY)
            }
        }
        dock.update(try controls(.thread), launching: false)
        #expect(tray.isHidden)
    }

    @Test(arguments: [false, true], [false, true])
    func planFollowsTheDraftInEveryFrame(expanding: Bool, listed: Bool) throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        let field = try #require(chat.field)
        let glass = try #require(field.superview?.superview)
        let plan = try #require(dock.subviews.compactMap { $0 as? PlanTray }.first)
        let handle = try #require(dock.subviews.compactMap { $0 as? DraftHandle }.first)
        let height = listed ? 127 : 44
        let rows = listed ? #"{"text":"Lesen","status":"in_progress","label":"Läuft: Lesen"}"# : ""
        let json = """
            {"channel":"test","revision":0,"focus":0,"surface":"thread","language":"de",
             "text":"","placeholder":"Frage","title":"","model":"","newChat":false,"editable":true,
             "attach":true,"dictate":true,"guest":false,"submit":"stop","trayHeight":\(height + 8),
             "plan":{"height":\(height),"gap":8,"open":\(listed),"key":"first","summary":"Lesen",
             "label":"Plan","count":"0 / 1","rows":[\(rows)]}}
            """
        let state = try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8))
        #expect(state.presentation.plan == nil)
        dock.update(state, launching: false)
        let window = try show(dock)
        defer { window.isHidden = true }
        field.text = String(repeating: "Wien 🚞\n", count: 40)
        dock.textViewDidChange(field)
        dock.layoutIfNeeded()
        if !expanding { UIView.performWithoutAnimation { handle.sendActions(for: .touchUpInside) } }
        let gap = glass.frame.minY - plan.frame.maxY
        let start = plan.frame.minY
        #expect(!plan.isHidden && plan.frame.height == CGFloat(height))
        #expect(
            dock.hitTest(CGPoint(x: plan.frame.midX, y: plan.frame.maxY - 20), with: nil)?.isDescendant(of: plan)
                == true)
        let film = Film(window)
        handle.sendActions(for: .touchUpInside)
        try film.play(seconds: 0.6) {
            let shown = try #require(film.frame(of: plan))
            let edge = try #require(film.frame(of: glass))
            #expect(abs(edge.minY - shown.maxY - gap) < 0.5)
            #expect(abs(shown.height - CGFloat(height)) < 0.5)
        }
        #expect((plan.frame.minY - start) * (expanding ? -1 : 1) > 40)
        dock.update(try controls(.thread), launching: false)
        #expect(plan.isHidden)
    }

    @Test func aReversingPullHasTwoStableStopsAndSoftLimits() {
        let stops = DraftStops(compact: 120, open: 320)
        #expect(!stops.shouldOpen(220, wasOpen: false))
        #expect(stops.shouldOpen(245, wasOpen: false))
        #expect(stops.shouldOpen(205, wasOpen: true))
        #expect(!stops.shouldOpen(195, wasOpen: true))
        #expect(stops.following(256) == 256)
        #expect((110..<120).contains(stops.following(-300)))
        #expect((320..<330).contains(stops.following(620)))
        #expect(stops.following(323, from: 323) == 323)
        #expect(stops.following(117, from: 117) == 117)
        #expect(stops.following(310, from: 323) == 310)
        #expect(stops.following(130, from: 117) == 130)
        #expect((323..<330).contains(stops.following(620, from: 323)))
        #expect((110..<117).contains(stops.following(-300, from: 117)))
        #expect(stops.position(90) == 0 && stops.position(440) == 1)
    }

    @Test func theSpringTakesOverTheFingersSpeed() {
        let stops = DraftStops(compact: 120, open: 320)
        // Halfway there and on the way: five times the rest per second.
        #expect(stops.push(500, from: 220, open: true) == 5)
        #expect(stops.push(-500, from: 220, open: false) == 5)
        // Let go while moving away from the stop.
        #expect(stops.push(-500, from: 220, open: true) == -5)
        // A flick right before the stop, and one on it.
        #expect(stops.push(3000, from: 310, open: true) == 20)
        #expect(stops.push(3000, from: 320, open: true) == 0)
    }

    @Test(arguments: [false, true])
    func theStartAndAChatTurnIntoEachOtherInOneMotion(back: Bool) throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        let field = try #require(chat.field)
        let glass = try #require(field.superview?.superview)
        func update(_ surface: ChatControls.Surface) throws {
            let hint = surface == .start ? "Frag, was du willst" : "Nachricht an den Agenten..."
            dock.update(try controls(surface, placeholder: hint), launching: false)
        }
        func settle() {
            for _ in 0..<2 {
                dock.setNeedsLayout()
                dock.layoutIfNeeded()
            }
        }
        let question = "Welche Runde lohnt sich ab Monaco im Dezember mit dem Rennrad?"
        try update(back ? .thread : .start)
        let window = try show(dock)
        defer { window.isHidden = true }
        if !back {
            field.text = question
            dock.textViewDidChange(field)
        }
        settle()
        let from = glass.frame
        let film = Film(window)
        // The page takes the question and names the chat in one message.
        if !back { chat.edited("") }
        try update(back ? .start : .thread)
        let to = glass.frame
        #expect(field.text.isEmpty)
        #expect(to.height == (back ? 120 : 50))
        settle()
        #expect(glass.frame == to)

        let hint = try #require(field.superview?.firstLabel)
        #expect(hint.text == (back ? "Frag, was du willst" : "Nachricht an den Agenten..."))
        var last = from.height
        try film.play(seconds: 0.6) {
            let now = try #require(film.frame(of: glass))
            // 5 points at the spring's fastest, on a 120 Hz screen.
            #expect(abs(now.height - last) < 7)
            #expect(back ? now.height >= last - 0.01 : now.height <= last + 0.01)
            last = now.height
            let words = try #require(film.frame(of: hint))
            #expect(now.insetBy(dx: -0.5, dy: -0.5).contains(words))
            #expect(abs(words.width - hint.intrinsicContentSize.width) < 1)
        }
        #expect(abs(last - to.height) < 0.5)
    }

    @Test func anotherTabTakesTheFieldAtOnceAndTheWayBackFadesItIn() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        let field = try #require(chat.field)
        let start = try controls(.start)
        dock.update(start, launching: false)
        let window = try show(dock)
        defer { window.isHidden = true }
        let glass = try #require(field.superview?.superview)
        let place = glass.frame
        let point = CGPoint(x: place.midX, y: place.midY)
        #expect(dock.hitTest(point, with: nil) != nil)

        dock.update(start, launching: false, leaving: true)
        #expect(dock.isHidden && dock.hitTest(point, with: nil) == nil)
        // The page's own word follows, and is no news.
        dock.update(try controls(.covered), launching: false, leaving: true)
        #expect(dock.isHidden && glass.frame == place)

        let film = Film(window)
        dock.update(start, launching: false)
        #expect(!dock.isHidden && dock.hitTest(point, with: nil) != nil)
        #expect(glass.frame == place)
        var shades: [Float] = []
        try film.play(seconds: 0.2) {
            shades.append(try #require(dock.layer.presentation()).opacity)
            #expect(film.frame(of: glass) == place)
        }
        #expect(shades.first == 0 && shades.last == 1)
        #expect(shades == shades.sorted() && Set(shades).count > 8)
    }

    @Test func aLongDraftShowsWholeLinesAndNoFade() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        dock.update(try controls(.thread), launching: false)
        let window = try show(dock)
        defer { window.isHidden = true }
        let field = try #require(chat.field)
        field.text = (1...14).map { "Zeile \($0)" }.joined(separator: "\n")
        dock.textViewDidChange(field)
        dock.layoutIfNeeded()
        #expect(field.isScrollEnabled && field.layer.mask == nil)
        let font = try #require(field.font)
        let line = (font.lineHeight + font.leading).rounded()
        let shown = field.bounds.height / line
        #expect(abs(shown - shown.rounded()) * line < 1.5)
        // Let go halfway through a line: it rests at the edge of one.
        var target = CGPoint(x: 0, y: line * 3 + line * 0.4)
        dock.scrollViewWillEndDragging(field, withVelocity: .zero, targetContentOffset: &target)
        #expect(abs(target.y - line * 3) < 1.5)
        target.y = 10_000
        dock.scrollViewWillEndDragging(field, withVelocity: .zero, targetContentOffset: &target)
        #expect(abs(target.y - (field.contentSize.height - field.bounds.height)) < 0.5)
    }

    @Test(arguments: [false, true], [false, true])
    func aPullTakesOverTheMovingHandleAndTheVisibleText(closing: Bool, afterFlick: Bool) throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        dock.update(try controls(.thread), launching: false)
        let window = try show(dock)
        defer { window.isHidden = true }
        let field = try #require(chat.field)
        let glass = try #require(field.superview?.superview)
        let handle = try #require(dock.subviews.compactMap { $0 as? DraftHandle }.first)
        field.text = String(repeating: "Wien 🚞\n", count: 40)
        dock.textViewDidChange(field)
        dock.layoutIfNeeded()
        if closing { UIView.performWithoutAnimation { handle.sendActions(for: .touchUpInside) } }
        field.contentOffset.y = 185
        let initial = glass.frame.height
        let film = Film(window)
        if afterFlick {
            let direction: CGFloat = closing ? 1 : -1
            dock.pullDraft(.began, translation: 0)
            dock.pullDraft(.changed, translation: direction * 80)
            dock.pullDraft(.ended, translation: direction * 80, velocity: direction * 4400)
            film.seek(to: 0.175)
        } else {
            handle.sendActions(for: .touchUpInside)
            film.seek(to: 0.075)
        }
        let before = try #require(film.frame(of: glass))
        let visible = try #require(film.frame(of: handle))
        let text = try #require(field.layer.presentation()?.bounds)
        if afterFlick {
            try #require((before.height - glass.frame.height) * (closing ? -1 : 1) > 1)
        } else {
            try #require(abs(before.height - initial) > 25 && abs(before.height - glass.frame.height) > 25)
        }
        #expect(dock.hitTest(CGPoint(x: visible.midX, y: visible.midY), with: nil) === handle)
        dock.pullDraft(.began, translation: 0)
        CATransaction.flush()
        #expect(abs(glass.frame.height - before.height) < 1)
        #expect(abs(field.bounds.maxY - text.maxY) < 1)
        let shift: CGFloat = closing ? -12 : 12
        dock.pullDraft(.changed, translation: shift)
        film.seek(to: 0.35)
        let after = try #require(film.frame(of: glass))
        #expect(abs(after.minY - before.minY - shift) < 1)
        #expect(abs(after.maxY - before.maxY) < 1)
        #expect(abs(field.bounds.maxY - text.maxY) < 1)
        dock.pullDraft(.cancelled, translation: shift)
        #expect(glass.frame.height != initial)
    }

    @Test func aMovingKeyboardDoesNotStepAnExpandedDraftByWholeLines() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        dock.update(try controls(.thread), launching: false)
        let window = try show(dock)
        defer { window.isHidden = true }
        let controller = try #require(window.rootViewController)
        let field = try #require(chat.field)
        let glass = try #require(field.superview?.superview)
        let handle = try #require(dock.subviews.compactMap { $0 as? DraftHandle }.first)
        field.text = String(repeating: "Wien 🚞\n", count: 40)
        dock.textViewDidChange(field)
        dock.layoutIfNeeded()
        UIView.performWithoutAnimation { handle.sendActions(for: .touchUpInside) }
        let rest = glass.frame.maxY
        let start = rest - dock.safeAreaInsets.top - 420
        func move(_ distance: Int) -> [CGRect] {
            var frames: [CGRect] = []
            // Move the guide under the field in both directions, one point at a time.
            for offset in Array(0...abs(distance)) + (0..<abs(distance)).reversed() {
                controller.additionalSafeAreaInsets.bottom = start - CGFloat(offset * distance.signum())
                window.layoutIfNeeded()
                dock.layoutIfNeeded()
                frames.append(glass.frame)
            }
            return frames
        }
        let frames = move(160)
        #expect(abs(frames[160].maxY - frames[0].maxY - 160) < 1)
        #expect(frames.first == frames.last)
        // A tall keyboard or attachment tray can take the handle's last bit of room.
        let tight = move(-220)
        #expect(tight[220].height < tight[0].height)
        for path in [frames, tight] {
            let largestStep = zip(path, path.dropFirst()).map { abs($1.minY - $0.minY) }.max() ?? 0
            #expect(largestStep <= 1.5, "Largest step \(largestStep) pt")
        }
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

    @Test func aScrollingDraftShrinksBackToTheButtonsAfterAnEdit() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        dock.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        let field = try #require(chat.field)
        let handle = try #require(dock.subviews.compactMap { $0 as? DraftHandle }.first)
        dock.update(try controls(.thread), launching: false)
        // A dock outside a window has no scheduled constraint pass.
        func layout() {
            dock.setNeedsLayout()
            dock.layoutIfNeeded()
        }
        func enter(_ text: String) {
            field.text = text
            dock.textViewDidChange(field)
            layout()
        }
        enter("Kurz")
        let small = field.frame.size
        let text = String(repeating: "Wien 🚞\n", count: 200)
        enter(text)
        let compact = field.frame.size
        enter(text + "Weiter")
        #expect(field.frame.size == compact && field.isScrollEnabled && !handle.isHidden)
        UIView.performWithoutAnimation { handle.sendActions(for: .touchUpInside) }
        layout()
        #expect(field.frame.height > compact.height && field.isScrollEnabled)
        enter(String(repeating: "Zeile\n", count: 10))
        #expect(!field.isScrollEnabled && !handle.isHidden)
        enter("Kurz")
        #expect(field.frame.size == small && !field.isScrollEnabled && handle.isHidden)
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
        row.fit(120)
        #expect(words() == "2 KIs prüfen mit")
        #expect(try layout() == start)
        #expect(words() == "Claude und DeepSeek prüfen mit")
        _ = try layout(named: "Gemini und Claude")
        #expect(words() == "Gemini und Claude")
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

    @Test(arguments: [false, true])
    func theReviewersLeaveThePagesConsentRowFreeImmediately(stillNamed: Bool) throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        func showTray(_ shown: Bool) throws {
            let json = """
                {"channel":"test","revision":0,"focus":0,"surface":"start","language":"de",
                 "text":"","placeholder":"Frage","title":"","model":"","newChat":false,"editable":true,
                 "attach":true,"dictate":true,"guest":false,"submit":"disabled","trayHeight":\(shown ? 84 : 0),
                 "reviewers":"\(shown && !stillNamed ? "" : "2 KIs prüfen mit")"}
                """
            dock.update(try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8)), launching: false)
            dock.layoutIfNeeded()
        }
        try showTray(false)
        let window = try show(dock)
        defer { window.isHidden = true }
        let row = try #require(dock.subviews.compactMap { $0 as? ReviewersRow }.first)
        let point = CGPoint(x: row.frame.midX, y: row.frame.midY)
        #expect(dock.hitTest(point, with: nil) === row)
        let film = Film(window)
        try showTray(true)
        #expect(dock.hitTest(point, with: nil) == nil)
        var peak: Float = 0
        try film.play(seconds: 0.2) {
            peak = max(peak, (row.layer.presentation() ?? row.layer).opacity)
        }
        #expect(peak == 0)
        try showTray(false)
        #expect(dock.hitTest(point, with: nil) === row)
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
        // The room under the text lies outside the scrolling view.
        #expect(abs(wide.maxY + 4 - compact.minY - 1) < 0.5)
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

    @Test func theNextMessageStandsInTheEmptyFieldAndOnlyItsArrowTakesIt() throws {
        let chat = ChatSession()
        let dock = ChatComposer.Dock(chat: chat)
        let words = "sag bescheid, wenn alles fertig ist, dann schauen wir uns die Bilder an"
        dock.update(try controls(.thread, suggestion: words), launching: false)
        let window = try show(dock)
        defer { window.isHidden = true }
        let field = try #require(chat.field)
        let content = try #require(field.superview)
        let hint = try #require(content.firstLabel)
        let take = try #require(
            content.subviews.first { $0.accessibilityIdentifier == "chat.suggestion" } as? UIButton)
        #expect(hint.text == words && field.text.isEmpty && !take.isHidden)
        #expect(take.accessibilityValue == words && field.accessibilityLabel == "Frage")
        // One line, up to the arrow, however long the words are.
        let line = hint.convert(hint.bounds, to: content)
        #expect(content.bounds.height == 50 && line.maxX <= take.frame.minX && line.height < 30)
        // On the words the finger is in the field.
        #expect(content.hitTest(CGPoint(x: line.minX + 20, y: line.midY), with: nil)?.isDescendant(of: field) == true)
        #expect(content.hitTest(take.center, with: nil)?.isDescendant(of: take) == true)

        field.text = "n"
        dock.textViewDidChange(field)
        #expect(hint.isHidden && take.isHidden)
        field.text = ""
        dock.textViewDidChange(field)
        #expect(hint.text == words && !hint.isHidden && !take.isHidden)
        dock.update(try controls(.thread), launching: false)
        #expect(hint.text == "Frage" && take.isHidden)
    }

    private func controls(
        _ surface: ChatControls.Surface, placeholder: String = "Frage", suggestion: String? = nil
    ) throws -> ChatControls {
        let offered = suggestion.map { "\"suggestion\":\"\($0)\"," } ?? ""
        let json = """
            {\(offered)"channel":"test","revision":0,"focus":0,"surface":"\(surface.rawValue)","language":"de",
             "text":"","placeholder":"\(placeholder)","title":"","model":"","newChat":false,"editable":true,
             "attach":true,"dictate":false,"guest":false,"submit":"disabled"}
            """
        return try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8))
    }

    /// Nothing moves outside a window. Give the dock its first controls
    /// before, or it is still on its way to them.
    private func show(_ dock: ChatComposer.Dock) throws -> UIWindow {
        try #require(!UIAccessibility.isReduceMotionEnabled)
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let controller = UIViewController()
        window.rootViewController = controller
        window.isHidden = false
        dock.frame = controller.view.bounds
        controller.view.addSubview(dock)
        window.layoutIfNeeded()
        return window
    }
}

/// Stops the window's clock and turns it by hand, one 120 Hz frame at a
/// time. What a frame shows then never depends on how busy the Mac is.
@MainActor private struct Film {
    let window: UIWindow
    private let start: CFTimeInterval

    init(_ window: UIWindow) {
        self.window = window
        CATransaction.flush()
        start = window.layer.convertTime(CACurrentMediaTime(), from: nil)
        window.layer.speed = 0
        window.layer.timeOffset = start
        CATransaction.flush()
    }

    func seek(to seconds: Double) {
        CATransaction.flush()
        window.layer.timeOffset = start + seconds
        CATransaction.flush()
    }

    func play(seconds: Double, each frame: () throws -> Void) throws {
        for step in 0...Int(seconds * 120) {
            seek(to: Double(step) / 120)
            try frame()
        }
    }

    func frame(of view: UIView) -> CGRect? {
        guard let layer = view.layer.presentation(), let root = window.layer.presentation() else { return nil }
        return layer.convert(layer.bounds, to: root)
    }
}

extension UIView {
    fileprivate var firstLabel: UILabel? {
        self as? UILabel ?? subviews.lazy.compactMap(\.firstLabel).first
    }
}
