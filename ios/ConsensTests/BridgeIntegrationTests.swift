import ConsensKit
import Foundation
import Testing
import WebKit

@testable import Consens

/// The bridge end to end, without a server: the real static/js/native-bridge.js
/// in the real WebKit, talking to the app's own handler. The simulator reads
/// the script straight from the checkout.
@Suite struct BridgeIntegrationTests {
    let origin = URL(string: "https://www.consens.io")!

    @Test func thePageAndTheAppSpeakTheSameBridge() async throws {
        let shell = try await page()
        let capabilities =
            try await shell.page.callJavaScript(
                "return Object.fromEntries(names.map(name => [name, App.native.can(name)]))",
                arguments: ["names": Capability.allCases.map(\.rawValue) + ["no-such-capability"]]) as? [String: Bool]
        var expected = Dictionary(uniqueKeysWithValues: Capability.allCases.map { ($0.rawValue, true) })
        expected["no-such-capability"] = false
        #expect(capabilities == expected)

        _ = try await shell.page.callJavaScript("await App.native.setAppearance('dark'); return true")
        #expect(shell.appearance == .dark)
    }

    /// The cover waits for the page's word. native-bridge.js says it by
    /// itself after the painted frames (tests/js/native-bridge.test.mjs);
    /// a page outside a window paints none, so here it is said directly.
    @Test func thePageLiftsTheCoverOnceItStands() async throws {
        let shell = try await page()
        #expect(shell.phase == .covered)
        _ = try await shell.page.callJavaScript("await App.native.ready(); return true")
        #expect(shell.phase == .ready)
    }

    @Test func onlyTheForegroundPageCanSelectATab() async throws {
        let shell = try await page()
        _ = try await shell.page.callJavaScript(
            """
            window.selections = [];
            window.addEventListener("consens-native:navigate", event => {
                selections.push(event.detail.tab);
                window.previewed = event.detail.previewed;
            });
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            return true;
            """)
        #expect(shell.navigation?.tab == .chat)
        #expect(shell.navigation?.language == .de)
        await shell.select(.history)
        _ = try await shell.page.callJavaScript("await App.native.ready(); return true")
        await shell.select(.watches, previewed: true)
        let previewed = try await shell.page.callJavaScript("return window.previewed") as? Bool
        #expect(previewed == true)
        // The page can veto the change, for instance while opening a dialog.
        #expect(shell.navigation?.tab == .chat)
        _ = try await shell.page.callJavaScript(
            "await App.native.setNavigation({tab:'watches', visible:false, language:'en'}); return true")
        await shell.select(.profile)
        let selections = try await shell.page.callJavaScript("return window.selections") as? [String]
        #expect(selections == ["watches"])
        #expect(shell.navigation?.tab == .watches)
        #expect(shell.navigation?.visible == false)
    }

    @Test func aTappedTabIsMarkedAtOnceAndUntilThePageFollows() async throws {
        let shell = try await tabs(taking: true)
        let tap = Task.immediate { await shell.select(.history) }
        #expect(shell.landing == .history)
        #expect(shell.navigation?.tab == .chat)
        await tap.value
        // Taken, but the page's scripts are not there yet: longer than a refusal.
        try await Task.sleep(for: Shell.landingLimit * 2)
        #expect(shell.landing == .history)
        try await report(.history, in: shell)
        #expect(shell.landing == nil)
        #expect(shell.navigation?.tab == .history)

        // A tap the page kept and then dropped ends in the unchanged state.
        await shell.select(.watches)
        #expect(shell.landing == .watches)
        try await report(.history, in: shell)
        #expect(shell.landing == nil)
        // The page never ticks: the app did, under the tap.
        let ticks = try await shell.page.callJavaScript("return taps.every(tap => tap.previewed)") as? Bool
        #expect(ticks == true)
    }

    @Test func aTabThePageRefusesLosesItsMark() async throws {
        let shell = try await tabs(taking: false)
        let tap = Task.immediate { await shell.select(.profile) }
        #expect(shell.landing == .profile)
        await tap.value
        #expect(shell.landing == nil)
        #expect(shell.navigation?.tab == .chat)
    }

    @Test func theReportOfAnEarlierTapLeavesTheLatestMark() async throws {
        let shell = try await tabs(taking: true)
        await shell.select(.history)
        let tap = Task.immediate { await shell.select(.watches) }
        #expect(shell.landing == .watches)
        #expect(await shell.perform(.navigation(try state(.history))) == .done())
        #expect(shell.landing == .watches)
        #expect(shell.navigation?.tab == .history)
        await tap.value
        try await report(.watches, in: shell)
        #expect(shell.landing == nil)
    }

    @Test func earlyTypingSurvivesRestoreAndAnAcknowledgementCannotMoveTheCaret() async throws {
        let shell = try await page()
        let early = "Mein Entwurf 👋 ' \" \\"
        shell.chat.edited(early)
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        let request = try String(contentsOf: file, encoding: .utf8)
        let mounted =
            try await shell.page.callJavaScript(
                """
                window.edits = [];
                App.nativeChat = { receive: message => { edits.push(message); return true; } };
                window.snapshot = JSON.parse(fixture).request.payload;
                return await App.native.setChatControls(snapshot)
                """, arguments: ["fixture": request]) as? Bool
        #expect(mounted == true)
        let combined = early + "\n\nMehr dazu? 🪐"
        #expect(shell.chat.draft == combined)
        shell.chat.edited(combined + "!")
        _ = try await shell.page.callJavaScript("return await App.native.setChatControls({...snapshot, model:'B'})")
        #expect(shell.chat.draft == combined + "!")
        shell.chat.perform(.send)
        await shell.chat.finishEditing()
        let edits = try await shell.page.callJavaScript("return edits.map(m => m.text)") as? [String]
        #expect(edits?.first == combined)
        #expect(edits?.last == combined + "!")
        let last = try await shell.page.callJavaScript("return edits.at(-1).action") as? String
        #expect(last == "send")
        _ = try await shell.page.callJavaScript(
            "return await App.native.setChatControls({...snapshot, revision:4, text:'', caret:0, submit:'stop'})")
        #expect(shell.chat.draft.isEmpty)
        shell.chat.perform(.send)
        await shell.chat.finishEditing()
        let sent = try await shell.page.callJavaScript("return edits.filter(m => m.action === 'send').length") as? Int
        #expect(sent == 1)
    }

    @Test func theNativeMicrophoneTapIsShortLivedAndSingleUse() async throws {
        let shell = try await page()
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        _ = try await shell.page.callJavaScript(
            """
            App.nativeChat = { receive: () => true };
            window.snapshot = JSON.parse(fixture).request.payload;
            return await App.native.setChatControls({...snapshot, dictate:true})
            """, arguments: ["fixture": try String(contentsOf: file, encoding: .utf8)])
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        #expect(shell.chat.takeMicrophoneTap())
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        #expect(!shell.chat.takeMicrophoneTap(now: .now + .seconds(3)))
        shell.chat.perform(.dictate)
        shell.leftForeground()
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        _ = try await shell.page.callJavaScript(
            "return await App.native.setChatControls({...snapshot, channel:'other'})")
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        #expect(!shell.chat.takeMicrophoneTap())
    }

    @Test func aReplacedDocumentOrAccountNeverInheritsPendingEdits() async throws {
        let shell = try await page()
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        _ = try await shell.page.callJavaScript(
            """
            window.edits = [];
            App.nativeChat = { receive: m => { edits.push(m); return true; } };
            window.snapshot = JSON.parse(fixture).request.payload;
            return await App.native.setChatControls(snapshot)
            """, arguments: ["fixture": try String(contentsOf: file, encoding: .utf8)])
        shell.chat.edited("private")
        _ = try await shell.page.callJavaScript(
            "return await App.native.setChatControls({...snapshot, channel:'other', text:'second', caret:6})")
        #expect(shell.chat.draft == "second")
        await shell.chat.finishEditing()
        let sent = try await shell.page.callJavaScript("return edits.filter(m => m.channel === 'other').length") as? Int
        #expect(sent == 0)
        shell.chat.edited("pending")
        shell.chat.committed()
        #expect(shell.chat.controls == nil && shell.chat.draft.isEmpty)
    }

    @Test func answerSymbolsAreCompleteAndOnlyInstalledOnOurPage() async throws {
        let shell = try await page()
        let active = "return document.documentElement.classList.contains('native-answer-icons')"
        await AnswerSymbols.install(in: shell.page, origin: "https://example.org")
        #expect(try await shell.page.callJavaScript(active) as? Bool == false)
        await AnswerSymbols.install(in: shell.page, origin: origin.absoluteString)
        #expect(try await shell.page.callJavaScript(active) as? Bool == true)
        let complete =
            try await shell.page.callJavaScript(
                """
                const style = getComputedStyle(document.documentElement);
                return ['copy','clear','share','notes','sources','watch','watching','more','answers','differences']
                    .every(key => style.getPropertyValue('--answer-icon-' + key).includes('data:image/png;base64,'));
                """) as? Bool
        #expect(complete == true)
    }

    @Test func aHapticTheAppDoesNotHaveIsRefusedAndTheAlwaysThereOneStaysQuiet() async throws {
        let shell = try await page()
        let code =
            try await shell.page.callJavaScript(
                "try { await App.native.haptic('rumble'); return 'played'; } catch (error) { return error.code; }")
            as? String
        #expect(code == "invalid")
        let quiet = try await shell.page.callJavaScript("return App.haptic('rumble') === undefined") as? Bool
        #expect(quiet == true)
    }

    /// The simulator has no camera: the page hears so instead of an empty
    /// pick it would take for a closed camera.
    @Test func aCameraTheDeviceDoesNotHaveIsRefused() async throws {
        let shell = try await page()
        let code =
            try await shell.page.callJavaScript(
                """
                try { await App.native.pickFiles({ source: 'camera', count: 1, maxBytes: 1024 }); return 'picked'; }
                catch (error) { return error.code; }
                """) as? String
        #expect(code == "unsupported")
    }

    @Test func aRequestTheAppCannotReadIsRefused() async throws {
        let shell = try await page()
        let reply =
            try await shell.page.callJavaScript(
                "return await window.webkit.messageHandlers.consens.postMessage({ v: 2, type: 'appearance', payload: { scheme: 'light' } })"
            ) as? [String: AnyHashable]
        #expect(reply == ["ok": false, "error": "unsupported"])
        #expect(shell.appearance == nil)
    }

    @Test func aFramedPageMayNotUseTheBridge() async throws {
        let shell = try await page(body: #"<iframe id="framed" srcdoc="<p>framed</p>"></iframe>"#)
        let reply =
            try await shell.page.callJavaScript(
                """
                const frame = document.getElementById('framed');
                await new Promise(resolve => frame.contentDocument?.readyState === 'complete' ? resolve() : frame.addEventListener('load', resolve));
                return await frame.contentWindow.webkit.messageHandlers.consens.postMessage({ v: 1, type: 'appearance', payload: { scheme: 'dark' } });
                """) as? [String: AnyHashable]
        #expect(reply == ["ok": false, "error": "forbidden"])
        #expect(shell.appearance == nil)
    }

    @Test func theAdminPageConnectsTheWidget() async throws {
        let credentials = Credentials()
        let shell = try await page(credentials: credentials)
        let fixture = try String(
            contentsOf: Self.checkout.appending(
                path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/widget-access.json"),
            encoding: .utf8)
        let replies =
            try await shell.page.callJavaScript(
                """
                const { calls } = JSON.parse(fixture);
                const replies = [];
                for (const { call } of calls) replies.push(await App.native.widgetAccess(call));
                replies.push(await App.native.widgetAccess({ action: "status" }));
                const refused = await App.native.widgetAccess({ action: "connect", token: "cns_ops_short" })
                    .then(() => "accepted", error => error.code);
                return [...replies, refused];
                """, arguments: ["fixture": fixture]) as? [AnyHashable]
        let tokenId = "37780294769aeff916de57395220153cfe12ef3e4542cd6c95670e8c2984a47e"
        let connected: [String: AnyHashable] = ["ok": true, "connected": true, "tokenId": tokenId]
        let disconnected: [String: AnyHashable] = ["ok": true, "connected": false]
        #expect(replies == [disconnected, connected, disconnected, disconnected, "invalid"] as [AnyHashable])
        #expect(credentials.saved.map(\.config.origin) == [origin])
        #expect(credentials.stored == nil)
    }

    /// A ready page on its chat tab, that takes every tap or none.
    private func tabs(taking: Bool) async throws -> Shell {
        let shell = try await page()
        _ = try await shell.page.callJavaScript(
            """
            window.taps = [];
            window.addEventListener("consens-native:navigate", event => {
                taps.push(event.detail);
                if (taking) event.preventDefault();
            });
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            await App.native.ready();
            """, arguments: ["taking": taking])
        return shell
    }

    private func report(_ tab: AppNavigation.Tab, in shell: Shell) async throws {
        _ = try await shell.page.callJavaScript(
            "await App.native.setNavigation({tab, visible: true, language: 'de'})", arguments: ["tab": tab.rawValue])
    }

    private func state(_ tab: AppNavigation.Tab) throws -> AppNavigation {
        let json = #"{"tab":"\#(tab.rawValue)","visible":true,"language":"de"}"#
        return try JSONDecoder().decode(AppNavigation.self, from: Data(json.utf8))
    }

    /// A shell whose page is consens' /app as far as WebKit can tell, holding
    /// only the bridge script.
    func page(
        body: String = "", store: Preferences = Preferences(), chat: ChatSession = ChatSession(),
        credentials: Credentials = Credentials()
    ) async throws -> Shell {
        // A memory of its own: the app's would carry the last run's theme in;
        // stores of their own, or the tests would connect the real widget.
        let shell = try Shell(
            config: AppConfig(origin: origin),
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            chat: chat, store: store, widgetCredentials: credentials)
        let script = try String(
            contentsOf: Self.checkout.appending(path: "static/js/native-bridge.js"), encoding: .utf8)
        let html = "<!doctype html><html><body>\(body)<script>\(script)</script></body></html>"
        for try await _ in shell.page.load(simulatedRequest: URLRequest(url: shell.config.home), responseHTML: html) {}
        return shell
    }

    private static let checkout = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()
}

final class Preferences: PreferenceStore {
    var values: [String: String] = [:]
    func string(forKey key: String) -> String? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value as? String }
}

final class Credentials: OpsCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: OpsCredential?
    private var saves: [OpsCredential] = []

    var stored: OpsCredential? { lock.withLock { value } }
    var saved: [OpsCredential] { lock.withLock { saves } }

    func load() throws -> OpsCredential? { stored }

    func save(_ credential: OpsCredential) throws {
        lock.withLock {
            value = credential
            saves.append(credential)
        }
    }

    func delete() throws { lock.withLock { value = nil } }
}
