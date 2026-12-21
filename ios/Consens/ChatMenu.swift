import ConsensKit
import SwiftUI
import UIKit

/// UIKit owns presentation, submenus, cancellation and VoiceOver. The page
/// supplies labels and one-use action indices, never executable code.
struct ChatMenuEntry: Decodable {
    let title: String?
    let detail: String?
    let symbol: String?
    let checked: Bool?
    let disabled: Bool?
    let section: Bool?
    let run: Int?
    let children: [ChatMenuEntry]?

    static func decode(_ json: String) -> [Self]? {
        guard json.utf8.count <= 256 * 1024,
            let entries = try? JSONDecoder().decode([Self].self, from: Data(json.utf8)),
            entries.count <= 64, entries.allSatisfy({ $0.valid(depth: 0) })
        else { return nil }
        return entries
    }

    private func valid(depth: Int) -> Bool {
        guard depth < 8, (title?.utf8.count ?? 0) <= 1024, (detail?.utf8.count ?? 0) <= 4096,
            (symbol?.utf8.count ?? 0) <= 64, section == true || title?.isEmpty == false
        else { return false }
        if let children {
            return run == nil && children.count <= 256 && children.allSatisfy { $0.valid(depth: depth + 1) }
        }
        return disabled == true || (0...4095).contains(run ?? -1)
    }

    func element(_ choose: @escaping (Int) -> Void) -> UIMenuElement {
        let image = symbol.flatMap { UIImage(systemName: $0) }
        let item: UIMenuElement
        if let children, !children.isEmpty, disabled != true {
            item = UIMenu(
                title: title ?? "", image: image, options: section == true ? .displayInline : [],
                children: children.map { $0.element(choose) })
        } else {
            item = UIAction(
                title: title ?? "", image: image, attributes: disabled == true || run == nil ? .disabled : [],
                state: checked == true ? .on : .off
            ) { [run] _ in
                if let run { choose(run) }
            }
        }
        if let detail, !detail.isEmpty { item.subtitle = detail }
        return item
    }
}

extension ChatSession {
    func systemMenu(_ kind: Action) -> UIMenu {
        UIMenu(children: [
            UIDeferredMenuElement.uncached { [weak self] complete in
                Task { @MainActor in
                    let elements = await self?.menu(kind) ?? []
                    complete(elements)
                }
            }
        ])
    }
}

struct ModelMenuButton: UIViewRepresentable {
    let chat: ChatSession
    let controls: ChatControls
    var reviewers = false

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system)
        button.menu = chat.systemMenu(reviewers ? .reviewers : .model)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.accessibilityIdentifier = reviewers ? "chat.reviewers" : "chat.model"
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        button.accessibilityLabel = reviewers ? controls.reviewers : controls.model
        let locale = Locale(identifier: controls.language.rawValue)
        button.accessibilityHint =
            reviewers
            ? String(localized: "Choose reviewers", locale: locale) : String(localized: "Choose model", locale: locale)
    }
}

struct StartMark: View {
    let chat: ChatSession
    let controls: ChatControls
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        VStack(spacing: 14) {
            Image(.mark)
                .resizable().scaledToFit()
                .frame(width: 44, height: 32)
                .opacity(scheme == .dark ? 0.32 : 0.25)
                .accessibilityHidden(true)
            if let label = controls.reviewers, !label.isEmpty {
                if controls.guest {
                    Button {
                        chat.perform(.model)
                    } label: {
                        row(label)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(label)
                } else {
                    row(label)
                        .accessibilityHidden(true)
                        .overlay { ModelMenuButton(chat: chat, controls: controls, reviewers: true) }
                }
            }
        }
        .padding(.horizontal, 22)
        .foregroundStyle(Color(.ink))
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func row(_ label: String) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: -5) {
                ForEach((controls.providers ?? "").split(separator: ",").prefix(6), id: \.self) { key in
                    if let image = UIImage(named: "reviewer-" + key) {
                        Image(uiImage: image)
                            .resizable().scaledToFit().frame(width: 17, height: 17)
                            .frame(width: 27, height: 27)
                            .background(Color(.tertiarySystemFill), in: .circle)
                            .background(Color(.ground), in: .circle)
                            .overlay { Circle().stroke(Color(.ground), lineWidth: 1.5) }
                    }
                }
            }
            Text(verbatim: label)
                .font(.subheadline.weight(.medium)).foregroundStyle(
                    Color(.ink).opacity(contrast == .increased ? 0.88 : 0.68)
                )
                .multilineTextAlignment(.center)
            Image(systemName: "chevron.down")
                .font(.caption2.weight(.bold)).foregroundStyle(.secondary)
        }
        .frame(minHeight: 44)
        .contentShape(.capsule)
    }
}
