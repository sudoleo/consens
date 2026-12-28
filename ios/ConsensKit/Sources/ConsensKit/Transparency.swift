import Foundation

/// The person's "Reduce Transparency" and "Increase Contrast" as the page
/// receives them (`transparency` in the bridge).
public struct Transparency: Equatable, Sendable {
    public let reduced: Bool
    public let contrast: Bool

    public static let eventName = "consens-native:transparency"

    public init(reduced: Bool, contrast: Bool) {
        self.reduced = reduced
        self.contrast = contrast
    }

    public var detail: [String: Any] { ["reduced": reduced, "contrast": contrast] }
}
