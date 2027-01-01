import ConsensKit
import SwiftUI
import Synchronization
import Testing
import UIKit
import WebKit

@testable import Consens

/// The shell's own view in a window of the test host, around a page that
/// says only what a test makes it say.
@MainActor @Suite struct ShellViewTests {
    /// In a window the page paints, and two frames later native-bridge.js
    /// would lift the cover by itself. Here only the test says `ready`.
    private static let unpainted = "<script>window.requestAnimationFrame = () => 0</script>"

    @Test func theControlsStandUnderTheCoverAndTakeTapsOnceItIsGone() async throws {
        let shell = try await BridgeIntegrationTests().page(body: Self.unpainted)
        let window = try show(shell)
        defer { window.isHidden = true }
        try await start(shell)
        #expect(shell.phase == .covered)
        let model = try #require(await button("chat.model", in: window))
        let place = model.convert(model.bounds, to: window)
        #expect(place.width >= 44 && place.height >= 44)
        #expect(!takesTaps(model, in: window))
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        try await Task.sleep(for: .milliseconds(300))
        // The same button at the same place: nothing was built or moved
        // when the cover fell.
        #expect(await button("chat.model", in: window) === model)
        #expect(model.convert(model.bounds, to: window) == place)
        #expect(takesTaps(model, in: window))
    }

    /// The start's empty field would flash over the cover of a chat on its way.
    @Test func aChatOnItsWayShowsNoFieldBeforeItStands() async throws {
        let shell = try await BridgeIntegrationTests().page(body: Self.unpainted)
        let window = try show(shell)
        defer { window.isHidden = true }
        let input = try #require(await field(of: shell.chat))
        let dock = try #require(sequence(first: input, next: \.superview).first { $0 is ChatComposer.Dock })
        #expect(!dock.isHidden)
        shell.enter(.chat("chat-1"))
        try await until { dock.isHidden }
        try await start(shell, surface: "thread")
        try await Task.sleep(for: .milliseconds(100))
        #expect(shell.phase == .covered && dock.isHidden)
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        try await until { !dock.isHidden }
    }

    @Test func theActiveChatTabFocusesTheNativeFieldWithinTheTap() async throws {
        let shell = try await BridgeIntegrationTests().page(body: Self.unpainted)
        let window = try show(shell)
        defer { window.isHidden = true }
        try await start(shell)
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        let field = try #require(await field(of: shell.chat))
        #expect(!field.isFirstResponder)
        let tap = Task.immediate { await shell.select(.chat) }
        #expect(field.isFirstResponder)
        #expect(shell.landing == nil)
        await tap.value

        // A page with a sheet or a menu open reports itself covered.
        try await start(shell, surface: "covered")
        #expect(!field.isFirstResponder)
        let behind = Task.immediate { await shell.select(.chat) }
        #expect(!field.isFirstResponder)
        await behind.value
        #expect(!field.isFirstResponder)
    }

    @Test func theChatsControlsLeaveWithTheTapAndComeBackWithTheTab() async throws {
        let shell = try await BridgeIntegrationTests().page(body: Self.unpainted)
        let window = try show(shell)
        defer { window.isHidden = true }
        try await start(shell)
        // It takes every tap and lets the test say what came of it.
        _ = try await shell.page.callJavaScript(
            """
            window.addEventListener("consens-native:navigate", event => event.preventDefault());
            await App.native.ready();
            """)
        let field = try #require(await field(of: shell.chat))
        #expect(await stands("chat.model", in: window))
        #expect(!hidden(field))

        await shell.select(.history)
        #expect(await leaves("chat.model", in: window))
        #expect(hidden(field))
        // The page names its tab before its controls.
        try await report(.history, in: shell)
        #expect(shell.landing == nil && shell.chat.controls?.surface == .start)
        try await Task.sleep(for: .milliseconds(100))
        #expect(!has("chat.model", in: window))
        #expect(hidden(field))

        await shell.select(.chat)
        #expect(await stands("chat.model", in: window))
        #expect(!hidden(field))
        // The page keeps its tab after all.
        try await report(.history, in: shell)
        #expect(await leaves("chat.model", in: window))
        #expect(hidden(field))
    }

    @Test func scrollingMovesOnlyTheJumpButtonAndARevisionStillReplacesTheDraft() async throws {
        let shell = try await BridgeIntegrationTests().page(body: Self.unpainted)
        let window = try show(shell)
        defer { window.isHidden = true }
        try await start(shell, surface: "thread")
        _ = try await shell.page.callJavaScript(
            """
            await App.native.ready();
            window.report = (latestInset, revision, text) => App.native.setChatControls({
                channel: "test", revision, focus: 0, surface: "thread", language: "de", text, placeholder: "Frage",
                title: "", model: "Model A", menus: true, newChat: true, editable: true, latestInset,
                trayHeight: latestInset ?? 0, attach: true, dictate: true, guest: false, submit: "send"
            });
            await report(null, 1, "Entwurf");
            """)
        let field = try #require(await field(of: shell.chat))
        let jump = try #require(await button("chat.latest", in: window))
        try await until { field.text == "Entwurf" }
        let selection = NSRange(location: 1, length: 3)
        field.selectedRange = selection
        let changed = Mutex(false)
        _ = withObservationTracking {
            shell.chat.presentation
        } onChange: {
            changed.withLock { $0 = true }
        }
        _ = try await shell.page.callJavaScript("await report(0, 1, 'Entwurf')")
        try await until { jump.isEnabled }
        window.layoutIfNeeded()
        let bottom = jump.frame.maxY
        _ = try await shell.page.callJavaScript("await report(60, 1, 'Entwurf')")
        try await until { abs(jump.frame.maxY - (bottom - 60)) < 1 }
        _ = try await shell.page.callJavaScript("await report(null, 1, 'Entwurf')")
        try await until { !jump.isEnabled }
        #expect(!changed.withLock { $0 })
        #expect(field.selectedRange == selection)
        _ = try await shell.page.callJavaScript("await report(null, 2, 'Eine andere Frage')")
        try await until { field.text == "Eine andere Frage" }
        #expect(changed.withLock { $0 })
    }

    @Test func theHeaderMakesRoomForItsNewButtonInsteadOfJumping() async throws {
        try #require(!UIAccessibility.isReduceMotionEnabled)
        let shell = try await BridgeIntegrationTests().page(body: Self.unpainted)
        let window = try show(shell)
        defer { window.isHidden = true }
        try await start(shell)
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        let model = try #require(await button("chat.model", in: window))
        try await Task.sleep(for: .milliseconds(500))
        func edge() -> CGFloat {
            let layer = model.layer.presentation() ?? model.layer
            return layer.convert(layer.bounds.origin, to: window.layer.presentation()).x
        }
        let from = edge()
        try await start(shell, surface: "thread")
        var places: [CGFloat] = []
        let deadline = ContinuousClock.now + .seconds(1)
        while .now < deadline {
            if places.last != edge() { places.append(edge()) }
            try await Task.sleep(for: .milliseconds(2))
        }
        // The history button and its gap.
        let to = try #require(places.last)
        #expect(abs(to - from - 54) < 1)
        #expect(places.contains { $0 > from + 1 && $0 < to - 1 })
    }

    @Test func theLastStartStandsFromTheFirstFrameAndTurnsIntoThePages() async throws {
        let store = try remembered()
        let chat = ChatSession()
        let start = StartMemory(store: store).remembered
        let host = UIHostingController(rootView: ShellView(shell: nil, chat: chat, start: start, appearance: nil))
        let window = try show(host)
        defer { window.isHidden = true }
        // No shell and no page yet.
        let model = try #require(await button("chat.model", in: window))
        let place = model.convert(model.bounds, to: window)
        #expect(model.accessibilityLabel == "Model A")
        #expect(!takesTaps(model, in: window))
        let field = try #require(await field(of: chat))

        let shell = try await BridgeIntegrationTests().page(body: Self.unpainted, store: store, chat: chat)
        #expect(shell.start == start)
        host.rootView = view(of: shell)
        try await self.start(shell)
        #expect(shell.start == start)
        #expect(!takesTaps(model, in: window))
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        #expect(shell.start == nil)
        host.rootView = view(of: shell)
        try await Task.sleep(for: .milliseconds(300))
        // Neither the header nor the field was built again or moved.
        #expect(await button("chat.model", in: window) === model)
        #expect(model.convert(model.bounds, to: window) == place)
        #expect(chat.field === field)
        #expect(takesTaps(model, in: window))
    }

    private func remembered() throws -> Preferences {
        let store = Preferences()
        store.values["consens.start.v1"] = #"{"language":"de","model":"Model A","guest":false,"temporary":false}"#
        try #require(StartMemory(store: store).remembered != nil)
        return store
    }

    private func view(of shell: Shell) -> ShellView {
        ShellView(shell: shell, chat: shell.chat, start: shell.start, appearance: shell.appearance)
    }

    private func show(_ shell: Shell) throws -> UIWindow {
        try show(UIHostingController(rootView: view(of: shell)))
    }

    private func show(_ controller: UIViewController) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        return window
    }

    private func start(_ shell: Shell, surface: String = "start") async throws {
        _ = try await shell.page.callJavaScript(
            """
            App.nativeChat = { receive: () => true };
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            await App.native.setChatControls({
                channel: "test", revision: 0, focus: 0, surface, language: "de", text: "", placeholder: "Frage",
                title: "", model: "Model A", menus: true, mark: true, newChat: false, editable: surface === "start",
                attach: true, dictate: true, guest: false, submit: "disabled"
            });
            """, arguments: ["surface": surface])
    }

    private func report(_ tab: AppNavigation.Tab, in shell: Shell) async throws {
        _ = try await shell.page.callJavaScript(
            "await App.native.setNavigation({tab, visible: true, language: 'de'})", arguments: ["tab": tab.rawValue])
    }

    private func has(_ identifier: String, in window: UIWindow) -> Bool {
        find(identifier, in: window) != nil
    }

    private func stands(_ identifier: String, in window: UIWindow) async -> Bool {
        await button(identifier, in: window) != nil
    }

    private func leaves(_ identifier: String, in window: UIWindow) async -> Bool {
        for _ in 0..<60 where has(identifier, in: window) { try? await Task.sleep(for: .milliseconds(50)) }
        return !has(identifier, in: window)
    }

    private func hidden(_ view: UIView) -> Bool {
        sequence(first: view, next: \.superview).contains(where: \.isHidden)
    }

    /// SwiftUI builds on its next update, not within the message.
    private func button(_ identifier: String, in window: UIWindow) async -> UIButton? {
        for _ in 0..<60 {
            if let button = find(identifier, in: window) { return button }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return nil
    }

    private func find(_ identifier: String, in window: UIWindow) -> UIButton? {
        var queue: [UIView] = [window]
        while let view = queue.popLast() {
            if let button = view as? UIButton, button.accessibilityIdentifier == identifier { return button }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }

    private func field(of chat: ChatSession) async -> UITextView? {
        for _ in 0..<60 {
            if let field = chat.field, field.window != nil, field.isEditable { return field }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return nil
    }

    private func takesTaps(_ button: UIButton, in window: UIWindow) -> Bool {
        let center = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: window)
        return window.hitTest(center, with: nil) === button
    }
}
