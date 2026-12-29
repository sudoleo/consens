import Foundation
import Testing
import UIKit
import WebKit

/// The ride to the latest message, with the real static/js/chat-scroll.js.
/// It relies on WebKit handing a smooth scroll of the page to UIKit, which
/// no other browser's test shows.
@MainActor @Suite struct ChatRideTests {
    @Test func theRideToTheLatestMessageDoesNotWaitForABusyPage() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        let web = WKWebView(frame: window.bounds)
        web.scrollView.contentInsetAdjustmentBehavior = .never
        host.view.addSubview(web)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        let script = try String(contentsOf: Self.checkout.appending(path: "static/js/chat-scroll.js"), encoding: .utf8)
        let styles = try ["chat-scroll", "native-navigation"].map { name in
            try String(contentsOf: Self.checkout.appending(path: "static/css/\(name).css"), encoding: .utf8)
        }.joined(separator: "\n")
        web.loadHTMLString(Self.page(script, styles: styles), baseURL: nil)
        try await until { web.scrollView.contentSize.height > 5000 && !web.isLoading }

        // The native button takes the place of the web one. Let the page offer
        // the jump before tapping: an in-flow button would shorten the page as
        // it disappears, leaving UIKit with an unreachable end from the last frame.
        let button = "document.querySelector('.chat-scroll-latest')"
        try await until { try await web.evaluateJavaScript("\(button)?.hidden === false") as? Bool == true }
        let buttonHeight = try await web.evaluateJavaScript("\(button).offsetHeight")
        try #require(buttonHeight as? Int == 0, "The web button must not add height to the native chat")

        // From several screens up, so that the run-up is part of it.
        _ = try await web.evaluateJavaScript("scrollTo({top: 500, behavior: 'instant'}); App.chatScroll.latest(); 0")
        let end = web.scrollView.contentSize.height - web.bounds.height
        // The last screen is under way: the page has nothing left to say.
        try await until { web.scrollView.contentOffset.y > end - web.bounds.height + 5 }
        var answered = false
        let busy = Task {
            _ = try? await web.evaluateJavaScript(
                "{const t = performance.now(); while (performance.now() - t < 5000);} 0")
            answered = true
        }
        defer { busy.cancel() }
        try await until { web.scrollView.contentOffset.y >= end - 1 }
        #expect(!answered, "The page got to a frame of its own on the way")
    }

    private static func page(_ script: String, styles: String) -> String {
        let turns = (0..<200).map { "<p>Line \($0)</p>" }.joined()
        return """
            <!doctype html><html class="native-chat"><meta name="viewport" content="width=device-width">
            <style>\(styles)</style>
            <body><main class="container">\(turns)<div id="threadAsk">Question</div>\(turns)
            <section class="input-section"><textarea id="questionInput"></textarea></section></main>
            <script>
            const run = {runId: 'one', config: {executionMode: 'agent', agentMode: true}};
            window.App = {scrollBehavior: () => 'smooth', runRegistry: {visible: () => run, isAuthCurrent: () => true, isExecuting: () => false,
              getSelectedConversationIdentity: () => null}};
            </script>
            <script>\(script)</script><script>App.chatScroll.project(run)</script></body></html>
            """
    }

    private static let checkout = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()
}
