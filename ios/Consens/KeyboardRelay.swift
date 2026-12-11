import ConsensKit
import UIKit
import WebKit

/// Tells the page where the keyboard is going before it moves
/// (`keyboard` in the bridge), so the composer rides on its edge in its
/// curve, and keeps WebKit's own answer to the keyboard out of the way.
final class KeyboardRelay {
    private weak var webView: WKWebView?
    private let tell: (KeyboardMotion) -> Void
    private let dismissed: () -> Void
    private var observers: [NSObjectProtocol] = []
    private var told: Double?

    /// `dismissed`: the keyboard went away and the page no longer has the
    /// keyboard focus (pulled down with the chat), while its field still
    /// thinks it has: WebKit does not blur it then.
    init(webView: WKWebView, tell: @escaping (KeyboardMotion) -> Void, dismissed: @escaping () -> Void) {
        self.webView = webView
        self.tell = tell
        self.dismissed = dismissed
        Self.detach(webView)
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) {
                [weak self] note in
                let info = Info(note)
                MainActor.assumeIsolated { self?.keyboardWillMove(info) }
            },
            center.addObserver(forName: UIResponder.keyboardDidHideNotification, object: nil, queue: .main) {
                [weak self] _ in
                MainActor.assumeIsolated { self?.keyboardDidHide() }
            },
        ]
    }

    isolated deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    private func keyboardDidHide() {
        guard let webView else { return }
        // A hardware keyboard hides the software one while typing goes on:
        // the web view then keeps the focus, and the field stays.
        var queue: [UIView] = [webView]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if view.isFirstResponder { return }
            queue.append(contentsOf: view.subviews)
        }
        dismissed()
    }

    /// WebKit answers the keyboard by itself, as in Safari: once the
    /// keyboard stands it shrinks the visible viewport, scrolls the document
    /// to the field and lets the visible part be panned over the page, the
    /// fixed composer included. The page meets the keyboard itself here
    /// (the composer rides on its edge, the thread gets room to scroll
    /// above it), so the web view stops listening (it listens with
    /// selectors on itself). Should WebKit listen some other way one day,
    /// nothing is removed and the page follows WebKit's report as it does
    /// in Safari.
    static func detach(_ webView: WKWebView) {
        for name in [
            UIResponder.keyboardWillShowNotification, UIResponder.keyboardDidShowNotification,
            UIResponder.keyboardWillHideNotification, UIResponder.keyboardDidHideNotification,
            UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification,
        ] {
            NotificationCenter.default.removeObserver(webView, name: name, object: nil)
        }
    }

    private func keyboardWillMove(_ info: Info) {
        guard let webView, let window = webView.window, let screen = window.windowScene?.screen, let end = info.end
        else { return }
        // The keyboard's frame is in screen coordinates.
        let keyboard = window.convert(end, from: screen.coordinateSpace)
        let view = webView.convert(webView.bounds, to: window)
        let height = KeyboardMotion.overlap(
            viewMinY: view.minY, viewMaxY: view.maxY, keyboardMinY: keyboard.minY, keyboardMaxY: keyboard.maxY)
        // The keyboard reports again when only its suggestions change size.
        guard told != height.rounded() else { return }
        told = height.rounded()
        tell(KeyboardMotion(height: height, duration: info.duration, curve: info.curve))
    }

    nonisolated private struct Info: Sendable {
        let end: CGRect?
        let duration: Double
        let curve: Int

        init(_ note: Notification) {
            end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
            duration = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0
            curve = (note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.intValue ?? 7
        }
    }
}
