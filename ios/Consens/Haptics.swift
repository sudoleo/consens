import ConsensKit
import UIKit

/// The Taptic Engine for the page (`haptics` in the bridge) and the native
/// controls. A cold generator answers tens of milliseconds late, and a tap
/// that comes after the moment it marks feels like a fault. iOS lets a
/// prepared one go cold again after a few seconds, so a control prepares
/// what its release will play when the finger lands.
final class Haptics {
    private let selection: UISelectionFeedbackGenerator
    private let light: UIImpactFeedbackGenerator
    private let medium: UIImpactFeedbackGenerator
    private let notification: UINotificationFeedbackGenerator

    init(view: UIView) {
        selection = UISelectionFeedbackGenerator(view: view)
        light = UIImpactFeedbackGenerator(style: .light, view: view)
        medium = UIImpactFeedbackGenerator(style: .medium, view: view)
        notification = UINotificationFeedbackGenerator(view: view)
    }

    func prepare(_ kind: HapticKind) {
        generator(for: kind).prepare()
    }

    func play(_ kind: HapticKind) {
        switch kind {
        case .selection: selection.selectionChanged()
        case .light: light.impactOccurred()
        case .medium: medium.impactOccurred()
        case .success: notification.notificationOccurred(.success)
        case .warning: notification.notificationOccurred(.warning)
        case .error: notification.notificationOccurred(.error)
        }
        // The next tick of the same drag may follow at once.
        prepare(kind)
    }

    private func generator(for kind: HapticKind) -> UIFeedbackGenerator {
        switch kind {
        case .selection: selection
        case .light: light
        case .medium: medium
        case .success, .warning, .error: notification
        }
    }
}
