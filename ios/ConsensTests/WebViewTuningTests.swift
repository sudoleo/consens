import ObjectiveC
import Testing
import UIKit
import WebKit

@testable import Consens

/// What the shell changes on WebKit's own view, checked against the WebKit
/// this app is built with: a rename there shows here first.
@MainActor @Suite struct WebViewTuningTests {
    @Test func theFieldsOfAPageHaveNoFormBar() throws {
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        let content = try #require(
            webView.scrollView.subviews.first {
                NSStringFromClass(object_getClass($0) ?? UIView.self) == FormAccessory.contentViewClass
            })
        #expect(FormAccessory.hide(in: webView))
        #expect(NSStringFromClass(object_getClass(content) ?? UIView.self) == FormAccessory.subclassName)
        #expect(content.inputAccessoryView == nil)
        // A second web view takes the same class; a second call finds nothing left to do.
        let other = WKWebView(frame: .zero)
        #expect(FormAccessory.hide(in: other))
        #expect(!FormAccessory.hide(in: other))
    }

    @Test func thePageMovesUpAndDownOnly() {
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        WebViewTuning.apply(to: webView)
        #expect(!webView.scrollView.alwaysBounceHorizontal)
        // The soft overshoot at the ends stays the page's to give or not.
        #expect(webView.scrollView.bounces)
        #expect(webView.scrollView.keyboardDismissMode == .interactive)
    }
}

@Suite struct TestHostTests {
    @Test func theTestHostLoadsNoPage() {
        #expect(ConsensApp.hostsTests)
    }
}
