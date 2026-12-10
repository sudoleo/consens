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
        #expect(
            capabilities == [
                "appearance": true, "open-external": true, "save-file": true, "sign-in.google": true,
                "no-such-capability": false,
            ])

        _ = try await shell.page.callJavaScript("await App.native.setAppearance('dark'); return true")
        #expect(shell.appearance == .dark)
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
        let shell = try Shell(
            config: AppConfig(origin: origin),
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"))
        let script = try String(
            contentsOf: Self.checkout.appending(path: "static/js/native-bridge.js"), encoding: .utf8)
        let html = "<!doctype html><html><body>\(body)<script>\(script)</script></body></html>"
        for try await _ in shell.page.load(simulatedRequest: URLRequest(url: shell.config.home), responseHTML: html) {}
        return shell
    }

    private static let checkout = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()
}
