import ConsensKit
import UIKit

/// The Taptic Engine for the page (`haptics` in the bridge). The generators
/// stay prepared: a cold one answers tens of milliseconds late, and a tap
/// that comes after the moment it marks feels like a fault.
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
        prepare()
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
        prepare()
    }

    private func prepare() {
        selection.prepare()
        light.prepare()
        medium.prepare()
        notification.prepare()
    }
}
