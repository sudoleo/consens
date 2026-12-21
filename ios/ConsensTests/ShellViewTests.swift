import ConsensKit
import SwiftUI
import Testing
import UIKit
import WebKit

@testable import Consens

/// The shell's own view in a window of the test host, around a page that
/// says only what a test makes it say.
@MainActor @Suite struct ShellViewTests {
    @Test func theControlsStandUnderTheCoverAndTakeTapsOnceItIsGone() async throws {
        let shell = try await BridgeIntegrationTests().page()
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

    @Test func theActiveChatTabFocusesTheNativeFieldWithinTheTap() async throws {
        let shell = try await BridgeIntegrationTests().page()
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

        let shell = try await BridgeIntegrationTests().page(store: store, chat: chat)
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

    /// SwiftUI builds on its next update, not within the message.
    private func button(_ identifier: String, in window: UIWindow) async -> UIButton? {
        for _ in 0..<60 {
            var queue: [UIView] = [window]
            while let view = queue.popLast() {
                if let button = view as? UIButton, button.accessibilityIdentifier == identifier { return button }
                queue.append(contentsOf: view.subviews)
            }
            try? await Task.sleep(for: .milliseconds(50))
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
