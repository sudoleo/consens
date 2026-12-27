import ConsensKit
import UIKit

/// Who checks the answer, above the question field of the empty start. It
/// belongs to the field and rides with it over the keyboard.
final class ReviewersRow: UIButton {
    private let icons = UIStackView()
    private let label = UILabel()
    private let chevron = UIImageView()
    private lazy var row = UIStackView(arrangedSubviews: [icons, label, chevron])
    private var providers: String?
    private var named: String?
    private var counted = ""
    private var fittedWidth: CGFloat?

    init(chat: ChatSession) {
        super.init(frame: .zero)
        accessibilityIdentifier = "chat.reviewers"
        // The row stays one line beside the marks, as the header does.
        maximumContentSizeCategory = .extraExtraExtraLarge
        preferredMenuElementOrder = .fixed
        icons.spacing = 6
        label.textColor = .label
        label.adjustsFontSizeToFitWidth = true
        label.minimumScaleFactor = 0.7
        chevron.tintColor = .secondaryLabel
        chevron.setContentCompressionResistancePriority(.required, for: .horizontal)
        row.spacing = 8
        row.alignment = .center
        row.isUserInteractionEnabled = false
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: leadingAnchor),
            row.trailingAnchor.constraint(equalTo: trailingAnchor),
            row.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        addAction(UIAction { [weak chat] _ in chat?.perform(.model) }, for: .touchUpInside)
        updateFont()
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self]) {
            (row: ReviewersRow, _: UITraitCollection) in row.updateFont()
        }
    }

    required init?(coder: NSCoder) { nil }

    override var isHighlighted: Bool {
        didSet { row.alpha = isHighlighted ? 0.5 : 1 }
    }

    func show(_ controls: ChatControls, choices: UIMenu?) {
        fittedWidth = nil
        counted = controls.reviewers ?? ""
        named = controls.named.flatMap { $0.isEmpty ? nil : $0 }
        if providers != controls.providers {
            providers = controls.providers
            for icon in icons.arrangedSubviews { icon.removeFromSuperview() }
            for key in (controls.providers ?? "").split(separator: ",").prefix(6) {
                guard let image = UIImage(named: "reviewer-" + key) else { continue }
                let icon = UIImageView(image: image)
                icon.contentMode = .scaleAspectFit
                icon.tintColor = .label
                icon.widthAnchor.constraint(equalToConstant: 19).isActive = true
                icon.heightAnchor.constraint(equalToConstant: 19).isActive = true
                icons.addArrangedSubview(icon)
            }
            icons.isHidden = icons.arrangedSubviews.isEmpty
        }
        // A guest is asked to sign in, there is nothing to choose yet.
        if (menu != nil) != (choices != nil) {
            menu = choices
            showsMenuAsPrimaryAction = choices != nil
        }
        accessibilityLabel = named ?? counted
        accessibilityHint = String(
            localized: "Choose reviewers", locale: Locale(identifier: controls.language.rawValue))
        setNeedsLayout()
    }

    /// The names where they fit on one line, else how many there are. The
    /// marks say who in both.
    func fit(_ width: CGFloat) {
        guard width != fittedWidth else { return }
        fittedWidth = width
        let marks = CGFloat(icons.arrangedSubviews.count)
        let around =
            (marks > 0 ? marks * 19 + (marks - 1) * icons.spacing + row.spacing : 0)
            + row.spacing + chevron.intrinsicContentSize.width
        // Measured outside the label: each new text there asks for another layout.
        let font: [NSAttributedString.Key: Any] = [.font: label.font as Any]
        let fits = named.map { ceil(($0 as NSString).size(withAttributes: font).width) + around <= width }
        let words = fits == true ? named : counted
        if label.text != words { label.text = words }
    }

    private func updateFont() {
        fittedWidth = nil
        let base = UIFont.systemFont(ofSize: 15, weight: .medium)
        label.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: base, compatibleWith: traitCollection)
        chevron.image = UIImage(
            systemName: "chevron.down",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 10, weight: .bold))
        superview?.setNeedsLayout()
    }
}
