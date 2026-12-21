import ConsensKit
import Foundation
import Testing

@testable import Consens

/// The remembered start (StartMemory) in the shell: when it shows, when it
/// goes, and what becomes of a tap on its bar.
@MainActor @Suite struct StartTests {
    @Test func aTapOnTheRememberedBarReachesThePageOnceItIsReady() async throws {
        let shell = try await BridgeIntegrationTests().page(store: remembered())
        try await answer(shell)
        for tab in [AppNavigation.Tab.history, .watches] {
            let tap = Task.immediate { await shell.select(tab) }
            #expect(shell.landing == tab)
            await tap.value
        }
        // The page names its views while it loads. That answers no tap.
        try await report(shell)
        #expect(shell.landing == .watches)
        #expect(try await taps(of: shell) == [])
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        #expect(shell.start == nil)
        try await Task.sleep(for: .milliseconds(200))
        #expect(try await taps(of: shell) == ["watches"])
        #expect(shell.landing == nil)
        #expect(shell.navigation?.tab == .watches)
    }

    @Test func aTapBackOnChatAsksThePageForNothing() async throws {
        let shell = try await BridgeIntegrationTests().page(store: remembered())
        try await answer(shell)
        await shell.select(.history)
        await shell.select(.chat)
        try await report(shell)
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        #expect(shell.landing == nil)
        try await Task.sleep(for: .milliseconds(200))
        #expect(try await taps(of: shell) == [])
    }

    @Test func thePageReplacesTheRememberedStartAndSigningOutReachesTheNextOne() async throws {
        let store = try remembered()
        let shell = try await BridgeIntegrationTests().page(store: store)
        try await report(shell, model: "Model B")
        // Still on its way: what it says may be half of it.
        #expect(shell.start?.controls.model == "Model A")
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        #expect(shell.start == nil)
        #expect(shell.chat.controls?.model == "Model B")
        #expect(StartMemory(store: store).remembered?.controls.model == "Model B")
        try await report(shell, model: "Model A", guest: true)
        let next = try await BridgeIntegrationTests().page(store: store)
        #expect(next.start?.controls.guest == true)
    }

    @Test func aPageThatNamesNoModelYetLeavesTheRememberedOneForAMoment() async throws {
        let shell = try await BridgeIntegrationTests().page(store: remembered())
        try await report(shell, model: "")
        _ = try await shell.page.callJavaScript("await App.native.ready()")
        #expect(shell.phase == .ready)
        #expect(shell.start != nil)
        try await report(shell, model: "Model B")
        #expect(shell.start == nil)
        // An older web never names one.
        let older = try await BridgeIntegrationTests().page(store: remembered())
        _ = try await older.page.callJavaScript("await App.native.ready()")
        #expect(older.start != nil)
        try await Task.sleep(for: Shell.startLimit * 1.5)
        #expect(older.start == nil)
    }

    @Test func aTapEndsTheRememberedStartOfAPageThatIsReady() async throws {
        let shell = try await BridgeIntegrationTests().page(store: remembered())
        try await answer(shell)
        // No word about its controls, as from an older web.
        _ = try await shell.page.callJavaScript(
            "await App.native.setNavigation({tab: 'chat', visible: true, language: 'de'}); await App.native.ready()")
        #expect(shell.start != nil)
        await shell.select(.chat)
        #expect(shell.start == nil)
        #expect(try await taps(of: shell) == ["chat"])
    }

    @Test func theFirstStartAWidgetsLinkAndAFailureShowTheCover() async throws {
        #expect(try await BridgeIntegrationTests().page().start == nil)

        let linked = try unreachable()
        #expect(linked.start != nil)
        linked.start(at: URL(string: "consens://admin"))
        #expect(linked.start == nil)

        let failing = try unreachable()
        failing.start()
        #expect(failing.start != nil)
        await failing.select(.history)
        let deadline = ContinuousClock.now + .seconds(20)
        while !failing.phase.failed, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(failing.phase.failed)
        #expect(failing.start == nil)
        #expect(failing.landing == nil)
    }

    private func remembered() throws -> Preferences {
        let store = Preferences()
        store.values["consens.start.v1"] = #"{"language":"de","model":"Model A","guest":false,"temporary":false}"#
        try #require(StartMemory(store: store).remembered != nil)
        return store
    }

    /// Nothing listens on port 9 of the simulator's Mac.
    private func unreachable() throws -> Shell {
        try Shell(
            config: AppConfig(origin: URL(string: "http://127.0.0.1:9")!),
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            store: remembered(), widgetCredentials: Credentials())
    }

    /// A page that follows every tap.
    private func answer(_ shell: Shell) async throws {
        _ = try await shell.page.callJavaScript(
            """
            window.taps = [];
            window.addEventListener("consens-native:navigate", event => {
                taps.push(event.detail.tab);
                event.preventDefault();
                App.native.setNavigation({tab: event.detail.tab, visible: true, language: "de"});
            });
            """)
    }

    private func taps(of shell: Shell) async throws -> [String] {
        try await shell.page.callJavaScript("return window.taps") as? [String] ?? []
    }

    private func report(_ shell: Shell, model: String = "Model A", guest: Bool = false) async throws {
        _ = try await shell.page.callJavaScript(
            """
            App.nativeChat = { receive: () => true };
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            await App.native.setChatControls({
                channel: "test", revision: 0, focus: 0, surface: "start", language: "de", text: "", placeholder: "Frage",
                title: "", model, menus: true, mark: true, newChat: false, editable: true, attach: true, dictate: true,
                temporary: false, guest, submit: "disabled"
            });
            """, arguments: ["model": model, "guest": guest])
    }
}
