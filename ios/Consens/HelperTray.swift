import ConsensKit
import SwiftUI
import UIKit

/// UIKit moves the glass during an interactive dismissal before WebKit learns
/// that the keyboard moved at all. Both edges must belong to the same layout.
class FieldTray: UIView {
    fileprivate weak var chat: ChatSession?
    private var bottom: NSLayoutConstraint?
    private lazy var height = heightAnchor.constraint(equalToConstant: 0)
    private var gap: CGFloat = 0
    private var content: (UIView & UIContentView)?
    var handle: CGFloat = 0 {
        didSet { if handle != oldValue { place() } }
    }

    func attach(to field: UIView, chat: ChatSession, identifier: String) {
        self.chat = chat
        field.superview?.addSubview(self)
        isHidden = true
        translatesAutoresizingMaskIntoConstraints = false
        accessibilityIdentifier = identifier
        clipsToBounds = true
        layer.cornerRadius = 16
        backgroundColor = .secondarySystemBackground
        bottom = bottomAnchor.constraint(equalTo: field.topAnchor)
        bottom?.isActive = true
        NSLayoutConstraint.activate([
            leadingAnchor.constraint(equalTo: field.leadingAnchor),
            trailingAnchor.constraint(equalTo: field.trailingAnchor), height,
        ])
    }

    private func place() {
        bottom?.constant = -gap - handle
    }

    fileprivate func hide() {
        isHidden = true
        height.constant = 0
        content?.removeFromSuperview()
        content = nil
    }

    fileprivate func display<Lines: View>(height: Int, gap: Int, @ViewBuilder lines: () -> Lines) {
        self.gap = CGFloat(gap)
        place()
        self.height.constant = CGFloat(height)
        isHidden = false
        let configuration = UIHostingConfiguration(content: lines).margins(.all, 0).minSize(width: 0, height: 0)
        if let content {
            content.configuration = configuration
        } else {
            let view = configuration.makeContentView()
            content = view
            view.frame = bounds
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addSubview(view)
        }
    }
}

final class HelperTray: FieldTray {
    private var state: ChatControls.Helpers?
    var open: Bool { state?.open == true }

    func show(_ next: ChatControls.Helpers?) {
        guard next != state else { return }
        state = next
        guard let next else { return hide() }
        display(height: next.height, gap: next.gap) { [weak chat] in
            HelperLines(tray: next) { [weak chat] id, index in chat?.helper(id, index: index) }
        }
    }
}

final class PlanTray: FieldTray {
    private var state: ChatControls.Plan?
    var open: Bool { state?.open == true }

    func show(_ next: ChatControls.Plan?) {
        guard next != state else { return }
        state = next
        guard let next else { return hide() }
        display(height: next.height, gap: next.gap) { [weak chat] in
            PlanLines(plan: next) { [weak chat] in chat?.togglePlan(next.key, open: next.open) }
        }
    }
}

private struct PlanLines: View {
    let plan: ChatControls.Plan
    let toggle: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            if plan.open {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 9) {
                        ForEach(plan.rows.indices, id: \.self) { index in
                            let step = plan.rows[index]
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                mark(step.status).frame(width: 18)
                                Text(verbatim: step.text)
                                    .fontWeight(step.status == .active ? .medium : .regular)
                                    .foregroundStyle(step.status == .active ? .primary : .secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(Text(verbatim: step.label))
                        }
                    }.padding(10)
                }.scrollBounceBehavior(.basedOnSize)
                Divider().padding(.horizontal, 10)
            }
            Button(action: toggle) {
                HStack(spacing: 8) {
                    Image(systemName: "checklist")
                    Text(verbatim: plan.summary).lineLimit(1).foregroundStyle(.primary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(verbatim: plan.count).monospacedDigit().fixedSize()
                    Image(systemName: plan.open ? "chevron.down" : "chevron.up")
                        .font(.caption.weight(.semibold)).frame(width: 18)
                }.foregroundStyle(.secondary).padding(.horizontal, 10)
                    .frame(height: min(44, CGFloat(plan.height))).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: plan.label))
            .accessibilityIdentifier("chat.plan.toggle")
            .accessibilityAddTraits(plan.open ? .isSelected : [])
        }
        .font(.footnote).dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private func mark(_ state: ChatControls.Plan.Step.Status) -> some View {
        switch state {
        case .completed: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case .active: Image(systemName: "circle.inset.filled")
        case .pending: Image(systemName: "circle").foregroundStyle(.secondary)
        }
    }
}

private struct HelperLines: View {
    let tray: ChatControls.Helpers
    let choose: (String, Int) -> Void

    @State private var above = false
    @State private var below = false

    var body: some View {
        VStack(spacing: 0) {
            if tray.open {
                ScrollView {
                    // A long run can have 64 helpers. Only rows near the
                    // viewport need a live progress indicator during opening.
                    LazyVStack(spacing: 0) {
                        ForEach(tray.rows.enumerated(), id: \.element.id) { index, row in
                            Button {
                                choose(row.id, index)
                            } label: {
                                HStack(spacing: 10) {
                                    mark(row.provider).frame(width: 20)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(verbatim: row.title).font(.body.weight(.medium))
                                        if !row.detail.isEmpty {
                                            Text(verbatim: row.detail).foregroundStyle(.secondary)
                                        }
                                    }.frame(maxWidth: .infinity, alignment: .leading)
                                    clock(row.time)
                                    sign(row.state).frame(width: 18).accessibilityLabel(Text(verbatim: row.status))
                                }.padding(.horizontal, 9).frame(height: 52).contentShape(Rectangle())
                            }.accessibilityElement(children: .combine).accessibilityIdentifier("chat.helper.\(index)")
                        }
                    }
                }.scrollBounceBehavior(.basedOnSize)
                    .scrollIndicators(.hidden)
                    .onScrollGeometryChange(for: Int.self) { place in
                        (place.visibleRect.minY > 1 ? 1 : 0)
                            + (place.visibleRect.maxY + 1 < place.contentSize.height ? 2 : 0)
                    } action: { _, sides in
                        above = sides & 1 != 0
                        below = sides & 2 != 0
                    }
                    .mask {
                        VStack(spacing: 0) {
                            if above {
                                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(
                                    height: 22)
                            }
                            Color.black
                            if below {
                                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(
                                    height: 22)
                            }
                        }
                    }
                Divider().padding(.horizontal, 10)
            }
            HStack(spacing: 0) {
                Button {
                    if let first = tray.rows.first { choose(first.id, -1) }
                } label: {
                    HStack(spacing: 8) {
                        HStack(spacing: 5) {
                            ForEach(
                                Array(
                                    tray.rows.map(\.provider).reduce(into: [String]()) {
                                        if !$0.contains($1) { $0.append($1) }
                                    }.prefix(4)), id: \.self
                            ) { mark($0) }
                        }
                        Text(verbatim: tray.summary).layoutPriority(1)
                        if !tray.state.isEmpty { sign(tray.state) }
                        Text(verbatim: tray.detail).frame(maxWidth: .infinity, alignment: .leading)
                        clock(tray.time)
                        Image(systemName: tray.open ? "chevron.down" : "chevron.up")
                            .font(.caption.weight(.semibold)).frame(width: 18)
                    }.foregroundStyle(.secondary).padding(.horizontal, 9).frame(height: 38).contentShape(Rectangle())
                }.frame(height: 38)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("chat.helpers.toggle")
                    .accessibilityAddTraits(tray.open ? .isSelected : [])
                if let label = tray.dismiss, let last = tray.rows.last {
                    Button {
                        choose(last.id, -2)
                    } label: {
                        Image(systemName: "xmark").font(.footnote.weight(.medium))
                            .foregroundStyle(.secondary).frame(width: 44, height: 38).contentShape(Rectangle())
                    }
                    .accessibilityLabel(Text(verbatim: label))
                    .accessibilityIdentifier("chat.helpers.dismiss")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .lineLimit(1).font(.footnote).dynamicTypeSize(...DynamicTypeSize.xLarge).buttonStyle(.plain)
    }

    private func clock(_ words: String) -> some View {
        Text(verbatim: words).monospacedDigit().foregroundStyle(.secondary).fixedSize()
    }

    @ViewBuilder private func mark(_ family: String) -> some View {
        if let image = UIImage(named: "reviewer-" + family) {
            Image(uiImage: image).resizable().scaledToFit().frame(width: 17, height: 17).accessibilityHidden(true)
        } else {
            Image(systemName: family == "cloud" ? "cloud" : "person").accessibilityHidden(true)
        }
    }

    @ViewBuilder private func sign(_ state: String) -> some View {
        switch state {
        case "running": ProgressView().controlSize(.small)
        case "done": Image(systemName: "checkmark").foregroundStyle(.green)
        case "failed": Image(systemName: "exclamationmark.circle").foregroundStyle(.red)
        case "asking": Image(systemName: "questionmark.circle").foregroundStyle(.primary)
        default: Image(systemName: "clock").foregroundStyle(.secondary)
        }
    }
}
