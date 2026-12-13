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
            window.addEventListener("consens-native:navigate", event => selections.push(event.detail.tab));
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            return true;
            """)
        #expect(shell.navigation?.tab == .chat)
        #expect(shell.navigation?.language == .de)
        await shell.select(.history)
        _ = try await shell.page.callJavaScript("await App.native.ready(); return true")
        await shell.select(.watches)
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

    /// A shell whose page is consens' /app as far as WebKit can tell, holding
    /// only the bridge script.
    private func page(body: String = "") async throws -> Shell {
        // A memory of its own: the app's would carry the last run's theme in.
        let shell = try Shell(
            config: AppConfig(origin: origin),
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            memory: AppearanceMemory(store: Preferences()))
        let script = try String(
            contentsOf: Self.checkout.appending(path: "static/js/native-bridge.js"), encoding: .utf8)
        let html = "<!doctype html><html><body>\(body)<script>\(script)</script></body></html>"
        for try await _ in shell.page.load(simulatedRequest: URLRequest(url: shell.config.home), responseHTML: html) {}
        return shell
    }

    private static let checkout = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()
}

private final class Preferences: PreferenceStore {
    var values: [String: String] = [:]
    func string(forKey key: String) -> String? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value as? String }
}
