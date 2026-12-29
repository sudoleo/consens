import ConsensKit
import SwiftUI
import UIKit

/// The same UIKit responder stays mounted from the first frame through
/// loading, changes to the draft, sending and the arrival of the answer.
struct ChatComposer: UIViewRepresentable {
    let chat: ChatSession
    let launching: Bool
    /// The remembered start, as long as it stands in for the page's word.
    let start: ChatControls?
    /// Another tab was chosen, whether or not the page has followed yet.
    let leaving: Bool

    func makeUIView(context: Context) -> Dock {
        Dock(chat: chat)
    }

    func updateUIView(_ dock: Dock, context: Context) {
        dock.update(chat.controls, launching: launching, start: start, leaving: leaving)
    }

    final class Dock: UIView, UITextViewDelegate {
        private let chat: ChatSession
        private let plus = UIButton(type: .system)
        private let glass = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
        private let input = QuestionView()
        private let hint = HintLabel()
        /// Moves with the field, while the hint in it stays as it is.
        private let hintPlace = UIView()
        /// Takes the words for the next message that stand in the empty field.
        private let take = UIButton(type: .system)
        private let latest = UIButton(type: .system)
        private let helpers = HelperTray()
        private let plan = PlanTray()
        private let reviewers: ReviewersRow
        private let handle = DraftHandle()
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
        /// The empty start has room: the text stands above the buttons there
        /// from the first letter on.
        private var roomy = false
        private var measuredText = false
        private var draftSpring: UIViewPropertyAnimator?
        private var named = false
        private var longDraft = false
        private var compactHeight: CGFloat = 50
        private var naturalHeight: CGFloat = 50
        private var stops = DraftStops(compact: 50, open: 50)
        private var opened = false {
            didSet { if opened != oldValue { describeHandle() } }
        }
        private var dragStart: CGFloat?
        private var distanceFromEnd: CGFloat = 0
        private var detent = false
        private var room: CGFloat?
        private var trayHeight: CGFloat = 0
        private var handleInset: CGFloat = 0
        private var placeholder = ""
        private var suggestion: String?
        private var latestInset: Int?
        private var renderedChat: ChatControls?
        private static let handleSpace: CGFloat = 10
        private static let maximumOpenHeight: CGFloat = 480
        /// Holds a second line without a move.
        private static let roomyHeight: CGFloat = 120
        private lazy var fieldHeight = glass.heightAnchor.constraint(equalToConstant: 50)
        private lazy var latestBottom = latest.bottomAnchor.constraint(equalTo: glass.topAnchor, constant: -10)
        private lazy var rest = glass.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor)
        private lazy var micWidth = mic.widthAnchor.constraint(equalToConstant: 0)
        private lazy var submitWidth = submit.widthAnchor.constraint(equalToConstant: 46)
        private lazy var actionHeight = mic.heightAnchor.constraint(equalToConstant: 48)
        private lazy var textTop = input.topAnchor.constraint(equalTo: glass.contentView.topAnchor)
        private var textMargin: CGFloat { roomy ? 20 : 16 }
        private var textInset: CGFloat { aboveButtons ? (roomy ? 14 : 10) : 0 }
        private lazy var plusEdge = plus.leadingAnchor.constraint(equalTo: glass.contentView.leadingAnchor, constant: 2)
        private lazy var submitEdge = submit.trailingAnchor.constraint(
            equalTo: glass.contentView.trailingAnchor, constant: -2)
        private lazy var buttonEdge = mic.bottomAnchor.constraint(equalTo: glass.contentView.bottomAnchor, constant: -1)
        private lazy var textLeading = input.leadingAnchor.constraint(
            equalTo: glass.contentView.leadingAnchor, constant: 16)
        private lazy var textTrailing = input.trailingAnchor.constraint(
            equalTo: glass.contentView.trailingAnchor, constant: -16)
        private lazy var hintTop = hintPlace.topAnchor.constraint(equalTo: input.topAnchor)
        private lazy var inline = [
            input.leadingAnchor.constraint(equalTo: inlineSlot.leadingAnchor),
            input.trailingAnchor.constraint(equalTo: inlineSlot.trailingAnchor),
            input.bottomAnchor.constraint(equalTo: glass.contentView.bottomAnchor),
        ]
        private lazy var expanded = [
            textLeading, textTrailing, input.bottomAnchor.constraint(equalTo: plus.topAnchor),
        ]
        private lazy var hintInline = [
            hintPlace.leadingAnchor.constraint(equalTo: inlineSlot.leadingAnchor),
            hintPlace.trailingAnchor.constraint(lessThanOrEqualTo: inlineSlot.trailingAnchor),
            hintPlace.centerYAnchor.constraint(equalTo: mic.centerYAnchor),
        ]
        private lazy var hintBesideTake = hintPlace.trailingAnchor.constraint(
            lessThanOrEqualTo: take.leadingAnchor)
        private lazy var hintAbove = [
            hintPlace.leadingAnchor.constraint(equalTo: input.leadingAnchor),
            hintPlace.trailingAnchor.constraint(lessThanOrEqualTo: input.trailingAnchor), hintTop,
        ]

        init(chat: ChatSession) {
            self.chat = chat
            reviewers = ReviewersRow(chat: chat)
            super.init(frame: .zero)
            chat.field = input
            backgroundColor = .clear
            glass.cornerConfiguration = .capsule(maximumRadius: 26)
            let content = glass.contentView
            addSubview(glass)
            addSubview(latest)
            helpers.attach(to: glass, chat: chat, identifier: "chat.helpers")
            plan.attach(to: glass, chat: chat, identifier: "chat.plan")
            addSubview(reviewers)
            addSubview(handle)
            handle.translatesAutoresizingMaskIntoConstraints = false
            content.addLayoutGuide(inlineSlot)
            content.addSubview(plus)
            content.addSubview(input)
            content.addSubview(hintPlace)
            hintPlace.addSubview(hint)
            content.addSubview(take)
            content.addSubview(mic)
            content.addSubview(submit)
            submit.addSubview(disc)
            disc.addSubview(submitContent)
            for view in [
                plus, glass, input, hintPlace, hint, take, mic, submit, disc, submitContent, latest, reviewers,
            ] {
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
                    handle.centerXAnchor.constraint(equalTo: glass.centerXAnchor),
                    handle.bottomAnchor.constraint(equalTo: glass.topAnchor, constant: 24),
                    handle.widthAnchor.constraint(equalToConstant: 104),
                    handle.heightAnchor.constraint(equalToConstant: 44),
                    // Its text ends 11 points above the glass.
                    reviewers.bottomAnchor.constraint(equalTo: glass.topAnchor, constant: 2),
                    reviewers.heightAnchor.constraint(equalToConstant: 44),
                    reviewers.leadingAnchor.constraint(equalTo: glass.leadingAnchor, constant: 20),
                    reviewers.trailingAnchor.constraint(lessThanOrEqualTo: glass.trailingAnchor, constant: -8),
                    glass.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 16),
                    glass.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -16),
                    plusEdge,
                    plus.bottomAnchor.constraint(equalTo: mic.bottomAnchor),
                    plus.widthAnchor.constraint(equalToConstant: 46),
                    plus.heightAnchor.constraint(equalTo: mic.heightAnchor),
                    inlineSlot.leadingAnchor.constraint(equalTo: plus.trailingAnchor, constant: 2),
                    inlineSlot.trailingAnchor.constraint(equalTo: mic.leadingAnchor),
                    inlineSlot.topAnchor.constraint(equalTo: plus.topAnchor),
                    inlineSlot.bottomAnchor.constraint(equalTo: content.bottomAnchor),
                    take.trailingAnchor.constraint(equalTo: inlineSlot.trailingAnchor),
                    take.widthAnchor.constraint(equalToConstant: 44),
                    take.heightAnchor.constraint(equalTo: mic.heightAnchor),
                    take.centerYAnchor.constraint(equalTo: mic.centerYAnchor),
                    textTop,
                    micWidth, actionHeight, buttonEdge,
                    mic.trailingAnchor.constraint(equalTo: submit.leadingAnchor),
                    submitWidth,
                    submit.heightAnchor.constraint(equalTo: mic.heightAnchor),
                    submit.bottomAnchor.constraint(equalTo: mic.bottomAnchor),
                    submitEdge,
                    disc.heightAnchor.constraint(equalToConstant: 36),
                    disc.widthAnchor.constraint(equalTo: submit.widthAnchor, constant: -10),
                    disc.centerXAnchor.constraint(equalTo: submit.centerXAnchor),
                    disc.centerYAnchor.constraint(equalTo: submit.centerYAnchor),
                    submitContent.centerXAnchor.constraint(equalTo: disc.centerXAnchor),
                    submitContent.centerYAnchor.constraint(equalTo: disc.centerYAnchor),
                    hint.leadingAnchor.constraint(equalTo: hintPlace.leadingAnchor),
                    hint.trailingAnchor.constraint(equalTo: hintPlace.trailingAnchor),
                    hint.topAnchor.constraint(equalTo: hintPlace.topAnchor),
                    hint.bottomAnchor.constraint(equalTo: hintPlace.bottomAnchor),
                ] + inline + hintInline)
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
            reviewers.alpha = 0
            reviewers.isEnabled = false
            latest.addAction(UIAction { [weak chat] _ in chat?.perform(.latest) }, for: .touchUpInside)
            handle.addAction(UIAction { [weak self] _ in self?.toggleDraft() }, for: .touchUpInside)
            handle.addAction(UIAction { [weak chat] _ in chat?.haptics?.prepare(.light) }, for: .touchDown)
            handle.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(pullDraft(_:))))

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
            hintPlace.isUserInteractionEnabled = false
            hint.isAccessibilityElement = false
            hint.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

            take.setImage(symbol("arrow.up.left", size: 15, weight: .medium), for: .normal)
            take.tintColor = .secondaryLabel
            take.isHidden = true
            take.accessibilityIdentifier = "chat.suggestion"
            take.addAction(UIAction { [weak chat] _ in chat?.perform(.suggestion) }, for: .touchUpInside)
            mic.setImage(symbol("mic", size: 20, weight: .medium), for: .normal)
            mic.tintColor = .label
            mic.accessibilityIdentifier = "chat.dictate"
            mic.addAction(UIAction { [weak chat] _ in chat?.perform(.dictate) }, for: .touchUpInside)
            mic.addAction(UIAction { [weak chat] _ in chat?.touched(.dictate) }, for: .touchDown)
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
            submit.addAction(UIAction { [weak self] _ in self?.submitTouched() }, for: .touchDown)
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

        private var grip: CGRect {
            guard draftSpring != nil, let moving = handle.layer.presentation() else { return handle.frame }
            return moving.frame
        }

        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            !isHidden
                && (glass.frame.contains(point) || (latest.isEnabled && latest.frame.contains(point))
                    || (!helpers.isHidden && helpers.frame.contains(point))
                    || (!plan.isHidden && plan.frame.contains(point))
                    || (reviewers.isEnabled && reviewers.frame.contains(point))
                    || (!handle.isHidden && grip.contains(point)))
        }

        override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
            let hit = super.hitTest(point, with: event)
            // UIKit hit-tests the destination as soon as the spring starts.
            if draftSpring != nil, !handle.isHidden, !isHidden, alpha > 0.01, isUserInteractionEnabled {
                if grip.contains(point) { return handle }
                if hit === handle { return nil }
            }
            // The empty inner margin of the capsule is also a writing target.
            if (hit === glass || hit === glass.contentView) && input.isEditable { return input }
            return hit
        }

        private func symbol(_ name: String, size: CGFloat, weight: UIImage.SymbolWeight) -> UIImage? {
            UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: weight))
        }

        private func updateFont() {
            let body = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection)
            let font = roomy ? body.withSize((body.pointSize * 19 / 17).rounded()) : body
            input.font = font
            hint.font = font
            hint.minimumScaleFactor = min(1, 17 / font.pointSize)
            demoLabel.font = .systemFont(ofSize: min(17, max(14, body.pointSize - 2)), weight: .semibold)
            updateSubmitWidth()
            actionHeight.constant = max(48, ceil(body.lineHeight) + 18)
            updateInsets(font)
            measuredText = false
            setNeedsLayout()
        }

        private func updateInsets(_ font: UIFont) {
            // Part of the inset must stay outside the scrolling text view
            // so that a long draft cannot scroll into the rounded corners.
            let top = textInset
            textTop.constant = top
            let inset = roomy ? 16 : (actionHeight.constant + 2 - ceil(font.lineHeight)) / 2
            input.textContainerInset = UIEdgeInsets(top: inset - top, left: 0, bottom: roomy ? 2 : 4, right: 0)
            hintTop.constant = inset - top
        }

        private static let landing = "consens.keyboardLanding"
        private var previousCover: CGFloat = 0

        override func layoutSubviews() {
            let cover = safeAreaLayoutGuide.layoutFrame.maxY - keyboardLayoutGuide.layoutFrame.minY
            // After a partial pull UIKit can leave less than two frames for
            // the rest of the trip. The keyboard still covers the first one.
            let finish =
                (!helpers.isHidden || !plan.isHidden) && previousCover > 64 && cover <= 1
                && UIView.inheritedAnimationDuration < 0.08 && !UIAccessibility.isReduceMotionEnabled
            previousCover = cover
            if finish {
                let last = glass.frame.maxY
                UIView.performWithoutAnimation { super.layoutSubviews() }
                let travel = glass.frame.maxY - last
                if travel > 64 {
                    let drop = CABasicAnimation(keyPath: "position.y")
                    drop.isAdditive = true
                    drop.fromValue = -travel
                    drop.toValue = 0
                    drop.duration = 0.18
                    if let screen = window?.windowScene?.screen {
                        drop.preferredFrameRateRange = .chat(upTo: screen.maximumFramesPerSecond)
                    }
                    drop.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                    layer.add(drop, forKey: Self.landing)
                }
            } else {
                if cover > 1 { layer.removeAnimation(forKey: Self.landing) }
                super.layoutSubviews()
            }
            guard !isHidden else { return }
            if named { reviewers.fit(glass.bounds.width - 28) }
            if lastSlot != CGSize(width: inlineSlot.layoutFrame.width, height: bounds.height) || !measuredText {
                measure()
            } else if longDraft && room != availableHeight {
                // A compact field rides the keyboard by constraint. Until a
                // draft can expand, its position has no effect on its height.
                resize()
            }
        }

        private func measure() {
            let narrow = inlineSlot.layoutFrame.width
            let wide = glass.contentView.bounds.width - 2 * textMargin
            guard narrow > 0, wide > 0, let font = input.font else { return }
            lastSlot = CGSize(width: narrow, height: bounds.height)
            func fit(_ width: CGFloat) -> CGFloat {
                // Beyond the tallest open stop only scrolling matters. Reuse
                // TextKit's laid-out paragraphs at the field's actual width.
                if aboveButtons, naturalHeight > Self.maximumOpenHeight, input.bounds.width == width,
                    let layout = input.textLayoutManager
                {
                    var tall = false
                    layout.enumerateTextLayoutFragments(from: layout.documentRange.location, options: .ensuresLayout) {
                        fragment in
                        tall = fragment.layoutFragmentFrame.maxY > Self.maximumOpenHeight
                        return !tall
                    }
                    if tall { return Self.maximumOpenHeight + 1 }
                }
                return ceil(input.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
                    + textInset
            }
            // TextKit includes the font's leading between baselines.
            // Reserve whole lines at the limit, also at larger text sizes.
            let padding = textInset + input.textContainerInset.top + input.textContainerInset.bottom
            let line = (font.lineHeight + font.leading).rounded()
            let singleLine = padding + line * 1.5
            // A line that only fits above the buttons must stay there. Most
            // edits in a long draft need just one measurement at full width.
            var needed = input.hasText ? fit(aboveButtons ? wide : narrow) : 0
            let wrap = roomy || needed > singleLine || (aboveButtons && input.hasText && fit(narrow) > singleLine)
            if wrap != aboveButtons {
                NSLayoutConstraint.deactivate(aboveButtons ? expanded : inline)
                aboveButtons = wrap
                updateInsets(font)
                NSLayoutConstraint.activate(wrap ? expanded : inline)
                if wrap { needed = fit(wide) }
            }
            let buttons: CGFloat = wrap ? actionHeight.constant - buttonEdge.constant : 0
            var minimum = wrap ? ceil(max(line, font.lineHeight) + padding) + buttons : actionHeight.constant + 2
            if roomy { minimum = max(minimum, Self.roomyHeight) }
            let lines = min(6, max(1, floor((bounds.height * 0.24 - buttons - padding) / line)))
            let maximum = max(minimum, ceil(line * lines + padding) + buttons)
            needed += buttons
            let natural = max(minimum, needed)
            let compact = min(maximum, natural)
            let long = wrap && (needed > maximum || needed - buttons > padding + line * 2.5)
            // TextKit handles changes within a line. Leave constraints,
            // accessibility and the bridge alone until geometry changes.
            guard
                !measuredText || natural != naturalHeight || compact != compactHeight
                    || long != longDraft || (long && room != availableHeight)
            else { return }
            measuredText = true
            naturalHeight = natural
            compactHeight = compact
            longDraft = long
            resize()
        }

        private var availableHeight: CGFloat {
            // The WebKit height contract ends at 480. Leave the header,
            // a quotation or attachments and the jump button reachable.
            let top = safeAreaInsets.top + 74 + trayHeight + (latestInset == nil ? 0 : 64)
            return min(Self.maximumOpenHeight, glass.frame.maxY - top)
        }

        private func resize(draftMotion: Bool = false) {
            let room = availableHeight
            self.room = room
            let font = input.font
            let line = ((font?.lineHeight ?? 22) + (font?.leading ?? 0)).rounded()
            // The handle needs at least one line of usable travel. Its margin
            // shrinks with the remaining space, as do the tray and button gaps.
            let extra = longDraft ? min(Self.handleSpace, max(0, room - compactHeight - max(32, line))) : 0
            textTop.constant = textInset + extra
            if handleInset != extra {
                handleInset = extra
                handle.isHidden = extra == 0
                handle.alpha = extra / Self.handleSpace
                updateReviewers()
                placeLatest()
            }
            if handle.isHidden { dragStart = nil }
            // When the handle runs out of room there is still a line left
            // to give back. Keep following the keyboard until fully compact.
            if !longDraft || room <= compactHeight { opened = false }
            let compact = compactHeight + extra
            // Only align the fixed stop to whole lines. Rounding the moving
            // keyboard edge would jerk the handle back one line at a time.
            var limit = Self.maximumOpenHeight
            if naturalHeight + extra > limit {
                limit = compact + floor((limit - compact) / line) * line
            }
            stops = DraftStops(compact: compact, open: max(min(room, limit), compact))
            guard dragStart == nil else { return }
            let target = opened ? stops.open : stops.compact
            applyHeight(target, progress: opened ? 1 : 0)
            chat.measured(target, draftMotion: draftMotion)
        }

        private func describeHandle() {
            let locale = language.map { Locale(identifier: $0.rawValue) } ?? .current
            handle.accessibilityLabel =
                opened
                ? String(localized: "Collapse draft", locale: locale)
                : String(localized: "Expand draft", locale: locale)
        }

        private func applyHeight(_ height: CGFloat, progress: CGFloat) {
            handle.show(progress: progress)
            let scroll = naturalHeight + handleInset > height
            if input.isScrollEnabled != scroll {
                input.isScrollEnabled = scroll
                if !input.isScrollEnabled { input.setContentOffset(.zero, animated: false) }
            }
            fieldHeight.constant = height
            keyboardLayoutGuide.keyboardDismissPadding = height + 8
        }

        private func toggleDraft() {
            guard !handle.isHidden, dragStart == nil else { return }
            chat.haptics?.play(.light)
            settle(open: !opened)
        }

        /// Both Auto Layout and the text view already hold their destination.
        /// Interrupt only the draft spring, leaving keyboard travel intact.
        private func catchDraft() {
            guard let spring = draftSpring else { return }
            let height = glass.layer.presentation()?.bounds.height ?? fieldHeight.constant
            let end = input.layer.presentation()?.bounds.maxY ?? input.bounds.maxY
            draftSpring = nil
            spring.stopAnimation(true)
            UIView.performWithoutAnimation {
                applyHeight(height, progress: stops.position(height))
                layoutIfNeeded()
                if input.isScrollEnabled { input.contentOffset.y = max(0, end - input.bounds.height) }
                input.resizing = false
            }
        }

        @objc private func pullDraft(_ pan: UIPanGestureRecognizer) {
            pullDraft(pan.state, translation: pan.translation(in: self).y, velocity: pan.velocity(in: self).y)
        }

        func pullDraft(_ state: UIGestureRecognizer.State, translation: CGFloat, velocity: CGFloat = 0) {
            switch state {
            case .began:
                guard !handle.isHidden else { return }
                catchDraft()
                dragStart = fieldHeight.constant
                distanceFromEnd = max(0, input.contentSize.height - input.bounds.maxY)
                detent = opened
                chat.haptics?.prepare(.selection)
                fallthrough
            case .changed:
                guard let dragStart else { return }
                let raw = dragStart - translation
                let target = stops.shouldOpen(raw, wasOpen: detent)
                if target != detent {
                    detent = target
                    chat.haptics?.play(.selection)
                }
                if !UIAccessibility.isReduceMotionEnabled {
                    applyHeight(stops.following(raw, from: dragStart), progress: stops.position(raw))
                    layoutIfNeeded()
                    // Reveal earlier lines above the thumb. Keep the last
                    // visible line still while the top moves around it.
                    if input.isScrollEnabled {
                        input.contentOffset.y = max(0, input.contentSize.height - input.bounds.height - distanceFromEnd)
                    }
                }
            case .ended:
                guard let dragStart else { return }
                let projected = dragStart - translation - velocity * 0.13
                let target = stops.shouldOpen(projected, wasOpen: detent)
                if target != detent { chat.haptics?.play(.selection) }
                settle(open: target, speed: -velocity)
            case .cancelled, .failed:
                if dragStart != nil { settle(open: opened) }
            default: break
            }
        }

        /// `speed`: how fast the finger was opening the draft, in points per second.
        private func settle(open: Bool, speed: CGFloat = 0) {
            catchDraft()
            dragStart = nil
            opened = open
            let push = stops.push(speed, from: fieldHeight.constant, open: open)
            let animate = !UIAccessibility.isReduceMotionEnabled && UIView.areAnimationsEnabled && window != nil
            let changes = {
                self.resize(draftMotion: animate)
                self.layoutIfNeeded()
                if self.input.isScrollEnabled, self.input.isFirstResponder, let range = self.input.selectedTextRange {
                    let caret = self.input.caretRect(for: range.end)
                    self.input.scrollRectToVisible(caret.insetBy(dx: 0, dy: -6), animated: false)
                }
            }
            if !animate {
                UIView.performWithoutAnimation(changes)
            } else {
                // A layer mask takes the final bounds immediately. Let
                // UIKit clip the moving lines until the spring finishes.
                input.resizing = true
                let timing = UISpringTimingParameters(
                    duration: 0.32, bounce: 0.12, initialVelocity: CGVector(dx: push, dy: push))
                let spring = UIViewPropertyAnimator(duration: 0, timingParameters: timing)
                draftSpring = spring
                spring.addAnimations(changes)
                spring.addCompletion { [weak self, weak spring] _ in
                    guard let self, draftSpring === spring else { return }
                    draftSpring = nil
                    input.resizing = false
                }
                spring.startAnimation()
            }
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

        private func submitTouched() {
            switch action {
            case .send: chat.touched(.send)
            case .stop: chat.touched(.stop)
            case .disabled, .demo: return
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
            // A response can finish while the finger is on Stop. Never
            // send a waiting draft on the release of that same touch.
            if submit.isTracking && action != next {
                submit.cancelTracking(with: nil)
                press(false)
            }
            let becameReady = action == .disabled && next == .send && glyph.image != nil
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
            // One short lift when a draft becomes sendable, independent
            // of the press feedback on the disc and the next keystrokes.
            if becameReady && !isHidden && window != nil && !UIAccessibility.isReduceMotionEnabled {
                glyph.transform = CGAffineTransform(translationX: 0, y: 3).scaledBy(x: 0.8, y: 0.8)
                UIView.animate(
                    springDuration: 0.22, bounce: 0.18, options: [.allowUserInteraction, .beginFromCurrentState]
                ) {
                    self.glyph.transform = .identity
                }
            }
        }

        func update(_ controls: ChatControls?, launching: Bool, start: ChatControls? = nil, leaving: Bool = false) {
            let visible = !launching && !leaving && start == nil && controls?.visible == true
            let display = visible ? controls?.presentation : nil
            if let display, display == renderedChat {
                updateTray(controls, fades: true)
                if controls?.surface == .start { updateReviewers() }
                return
            }
            renderedChat = display
            let known = launching || controls?.visible == true
            let still = isHidden || window == nil || (UIAccessibility.isReduceMotionEnabled && !carried)
            appear(launching || (known && !leaving))
            input.isEditable = launching || controls?.editable == true
            if known && still {
                UIView.performWithoutAnimation { follow(controls, launching: launching, start: start, still: true) }
            } else if known {
                follow(controls, launching: launching, start: start, still: false)
            } else {
                // A covered or a web surface says nothing about the field of
                // the next chat. It keeps its place and look while away, only
                // never words that are no longer the draft.
                takeDraft()
            }
            scheduleFocus()
        }

        /// The keyboard slides with Reduce Motion too, and the field on it. Set
        /// down at once, the field would wait behind the keys. UIKit animates a
        /// layer of its own around the glass view's.
        private var carried: Bool {
            sequence(first: glass.layer, next: \.superlayer).prefix { $0 !== layer }
                .contains { $0.animationKeys()?.isEmpty == false }
        }

        /// The field goes at once: the page's list or sheet is there within a
        /// few frames, and a fading field would be drawn across it.
        private func appear(_ next: Bool) {
            guard next == isHidden else { return }
            isHidden = !next
            alpha = next ? 0 : 1
            guard next else { return }
            let changes = { self.alpha = 1 }
            if window == nil || UIAccessibility.isReduceMotionEnabled {
                changes()
            } else {
                UIView.animate(
                    withDuration: 0.12, delay: 0, options: [.allowUserInteraction, .curveEaseOut], animations: changes)
            }
        }

        private func takeDraft() {
            guard input.text != chat.draft else { return }
            dragStart = nil
            opened = false
            input.text = chat.draft
            input.undoManager?.removeAllActions()
            let end = chat.draft.utf16.count
            input.selectedRange = NSRange(location: min(chat.caret ?? end, end), length: 0)
            updateHint()
            measuredText = false
            setNeedsLayout()
        }

        private func follow(_ controls: ChatControls?, launching: Bool, start: ChatControls?, still: Bool) {
            let spoken = controls?.language ?? start?.language
            let locale = spoken.map { Locale(identifier: $0.rawValue) } ?? .current
            let onStart = launching || controls?.surface == .start
            let offset = CGFloat(onStart ? BridgeManifest.current.tabBarHeight : 0) + 8
            let turns = rest.constant != -offset || roomy != onStart
            let cleared = input.hasText && chat.draft.isEmpty
            takeDraft()
            placeholder = controls?.placeholder ?? String(localized: "Ask anything", locale: locale)
            suggestion = onStart ? nil : controls?.suggestion
            input.accessibilityLabel = placeholder
            take.accessibilityLabel = String(localized: "Use the suggested message", locale: locale)
            updateHint()
            plus.isEnabled = !launching && controls?.attach == true
            if (plus.menu != nil) != (controls?.menus == true) {
                plus.menu = controls?.menus == true ? chat.systemMenu(.options, on: plus) : nil
                plus.showsMenuAsPrimaryAction = plus.menu != nil
                plus.preferredMenuElementOrder = .fixed
            }
            plus.accessibilityLabel = String(localized: "Chat options", locale: locale)
            latest.accessibilityLabel = String(localized: "Scroll to the latest message", locale: locale)
            updateTray(controls, fades: !turns)
            // The page speaks before it is ready. Until then the row keeps
            // the words of the last start, as the header does.
            present(onStart ? start ?? (launching ? nil : controls) : nil, ready: !launching && start == nil)
            mic.isHidden = launching || controls?.dictate != true
            micWidth.constant = mic.isHidden ? 0 : 44
            mic.accessibilityLabel = String(localized: "Dictate", locale: locale)
            let next = launching ? .disabled : chat.submit
            if next != action || language != spoken || glyph.image == nil {
                let needsLabel = language != spoken || handle.accessibilityLabel == nil
                language = spoken
                if needsLabel { describeHandle() }
                updateAction(next, locale: locale)
            }
            // The words of a sent question have to be gone before the field
            // is measured, or it glides to their height and then jumps.
            rest.constant = -offset
            arrange(roomy: onStart)
            guard bounds.width > 0, turns || cleared || still else { return }
            let settle = {
                // The first pass measures, the second lays out what it chose.
                for _ in 0..<2 {
                    self.setNeedsLayout()
                    self.layoutIfNeeded()
                }
            }
            if still {
                settle()
            } else {
                UIView.animate(
                    springDuration: 0.26, bounce: 0, options: [.beginFromCurrentState, .allowUserInteraction],
                    animations: settle)
            }
        }

        /// The empty field shows what may be written next, or else its own
        /// hint. Only the arrow takes the words: a tap on them is one into
        /// the field.
        private func updateHint() {
            hint.isHidden = !input.text.isEmpty
            let words = hint.isHidden ? nil : suggestion
            hint.text = words ?? placeholder
            take.isHidden = words == nil
            take.accessibilityValue = words
            hintBesideTake.isActive = words != nil
        }

        private func updateTray(_ controls: ChatControls?, fades: Bool) {
            let toggle =
                !helpers.isHidden && controls?.helpers != nil && helpers.open != controls?.helpers?.open
                || (!plan.isHidden && controls?.plan != nil && plan.open != controls?.plan?.open)
            helpers.show(controls?.helpers)
            plan.show(controls?.plan)
            let tray = CGFloat(controls?.trayHeight ?? controls?.latestInset ?? 0)
            if tray != trayHeight || latestInset != controls?.latestInset {
                trayHeight = tray
                latestInset = controls?.latestInset
                placeLatest()
                if longDraft { setNeedsLayout() }
            }
            updateLatest(controls?.latestInset, fades: fades)
            if toggle && fades && !UIAccessibility.isReduceMotionEnabled {
                UIView.animate(
                    withDuration: 0.2, delay: 0,
                    options: [.allowUserInteraction, .beginFromCurrentState, .curveEaseOut]
                ) {
                    self.layoutIfNeeded()
                }
            }
        }

        private func placeLatest() {
            helpers.handle = handleInset
            plan.handle = handleInset
            if let latestInset { latestBottom.constant = -10 - handleInset - CGFloat(latestInset) }
        }

        /// Leaving a chat takes its text away in one frame. A button that
        /// faded would hang over the empty start.
        private func updateLatest(_ inset: Int?, fades: Bool) {
            let visible = inset != nil
            guard visible != latest.isEnabled else { return }
            latest.isEnabled = visible
            latest.accessibilityElementsHidden = !visible
            latest.isAccessibilityElement = visible
            let reduce = UIAccessibility.isReduceMotionEnabled
            UIView.animate(
                withDuration: reduce || !fades ? 0 : 0.18, delay: 0,
                options: [.beginFromCurrentState, .allowUserInteraction]
            ) {
                self.latest.alpha = visible ? 1 : 0
                self.latest.transform = visible || reduce ? .identity : CGAffineTransform(translationX: 0, y: 6)
            }
        }

        /// Between the start and a chat the same field takes another shape.
        private func arrange(roomy next: Bool) {
            guard next != roomy else { return }
            roomy = next
            glass.cornerConfiguration = .capsule(maximumRadius: next ? 30 : 26)
            plusEdge.constant = next ? 5 : 2
            submitEdge.constant = next ? -5 : -2
            buttonEdge.constant = next ? -4 : -1
            textLeading.constant = textMargin
            textTrailing.constant = -textMargin
            NSLayoutConstraint.deactivate(next ? hintInline : hintAbove)
            NSLayoutConstraint.activate(next ? hintAbove : hintInline)
            updateFont()
        }

        private func present(_ controls: ChatControls?, ready: Bool) {
            if let controls, controls.reviewers?.isEmpty == false {
                reviewers.show(controls, choices: controls.guest ? nil : chat.systemMenu(.reviewers, on: reviewers))
                reviewers.fit(glass.bounds.width - 28)
                named = true
            } else {
                named = false
            }
            reviewers.isUserInteractionEnabled = ready
            updateReviewers()
        }

        private func updateReviewers() {
            // The page can put a consent checkbox here in the same frame.
            // Even the end of a fade would draw over it.
            if trayHeight > 0 || latest.isEnabled {
                reviewers.isEnabled = false
                reviewers.layer.removeAnimation(forKey: "opacity")
                reviewers.alpha = 0
                return
            }
            let visible = named && handle.isHidden
            guard visible != reviewers.isEnabled else { return }
            reviewers.isEnabled = visible
            let changes = { self.reviewers.alpha = visible ? 1 : 0 }
            if window == nil || isHidden || UIAccessibility.isReduceMotionEnabled {
                changes()
            } else {
                UIView.animate(
                    withDuration: 0.15, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction],
                    animations: changes)
            }
        }

        func textViewDidChange(_ textView: UITextView) {
            updateHint()
            chat.edited(textView.text)
            if glyph.image != nil, chat.submit != action {
                updateAction(chat.submit, locale: language.map { Locale(identifier: $0.rawValue) } ?? .current)
            }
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

/// Its words and size change in one step. A frame that grew with the field
/// would cut the end off words that are already drawn at their new size.
private final class HintLabel: UILabel {
    override func action(for layer: CALayer, forKey event: String) -> (any CAAction)? { NSNull() }
}

private final class QuestionView: UITextView {
    weak var chat: ChatSession?
    private let edges = CAGradientLayer()
    private var fadedTop = false
    private var fadedBottom = false
    var resizing = false {
        didSet { updateEdges() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        updateEdges()
    }

    override var contentOffset: CGPoint {
        didSet { updateEdges() }
    }

    private func updateEdges() {
        // A clipped ascender looks like the start of another line, right
        // below the handle. Only soften an edge that actually hides text.
        let above = bounds.minY > 1
        let below = contentSize.height - bounds.maxY > 1
        guard !resizing, isScrollEnabled, bounds.height > 44, above || below,
            !UIAccessibility.isReduceTransparencyEnabled
        else {
            if layer.mask === edges { layer.mask = nil }
            return
        }
        let changed = fadedTop != above || fadedBottom != below
        guard changed || layer.mask !== edges || edges.frame != bounds else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if edges.frame.height != bounds.height {
            let size = min(0.2, 14 / bounds.height)
            edges.locations = [0, NSNumber(value: Double(size)), NSNumber(value: Double(1 - size)), 1]
        }
        edges.frame = bounds
        if changed {
            fadedTop = above
            fadedBottom = below
            let solid = UIColor.black.cgColor
            let clear = UIColor.clear.cgColor
            edges.colors = [above ? clear : solid, solid, solid, below ? clear : solid]
        }
        if layer.mask !== edges { layer.mask = edges }
        CATransaction.commit()
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        // The software return key and Shift-Return insert a newline.
        // An input method has first claim on Return to confirm a candidate.
        if presses.count == 1, let key = presses.first?.key,
            key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter,
            key.modifierFlags.isDisjoint(with: [.shift, .control, .alternate]),
            markedTextRange == nil, chat?.submit == .send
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
