import ConsensKit
import Foundation
import Testing

@testable import Consens

/// What happens to a way in from outside, with the page there or not yet.
@Suite struct DoorTests {
    private static let listening = """
        window.entered = [];
        window.addEventListener("consens-native:enter", event => {
            entered.push(event.detail);
            if (taking) event.preventDefault();
        });
        await App.native.setNavigation({tab: "chat", visible: true, language: "en"});
        await App.native.ready();
        """

    @Test func anOpenPageTakesTheQuestionInPlace() async throws {
        let shell = try await BridgeIntegrationTests().page()
        shell.chat.committed()
        _ = try await shell.page.callJavaScript(Self.listening, arguments: ["taking": true])
        shell.enter(.ask("Zug oder \"Auto\"? 🚆"))
        #expect(try await entered(shell, count: 1) == ["Zug oder \"Auto\"? 🚆"])
        // Nothing was loaded for it: the page is still the one that listened.
        #expect(shell.page.url == shell.config.home)
    }

    @Test func aQuestionWaitsUntilThePageStands() async throws {
        let shell = try await BridgeIntegrationTests().page()
        shell.chat.committed()
        _ = try await shell.page.callJavaScript(
            """
            window.entered = [];
            window.addEventListener("consens-native:enter", event => {
                entered.push(event.detail);
                event.preventDefault();
            });
            """)
        shell.enter(.ask("Zu früh?"))
        try await Task.sleep(for: .milliseconds(80))
        #expect(try await entered(shell, count: 0) == [])
        _ = try await shell.page.callJavaScript(
            "await App.native.setNavigation({tab: 'chat', visible: true, language: 'en'}); await App.native.ready();")
        let file = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        _ = try await shell.page.callJavaScript(
            "App.nativeChat = {receive: () => true}; await App.native.setChatControls(JSON.parse(fixture).request.payload)",
            arguments: ["fixture": try String(contentsOf: file, encoding: .utf8)])
        #expect(try await entered(shell, count: 1) == ["Zu früh?"])
    }

    @Test func aQuestionAtLaunchStandsInTheField() {
        let chat = ChatSession()
        #expect(chat.ask("Erste Frage"))
        #expect(chat.ask("Noch eine"))
        #expect(chat.draft == "Erste Frage\n\nNoch eine")
    }

    private func entered(_ shell: Shell, count: Int) async throws -> [String] {
        let deadline = ContinuousClock.now + .seconds(5)
        while true {
            let questions =
                try await shell.page.callJavaScript("return entered.map(entry => entry.question)") as? [String] ?? []
            if questions.count >= count || .now > deadline { return questions }
            try await Task.sleep(for: .milliseconds(10))
        }
    }
}
