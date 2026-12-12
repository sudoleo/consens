import ConsensKit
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

    @Test(arguments: [true, false])
    func webKitKeepsItsOwnTouchPolicy(delays: Bool) {
        let webView = WKWebView(frame: .zero)
        let scroll = webView.scrollView
        scroll.delaysContentTouches = delays
        let cancel = scroll.canCancelContentTouches
        let pan = scroll.panGestureRecognizer
        let began = pan.delaysTouchesBegan
        let ended = pan.delaysTouchesEnded
        WebViewTuning.apply(to: webView)
        #expect(scroll.delaysContentTouches == delays)
        #expect(scroll.canCancelContentTouches == cancel)
        #expect(pan.delaysTouchesBegan == began)
        #expect(pan.delaysTouchesEnded == ended)
    }

    @Test func unlockingOnlyDeliversTheFinalKeyboardEdge() {
        var delivery = KeyboardDelivery()
        let up = KeyboardMotion(height: 336, duration: 0.35, curve: 7)
        let down = KeyboardMotion(height: 0, duration: 0.25, curve: 7)
        #expect(delivery.receive(up, active: true) == up)
        #expect(delivery.receive(down, active: false) == nil)
        #expect(delivery.receive(up, active: false) == nil)
        #expect(delivery.resume() == nil)
        #expect(delivery.receive(down, active: false) == nil)
        #expect(delivery.resume() == KeyboardMotion(height: 0, duration: 0, curve: 7))
        #expect(delivery.resume() == nil)
        #expect(delivery.receive(up, active: true) == up)
        #expect(delivery.receive(down, active: false) == nil)
        #expect(delivery.receive(up, active: true) == nil)
        #expect(delivery.resume() == nil)
    }
}

@Suite struct TestHostTests {
    @Test func thePhoneCanUseAdaptiveFrameRates() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "CADisableMinimumFrameDurationOnPhone") as? Bool == true)
    }

    @Test func launchCleanupPreservesFilesPickedDuringLaunch() throws {
        let manager = FileManager.default
        let root = manager.temporaryDirectory.appending(path: UUID().uuidString)
        let active = root.appending(path: "active", directoryHint: .isDirectory)
        let old = root.appending(path: "old", directoryHint: .isDirectory)
        defer { try? manager.removeItem(at: root) }
        for directory in [active, old] {
            try manager.createDirectory(at: directory, withIntermediateDirectories: true)
            try Data([1]).write(to: directory.appending(path: "photo"))
        }
        FilePicker.clearEarlierPicks(keeping: active)
        #expect(!manager.fileExists(atPath: old.path))
        #expect(try Data(contentsOf: active.appending(path: "photo")) == Data([1]))
    }

    @Test func theTestHostLoadsNoPage() {
        #expect(ConsensApp.hostsTests)
    }
}
