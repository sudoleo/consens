import ConsensKit
import UIKit

/// Tells the page whether the person wants less transparency or more contrast
/// (`transparency` in the bridge). Inside an app WebKit does not answer
/// `prefers-reduced-transparency`, and `prefers-contrast` not every time, so
/// the page's sheets would stay glass while the app's own bars turn solid.
final class TransparencyRelay {
    private let tell: (Transparency) -> Void
    private var observers: [NSObjectProtocol] = []

    init(tell: @escaping (Transparency) -> Void) {
        self.tell = tell
        observers = [
            UIAccessibility.reduceTransparencyStatusDidChangeNotification,
            UIAccessibility.darkerSystemColorsStatusDidChangeNotification,
        ].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.report() }
            }
        }
    }

    isolated deinit {
        observers.forEach(NotificationCenter.default.removeObserver)
    }

    /// Also for every page that has just painted: it starts with glass.
    func report() {
        tell(
            Transparency(
                reduced: UIAccessibility.isReduceTransparencyEnabled,
                contrast: UIAccessibility.isDarkerSystemColorsEnabled))
    }
}
