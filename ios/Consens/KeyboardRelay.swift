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
    private var delivery = KeyboardDelivery()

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
            center.addObserver(forName: UIScene.didActivateNotification, object: nil, queue: .main) {
                [weak self] note in
                guard let scene = note.object as? UIWindowScene else { return }
                MainActor.assumeIsolated {
                    guard let self, scene === self.webView?.window?.windowScene,
                        let motion = self.delivery.resume()
                    else { return }
                    self.tell(motion)
                }
            },
            center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) {
                [weak self] note in
                let info = Info(note)
                MainActor.assumeIsolated { self?.keyboardWillMove(info) }
            },
            center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) {
                [weak self] note in
                let info = Info(note)
                MainActor.assumeIsolated { self?.tellGone(info) }
            },
            center.addObserver(forName: UIResponder.keyboardDidHideNotification, object: nil, queue: .main) {
                [weak self] note in
                let info = Info(note)
                MainActor.assumeIsolated { self?.keyboardDidHide(info) }
            },
        ]
    }

    isolated deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    /// Selecting text in the page takes the keyboard away from the app's own
    /// field, and iOS then reports a frame of the old height last, never one
    /// of none. What covers nothing is said here, whoever has the focus.
    private func tellGone(_ info: Info) {
        guard let scene = webView?.window?.windowScene else { return }
        let gone = KeyboardMotion(height: 0, duration: info.duration, curve: info.curve)
        if let next = delivery.receive(gone, active: scene.activationState == .foregroundActive) { tell(next) }
    }

    private func keyboardDidHide(_ info: Info) {
        tellGone(info)
        // Locking the phone also hides the keyboard. It is not a request
        // to end editing or collapse a draft on return.
        guard let webView, webView.window?.windowScene?.activationState == .foregroundActive else { return }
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
        let motion = KeyboardMotion(height: height, duration: info.duration, curve: info.curve)
        if let next = delivery.receive(motion, active: window.windowScene?.activationState == .foregroundActive) {
            tell(next)
        }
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

/// A lock/unlock can hide and restore the keyboard while WebKit is suspended.
/// Deliver at most the final edge, without replaying elapsed animation time.
struct KeyboardDelivery {
    private var lastHeight: Double?
    private var pending: KeyboardMotion?

    mutating func receive(_ motion: KeyboardMotion, active: Bool) -> KeyboardMotion? {
        guard active else {
            pending = motion
            return nil
        }
        pending = nil
        guard lastHeight != motion.height.rounded() else { return nil }
        lastHeight = motion.height.rounded()
        return motion
    }

    mutating func resume() -> KeyboardMotion? {
        guard let pending else { return nil }
        return receive(KeyboardMotion(height: pending.height, duration: 0, curve: pending.curve), active: true)
    }
}
