import ConsensKit
import ObjectiveC
import PhotosUI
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
                NSStringFromClass(object_getClass($0) ?? UIView.self) == WebContent.contentViewClass
            })
        #expect(WebContent.install(in: webView))
        #expect(NSStringFromClass(object_getClass(content) ?? UIView.self) == WebContent.subclassName)
        #expect(content.inputAccessoryView == nil)
        // A second web view takes the same class; a second call finds nothing left to do.
        let other = WKWebView(frame: .zero)
        #expect(WebContent.install(in: other))
        #expect(!WebContent.install(in: other))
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

@MainActor @Suite struct KeyboardRelayTests {
    /// What iOS sends when a long press in the answer takes the keyboard from
    /// the app's field: the old frame once more, then only that it is gone.
    @Test func aKeyboardThatIsGoneCoversNothing() throws {
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = scene.screen.bounds
        let webView = WKWebView(frame: window.bounds)
        window.addSubview(webView)
        window.isHidden = false
        defer { window.isHidden = true }
        try #require(scene.activationState == .foregroundActive)
        var heights: [Double] = []
        let relay = KeyboardRelay(webView: webView, tell: { heights.append($0.height) }, dismissed: {})
        let screen = scene.screen.bounds
        let frame = CGRect(x: 0, y: screen.maxY - 328, width: screen.width, height: 328)
        let up: [AnyHashable: Any] = [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: frame)]
        for _ in 0..<2 {
            NotificationCenter.default.post(
                name: UIResponder.keyboardWillChangeFrameNotification, object: nil, userInfo: up)
        }
        NotificationCenter.default.post(name: UIResponder.keyboardDidHideNotification, object: nil, userInfo: up)
        #expect(heights == [328, 0])
        withExtendedLifetime(relay) {}
    }
}

@Suite struct TestHostTests {
    @Test func thePhoneCanUseAdaptiveFrameRates() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "CADisableMinimumFrameDurationOnPhone") as? Bool == true)
    }

    @MainActor @Test func thePhotoLibraryNumbersMultipleSelections() {
        #expect(FilePicker.photoConfiguration(limit: 2).selection == .ordered)
        #expect(FilePicker.photoConfiguration(limit: 2).selectionLimit == 2)
        #expect(FilePicker.photoConfiguration(limit: nil).selection == .ordered)
        #expect(FilePicker.photoConfiguration(limit: 1).selection == .default)
    }

    @Test func theBridgeReturnsAllPagesInOrderOrReportsFailure() async throws {
        let manager = FileManager.default
        let folder = manager.temporaryDirectory.appending(path: UUID().uuidString)
        try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: folder) }
        let urls = ["b.png", "a.png"].map { folder.appending(path: $0) }
        for url in urls { try Data([1]).write(to: url) }
        let reply = await FilePicker.readSelection(urls, maxBytes: 1024)
        #expect(reply.files?.map(\.name) == ["b.png", "a.png"])
        let tooMany = Array(repeating: urls[0], count: Bridge.maxPickCount + 1)
        let overflow = await FilePicker.readSelection(tooMany, maxBytes: 1024)
        #expect(!overflow.ok)
        #expect(overflow.files == nil)
        try manager.removeItem(at: urls[0])
        let missing = await FilePicker.readSelection(urls, maxBytes: 1024)
        #expect(!missing.ok)
        #expect(missing.files == nil)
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
