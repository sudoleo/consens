import ConsensKit
import SwiftUI
import UIKit

/// The same UIKit responder stays mounted from the first frame through
/// loading, changes to the draft, sending and the arrival of the answer.
struct ChatComposer: UIViewRepresentable {
    let chat: ChatSession
    let launching: Bool

    func makeUIView(context: Context) -> Dock {
        Dock(chat: chat)
    }

    func updateUIView(_ dock: Dock, context: Context) {
        dock.update(chat.controls, launching: launching)
    }

    final class Dock: UIView, UITextViewDelegate {
        private let chat: ChatSession
        private let plus = UIButton(type: .system)
        private let glass = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
        private let input = QuestionView()
        private let hint = UILabel()
        private let latest = UIButton(type: .system)
        private let mic = UIButton(type: .system)
        private let submit = UIButton(type: .custom)
        private let disc = UIView()
        private let glyph = UIImageView()
        private let demoLabel = UILabel()
        private lazy var submitContent = UIStackView(arrangedSubviews: [glyph, demoLabel])
        private var action: ChatControls.Submit = .disabled
        private var language: AppNavigation.Language?
        private let inlineSlot = UILayoutGuide()
        private var lastSlot = CGSize.zero
        private var aboveButtons = false
        private var measuredText = false
        private lazy var fieldHeight = glass.heightAnchor.constraint(equalToConstant: 50)
        private lazy var latestBottom = latest.bottomAnchor.constraint(equalTo: glass.topAnchor, constant: -10)
        private lazy var rest = glass.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor)
        private lazy var micWidth = mic.widthAnchor.constraint(equalToConstant: 0)
        private lazy var submitWidth = submit.widthAnchor.constraint(equalToConstant: 46)
        private lazy var actionHeight = mic.heightAnchor.constraint(equalToConstant: 48)
        private lazy var textTop = input.topAnchor.constraint(equalTo: glass.contentView.topAnchor)
        private static let textMargin: CGFloat = 16
        private lazy var inline = [
            input.leadingAnchor.constraint(equalTo: inlineSlot.leadingAnchor),
            input.trailingAnchor.constraint(equalTo: inlineSlot.trailingAnchor),
            input.bottomAnchor.constraint(equalTo: glass.contentView.bottomAnchor),
        ]
        private lazy var expanded = [
            input.leadingAnchor.constraint(equalTo: glass.contentView.leadingAnchor, constant: Self.textMargin),
            input.trailingAnchor.constraint(equalTo: glass.contentView.trailingAnchor, constant: -Self.textMargin),
            input.bottomAnchor.constraint(equalTo: plus.topAnchor),
        ]

        init(chat: ChatSession) {
            self.chat = chat
            super.init(frame: .zero)
            chat.field = input
            backgroundColor = .clear
            glass.cornerConfiguration = .capsule(maximumRadius: 26)
            let content = glass.contentView
            addSubview(glass)
            addSubview(latest)
            content.addLayoutGuide(inlineSlot)
            content.addSubview(plus)
            content.addSubview(input)
            content.addSubview(hint)
            content.addSubview(mic)
            content.addSubview(submit)
            submit.addSubview(disc)
            disc.addSubview(submitContent)
            for view in [plus, glass, input, hint, mic, submit, disc, submitContent, latest] {
                view.translatesAutoresizingMaskIntoConstraints = false
            }
            // The higher edge wins. The guide moves with an interactive
            // dismissal, including an aborted one, without a display link.
            rest.priority = .defaultHigh
            let keyboard = glass.bottomAnchor.constraint(lessThanOrEqualTo: keyboardLayoutGuide.topAnchor, constant: -8)
            keyboardLayoutGuide.keyboardDismissPadding = 58
            NSLayoutConstraint.activate(
                [
                    rest, keyboard, fieldHeight, latestBottom,
                    latest.centerXAnchor.constraint(equalTo: safeAreaLayoutGuide.centerXAnchor),
                    latest.widthAnchor.constraint(equalToConstant: 44),
                    latest.heightAnchor.constraint(equalTo: latest.widthAnchor),
                    glass.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 16),
                    glass.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -16),
                    plus.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 2),
                    plus.bottomAnchor.constraint(equalTo: mic.bottomAnchor),
                    plus.widthAnchor.constraint(equalToConstant: 46),
                    plus.heightAnchor.constraint(equalTo: mic.heightAnchor),
                    inlineSlot.leadingAnchor.constraint(equalTo: plus.trailingAnchor, constant: 2),
                    inlineSlot.trailingAnchor.constraint(equalTo: mic.leadingAnchor),
                    inlineSlot.topAnchor.constraint(equalTo: plus.topAnchor),
                    inlineSlot.bottomAnchor.constraint(equalTo: content.bottomAnchor),
                    textTop,
                    hint.leadingAnchor.constraint(equalTo: inlineSlot.leadingAnchor),
                    hint.trailingAnchor.constraint(lessThanOrEqualTo: inlineSlot.trailingAnchor),
                    hint.centerYAnchor.constraint(equalTo: mic.centerYAnchor),
                    micWidth, actionHeight,
                    mic.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -1),
                    mic.trailingAnchor.constraint(equalTo: submit.leadingAnchor),
                    submitWidth,
                    submit.heightAnchor.constraint(equalTo: mic.heightAnchor),
                    submit.bottomAnchor.constraint(equalTo: mic.bottomAnchor),
                    submit.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -2),
                    disc.heightAnchor.constraint(equalToConstant: 36),
                    disc.widthAnchor.constraint(equalTo: submit.widthAnchor, constant: -10),
                    disc.centerXAnchor.constraint(equalTo: submit.centerXAnchor),
                    disc.centerYAnchor.constraint(equalTo: submit.centerYAnchor),
                    submitContent.centerXAnchor.constraint(equalTo: disc.centerXAnchor),
                    submitContent.centerYAnchor.constraint(equalTo: disc.centerYAnchor),
                ] + inline)
            plus.setImage(symbol("plus", size: 19, weight: .medium), for: .normal)
            plus.tintColor = .label
            plus.accessibilityIdentifier = "chat.options"
            plus.addAction(
                UIAction { [weak chat] _ in
                    if chat?.controls?.menus != true { chat?.perform(.options) }
                }, for: .touchUpInside)
            latest.configuration = .glass()
            latest.configuration?.image = symbol("arrow.down", size: 17, weight: .semibold)
            latest.configuration?.contentInsets = .zero
            latest.tintColor = .label
            latest.alpha = 0
            latest.isEnabled = false
            latest.accessibilityIdentifier = "chat.latest"
            latest.addAction(UIAction { [weak chat] _ in chat?.perform(.latest) }, for: .touchUpInside)

            input.chat = chat
            input.delegate = self
            input.backgroundColor = .clear
            input.textColor = .label
            input.tintColor = .label
            input.textContainer.lineFragmentPadding = 0
            input.textContainerInset = .zero
            input.contentInsetAdjustmentBehavior = .never
            input.isScrollEnabled = false
            input.scrollsToTop = false
            input.keyboardDismissMode = .interactive
            input.returnKeyType = .default
            input.autocapitalizationType = .sentences
            input.accessibilityIdentifier = "chat.question"
            hint.textColor = .secondaryLabel
            hint.adjustsFontSizeToFitWidth = true
            hint.baselineAdjustment = .alignCenters
            hint.isUserInteractionEnabled = false
            hint.isAccessibilityElement = false
            hint.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

            mic.setImage(symbol("mic", size: 20, weight: .medium), for: .normal)
            mic.tintColor = .label
            mic.accessibilityIdentifier = "chat.dictate"
            mic.addAction(UIAction { [weak chat] _ in chat?.perform(.dictate) }, for: .touchUpInside)
            disc.cornerConfiguration = .capsule()
            disc.isUserInteractionEnabled = false
            submitContent.alignment = .center
            submitContent.spacing = 6
            demoLabel.isHidden = true
            demoLabel.isAccessibilityElement = false
            demoLabel.textColor = UIColor(resource: .ground)
            glyph.contentMode = .center
            submit.accessibilityIdentifier = "chat.submit"
            submit.addAction(UIAction { [weak self] _ in self?.submitTapped() }, for: .touchUpInside)
            submit.addAction(UIAction { [weak self] _ in self?.press(true) }, for: [.touchDown, .touchDragEnter])
            submit.addAction(
                UIAction { [weak self] _ in self?.press(false) },
                for: [.touchUpInside, .touchUpOutside, .touchCancel, .touchDragExit])
            updateFont()
            registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self]) {
                (dock: Dock, _: UITraitCollection) in dock.updateFont()
            }
        }

        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            scheduleFocus()
        }

        private func scheduleFocus() {
            // Avoid changing SwiftUI state inside updateUIView.
            Task { [weak self] in self?.chat.focusIfRequested() }
        }

        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            !isHidden && (glass.frame.contains(point) || (latest.isEnabled && latest.frame.contains(point)))
        }

        override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
            let hit = super.hitTest(point, with: event)
            // The empty inner margin of the capsule is also a writing target.
            if (hit === glass || hit === glass.contentView) && input.isEditable { return input }
            return hit
        }

        private func symbol(_ name: String, size: CGFloat, weight: UIImage.SymbolWeight) -> UIImage? {
            UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: weight))
        }

        private func updateFont() {
            let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection)
            input.font = font
            hint.font = font
            hint.minimumScaleFactor = min(1, 17 / font.pointSize)
            demoLabel.font = .systemFont(ofSize: min(17, max(14, font.pointSize - 2)), weight: .semibold)
            updateSubmitWidth()
            actionHeight.constant = max(48, ceil(font.lineHeight) + 18)
            updateInsets(font)
            measuredText = false
            setNeedsLayout()
        }

        private func updateInsets(_ font: UIFont) {
            // Part of the inset must stay outside the scrolling text view
            // so that a long draft cannot scroll into the rounded corners.
            textTop.constant = aboveButtons ? 10 : 0
            let inset = (actionHeight.constant + 2 - ceil(font.lineHeight)) / 2
            input.textContainerInset = UIEdgeInsets(top: inset - textTop.constant, left: 0, bottom: 4, right: 0)
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard !isHidden else { return }
            if lastSlot != CGSize(width: inlineSlot.layoutFrame.width, height: bounds.height) || !measuredText {
                measure()
            }
        }

        private func measure() {
            let narrow = inlineSlot.layoutFrame.width
            let wide = glass.contentView.bounds.width - 2 * Self.textMargin
            guard narrow > 0, wide > 0, let font = input.font else { return }
            lastSlot = CGSize(width: narrow, height: bounds.height)
            measuredText = true
            func fit(_ width: CGFloat) -> CGFloat {
                ceil(input.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
                    + textTop.constant
            }
            // TextKit includes the font's leading between baselines.
            // Reserve whole lines at the limit, also at larger text sizes.
            let padding = textTop.constant + input.textContainerInset.top + input.textContainerInset.bottom
            let line = (font.lineHeight + font.leading).rounded()
            let singleLine = padding + line * 1.5
            // A line that only fits above the buttons must stay there. Most
            // edits in a long draft need just one measurement at full width.
            var needed = input.hasText ? fit(aboveButtons ? wide : narrow) : 0
            let wrap = needed > singleLine || (aboveButtons && input.hasText && fit(narrow) > singleLine)
            if wrap != aboveButtons {
                NSLayoutConstraint.deactivate(aboveButtons ? expanded : inline)
                aboveButtons = wrap
                updateInsets(font)
                NSLayoutConstraint.activate(wrap ? expanded : inline)
                if wrap { needed = fit(wide) }
            }
            let buttons: CGFloat = wrap ? actionHeight.constant + 1 : 0
            let minimum = wrap ? ceil(max(line, font.lineHeight) + padding) + buttons : actionHeight.constant + 2
            let lines = min(6, max(1, floor((bounds.height * 0.24 - buttons - padding) / line)))
            let maximum = max(minimum, ceil(line * lines + padding) + buttons)
            needed += buttons
            let height = min(maximum, max(minimum, needed))
            if input.isScrollEnabled != (needed > maximum) {
                input.isScrollEnabled = needed > maximum
                if !input.isScrollEnabled { input.setContentOffset(.zero, animated: false) }
            }
            fieldHeight.constant = height
            keyboardLayoutGuide.keyboardDismissPadding = height + 8
            chat.measured(height)
        }

        private func press(_ active: Bool) {
            let shrink = active && !UIAccessibility.isReduceMotionEnabled
            UIView.animate(
                withDuration: active ? 0 : 0.15, delay: 0,
                options: [.allowUserInteraction, .beginFromCurrentState, .curveEaseOut]
            ) {
                self.disc.transform = shrink ? CGAffineTransform(scaleX: 0.9, y: 0.9) : .identity
                self.disc.alpha = active ? 0.7 : 1
            }
        }

        private func submitTapped() {
            switch action {
            case .disabled: return
            case .send: chat.perform(.send)
            case .stop: chat.perform(.stop)
            case .demo: chat.perform(.demo)
            }
        }

        private func updateSubmitWidth() {
            // Only the empty field lends room to the demo. Send and Stop
            // keep the same target and never move the caret on a response.
            submitWidth.constant =
                action == .demo
                ? ceil(submitContent.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize).width) + 38 : 46
        }

        private func updateAction(_ next: ChatControls.Submit, locale: Locale) {
            action = next
            submit.isEnabled = next != .disabled
            demoLabel.isHidden = next != .demo
            switch next {
            case .send, .disabled:
                glyph.image = symbol("arrow.up", size: 18, weight: .bold)
                submit.accessibilityLabel = String(localized: "Send message", locale: locale)
            case .stop:
                glyph.image = symbol("stop.fill", size: 14, weight: .medium)
                submit.accessibilityLabel = String(localized: "Stop response", locale: locale)
            case .demo:
                glyph.image = symbol("play.fill", size: 11, weight: .semibold)
                demoLabel.text = String(localized: "Demo", locale: locale)
                submit.accessibilityLabel = String(localized: "Try the demo", locale: locale)
            }
            disc.backgroundColor = submit.isEnabled ? UIColor(resource: .ink) : .tertiaryLabel
            // Glass applies vibrancy to template symbols. The arrow sits on
            // an opaque disc, so its contrast must come from the disc alone.
            glyph.image = glyph.image?.withTintColor(UIColor(resource: .ground), renderingMode: .alwaysOriginal)
            updateSubmitWidth()
        }

        func update(_ controls: ChatControls?, launching: Bool) {
            let wasHidden = isHidden
            isHidden = !launching && controls?.visible != true
            let locale = controls.map { Locale(identifier: $0.language.rawValue) } ?? .current
            let onStart = launching || controls?.surface == .start
            let offset = CGFloat(onStart ? BridgeManifest.current.tabBarHeight : 0) + 8
            // Covered and web surfaces say nothing about the tab bar under
            // the next chat. Keep the last resting place while away.
            if !isHidden && rest.constant != -offset {
                rest.constant = -offset
                if wasHidden {
                    UIView.performWithoutAnimation { self.layoutIfNeeded() }
                } else if window != nil && !UIAccessibility.isReduceMotionEnabled {
                    UIView.animate(
                        withDuration: 0.3, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]
                    ) {
                        self.layoutIfNeeded()
                    }
                }
            }
            if input.text != chat.draft {
                input.text = chat.draft
                input.undoManager?.removeAllActions()
                let end = chat.draft.utf16.count
                input.selectedRange = NSRange(location: min(chat.caret ?? end, end), length: 0)
                measuredText = false
                setNeedsLayout()
            }
            hint.isHidden = !input.text.isEmpty
            hint.text = controls?.placeholder ?? String(localized: "Ask anything", locale: locale)
            input.accessibilityLabel = hint.text
            input.isEditable = launching || controls?.editable == true
            plus.isEnabled = !launching && controls?.attach == true
            if (plus.menu != nil) != (controls?.menus == true) {
                plus.menu = controls?.menus == true ? chat.systemMenu(.options) : nil
                plus.showsMenuAsPrimaryAction = plus.menu != nil
                plus.preferredMenuElementOrder = .fixed
            }
            plus.accessibilityLabel = String(localized: "Chat options", locale: locale)
            latest.accessibilityLabel = String(localized: "Scroll to the latest message", locale: locale)
            updateLatest(controls?.latestInset)
            mic.isHidden = launching || controls?.dictate != true
            micWidth.constant = mic.isHidden ? 0 : 44
            mic.accessibilityLabel = String(localized: "Dictate", locale: locale)
            let next: ChatControls.Submit = launching ? .disabled : controls?.submit ?? .disabled
            if next != action || language != controls?.language || glyph.image == nil {
                language = controls?.language
                updateAction(next, locale: locale)
            }
            scheduleFocus()
        }

        private func updateLatest(_ inset: Int?) {
            if let inset { latestBottom.constant = -10 - CGFloat(inset) }
            let visible = inset != nil
            guard visible != latest.isEnabled else { return }
            latest.isEnabled = visible
            latest.accessibilityElementsHidden = !visible
            latest.isAccessibilityElement = visible
            let reduce = UIAccessibility.isReduceMotionEnabled
            UIView.animate(
                withDuration: reduce ? 0 : 0.18, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]
            ) {
                self.latest.alpha = visible ? 1 : 0
                self.latest.transform = visible || reduce ? .identity : CGAffineTransform(translationX: 0, y: 6)
            }
        }

        func textViewDidChange(_ textView: UITextView) {
            hint.isHidden = !input.text.isEmpty
            chat.edited(textView.text)
            measure()
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            chat.editingChanged(true)
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            chat.editingChanged(false)
        }
    }
}

private final class QuestionView: UITextView {
    weak var chat: ChatSession?

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        // The software return key and Shift-Return insert a newline.
        // An input method has first claim on Return to confirm a candidate.
        if presses.count == 1, let key = presses.first?.key,
            key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter,
            key.modifierFlags.isDisjoint(with: [.shift, .control, .alternate]),
            markedTextRange == nil, chat?.controls?.submit == .send
        {
            chat?.perform(.send)
            return
        }
        super.pressesBegan(presses, with: event)
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), isEditable, chat?.controls?.attach == true, UIPasteboard.general.hasImages {
            return true
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        // Only a deliberate paste reads the clipboard. UIKit handles normal
        // text, including copied spreadsheet cells which also have a picture.
        guard let chat, let controls = chat.controls, controls.visible, isEditable else { return super.paste(sender) }
        let board = UIPasteboard.general
        if controls.attach, board.hasImages, !board.hasStrings, let images = board.images, !images.isEmpty {
            chat.paste(Array(images.prefix(3)))
            return
        }
        if let limit = controls.pasteLimit, let pasted = board.string, pasted.utf16.count > limit / 8,
            text.utf16.count - selectedRange.length + pasted.utf16.count > limit
        {
            chat.paste(pasted)
            return
        }
        super.paste(sender)
    }
}
