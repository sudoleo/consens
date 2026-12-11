import Foundation

/// The keyboard's next move as the page receives it (`keyboard` in the
/// bridge): how much of the page it will cover, and how it gets there.
///
/// iOS says this before the keyboard moves. The web view itself learns the
/// new size only once the keyboard stands, so a composer that waited for the
/// web's own report rose behind the keyboard and left a gap when it went.
public struct KeyboardMotion: Equatable, Sendable {
    /// What the keyboard will cover of the page's bottom, in CSS pixels
    /// (points: the app's web view is never zoomed). 0 when it goes.
    public let height: Double
    /// Seconds, as iOS reports it.
    public let duration: Double
    /// `UIView.AnimationCurve`'s raw value. The keyboard's own is 7, which
    /// UIKit has no name for.
    public let curve: Int

    public static let eventName = "consens-native:keyboard"

    public init(height: Double, duration: Double, curve: Int) {
        self.height = max(0, height)
        self.duration = max(0, duration)
        self.curve = curve
    }

    /// The event's `detail`: whole pixels and milliseconds, and the move's
    /// curve as a CSS timing function.
    public var detail: [String: Any] {
        ["height": Int(height.rounded()), "duration": Int((duration * 1000).rounded()), "easing": easing]
    }

    /// CSS for the curve. The keyboard's own (7) is a spring UIKit keeps to
    /// itself; the cubic Bézier is the one `--ease-keyboard` in
    /// static/css/foundation.css follows it with.
    public var easing: String {
        switch curve {
        case 0: "ease-in-out"
        case 1: "ease-in"
        case 2: "ease-out"
        case 3: "linear"
        default: "cubic-bezier(0.38, 0.7, 0.125, 1)"
        }
    }

    /// What the keyboard covers of a view: the part of its frame below the
    /// keyboard's top edge, both in the same coordinates. A keyboard that is
    /// off the screen, or floats above the view's bottom (iPad), covers nothing.
    public static func overlap(viewMinY: Double, viewMaxY: Double, keyboardMinY: Double, keyboardMaxY: Double)
        -> Double
    {
        guard keyboardMaxY >= viewMaxY - 1, keyboardMinY < viewMaxY else { return 0 }
        return viewMaxY - max(keyboardMinY, viewMinY)
    }
}
