import UIKit

/// A drag can reverse before release. Keep the two detents far enough
/// apart to avoid repeatedly ticking around the midpoint.
struct DraftStops {
    let compact: CGFloat
    let open: CGFloat
    var travel: CGFloat { max(0, open - compact) }

    func position(_ height: CGFloat) -> CGFloat {
        min(1, max(0, (height - compact) / max(1, travel)))
    }

    func shouldOpen(_ height: CGFloat, wasOpen: Bool) -> Bool {
        position(height) > (wasOpen ? 0.4 : 0.6)
    }

    func following(_ height: CGFloat) -> CGFloat {
        let clamped = min(open, max(compact, height))
        let extra = height - clamped
        return clamped + extra / (3 + abs(extra) / 10)
    }

    /// The finger's speed as the spring takes it over, in ways to the stop per
    /// second. From about 20 on the 0.32 s spring would shoot past the stop,
    /// and the open one ends right below the header.
    func push(_ speed: CGFloat, from height: CGFloat, open: Bool) -> CGFloat {
        let way = (open ? self.open : compact) - height
        return abs(way) < 1 ? 0 : min(20, max(-20, speed / way))
    }
}

/// The hit target straddles the glass edge so a pull never has to start
/// on text, a selection handle or the scrolling part of a long draft.
final class DraftHandle: UIButton {
    private let left = UIView()
    private let right = UIView()
    private var progress: CGFloat = 0

    init() {
        super.init(frame: .zero)
        accessibilityIdentifier = "chat.resize"
        isHidden = true
        for arm in [left, right] {
            arm.isUserInteractionEnabled = false
            arm.bounds.size = CGSize(width: 16, height: 3.5)
            arm.layer.cornerRadius = 1.75
            arm.backgroundColor = .secondaryLabel
            addSubview(arm)
        }
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        left.center = CGPoint(x: bounds.midX - 7, y: bounds.maxY - 13)
        right.center = CGPoint(x: bounds.midX + 7, y: left.center.y)
    }

    override var isHighlighted: Bool {
        didSet { updateArms() }
    }

    func show(progress: CGFloat) {
        self.progress = progress
        updateArms()
    }

    private func updateArms() {
        let angle = (progress * 2 - 1) * 0.28
        let scale: CGFloat = isHighlighted && !UIAccessibility.isReduceMotionEnabled ? 1.1 : 1
        left.transform = CGAffineTransform(rotationAngle: angle).scaledBy(x: scale, y: scale)
        right.transform = CGAffineTransform(rotationAngle: -angle).scaledBy(x: scale, y: scale)
        for arm in [left, right] {
            arm.backgroundColor = isHighlighted ? .label : .secondaryLabel
        }
    }
}
