import Foundation
import SwiftUI
import Testing
import UIKit
import WebKit

@testable import Consens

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

    @Test func aGrowingAnswerFollowsOnThePhoneWhileWebKitIsBusy() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let script = try String(contentsOf: Self.checkout.appending(path: "static/js/chat-scroll.js"), encoding: .utf8)
        let css = try String(contentsOf: Self.checkout.appending(path: "static/css/chat-scroll.css"), encoding: .utf8)
        let shell = try await BridgeIntegrationTests().page(
            body: """
                <meta name="viewport" content="width=device-width,initial-scale=1">
                <style>\(css) body{margin:0} main{display:flex;flex-direction:column}
                #threadAsk{height:5400px} .chat-scroll-latest{display:none}</style>
                <main class="container"><div id="threadAsk">Question</div><div id="answer"></div>
                <section class="input-section"></section></main>
                <script>
                document.documentElement.classList.add("native-chat");
                const run = {runId:'one',consensus:{text:"test"},config:{executionMode:'agent',agentMode:true}};
                window.App = {nativeChat:{sync(){},receive(){return true},scrollChannel:()=>"test"},scrollBehavior:()=>"smooth",
                  runRegistry:{visible:()=>run,isAuthCurrent:()=>true,isExecuting:()=>true,getSelectedConversationIdentity:()=>null}};
                </script><script>\(script)</script>
                """)
        var web: WKWebView?
        let host = UIHostingController(
            rootView: WebView(shell.page).ignoresSafeArea().background(
                WebViewAnchor {
                    shell.adopt($0)
                    web = $0
                }))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        try await until { web?.scrollView.contentSize.height ?? 0 > 5000 }
        let scroll = try #require(web?.scrollView)
        _ = try await shell.page.callJavaScript(
            """
            await App.native.setNavigation({tab:'chat', visible:false, language:'de'});
            await App.native.setChatControls({channel:'test',revision:0,focus:0,surface:'thread',language:'de',
              text:'',placeholder:'Frage',title:'',model:'',newChat:false,editable:true,attach:true,dictate:true,guest:false,submit:'stop'});
            await App.native.ready();
            App.chatScroll.project(run);
            scrollTo(0,document.documentElement.scrollHeight);
            return true;
            """)
        // The scroll view can already be at the end before WebKit has
        // presented its first visible frame. A hidden page cancels Send.
        try await until {
            let atEnd = try await shell.page.callJavaScript(
                "return !document.hidden && Math.abs(document.scrollingElement.scrollHeight-innerHeight-scrollY)<1")
            return atEnd as? Bool == true && scroll.contentOffset.y > 4000
                && abs(scroll.contentSize.height - scroll.bounds.height - scroll.contentOffset.y) < 1
        }
        _ = try await shell.page.callJavaScript("App.chatScroll.sent(); return true")
        try await until {
            try await shell.page.callJavaScript("return document.body.classList.contains('chat-scroll-attached')")
                as? Bool == true
        }
        let start = scroll.contentOffset.y
        _ = try await shell.page.callJavaScript("document.getElementById('answer').style.height='480px';return true;")
        try await until { scroll.contentOffset.y > start + 1 }
        var answered = false
        let busy = Task {
            _ = try? await shell.page.callJavaScript(
                "const t=performance.now();while(performance.now()-t<1100){}return true;")
            answered = true
        }
        defer { busy.cancel() }
        try await until { scroll.contentOffset.y >= start + 479 }
        #expect(!answered)
        #expect(abs(scroll.contentOffset.y - start - 480) <= 1)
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
