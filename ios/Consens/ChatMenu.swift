import AVFoundation
import ConsensKit
import SwiftUI
import UIKit

/// UIKit owns presentation, submenus, cancellation and VoiceOver. The page
/// supplies labels and one-use action indices, never executable code.
struct ChatMenuEntry: Decodable {
    let title: String?
    let detail: String?
    let symbol: String?
    /// Whose model it is: the maker's mark, as beside the reviewers.
    let mark: String?
    let checked: Bool?
    let disabled: Bool?
    let destructive: Bool?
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
            (symbol?.utf8.count ?? 0) <= 64, (mark?.utf8.count ?? 0) <= 64,
            section == true || title?.isEmpty == false
        else { return false }
        if let children {
            return run == nil && children.count <= 256 && children.allSatisfy { $0.valid(depth: depth + 1) }
        }
        return disabled == true || (0...4095).contains(run ?? -1)
    }

    // The same bundled marks occur in all three menus. Rasterizing their
    // vectors on every opening competes with the first frames of the menu.
    private static let logos = NSCache<NSString, UIImage>()

    private static func logo(_ family: String) -> UIImage? {
        if let ready = logos.object(forKey: family as NSString) { return ready }
        guard let image = UIImage(named: family == "consens" ? "Mark" : "reviewer-" + family) else { return nil }
        let box = CGRect(x: 0, y: 0, width: 22, height: 22)
        let frame = AVMakeRect(aspectRatio: image.size, insideRect: box)
        let logo = UIGraphicsImageRenderer(size: box.size).image { _ in image.draw(in: frame) }
            .withRenderingMode(image.renderingMode == .alwaysTemplate ? .alwaysTemplate : .alwaysOriginal)
        logos.setObject(logo, forKey: family as NSString)
        return logo
    }

    func element(_ choose: @escaping (Int) -> Void) -> UIMenuElement {
        let image = symbol.flatMap { UIImage(systemName: $0) } ?? mark.flatMap(Self.logo)
        let item: UIMenuElement
        if let children, !children.isEmpty, disabled != true {
            item = UIMenu(
                title: title ?? "", image: image, options: section == true ? .displayInline : [],
                children: children.map { $0.element(choose) })
        } else {
            var attributes: UIMenuElement.Attributes = disabled == true || run == nil ? .disabled : []
            if destructive == true { attributes.insert(.destructive) }
            item = UIAction(
                title: title ?? "", image: image, attributes: attributes,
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
    /// Rows handed over within the provider open with the menu. Any wait,
    /// even one turn of the run loop, first shows UIKit's loading row.
    func systemMenu(_ kind: Action, on button: UIButton) -> UIMenu {
        UIMenu(children: [
            UIDeferredMenuElement.uncached { [weak self, weak button] complete in
                guard let self else { return complete([]) }
                let ready = readyMenu(kind)
                if let ready { complete(ready.elements) }
                let opened = ContinuousClock.now
                Task {
                    let menu = await self.menu(kind)
                    guard let ready else { return complete(menu?.elements ?? []) }
                    // The rows may still settle while the menu grows, never under a finger.
                    guard let menu, menu.json != ready.json, .now - opened < .milliseconds(200) else { return }
                    button?.contextMenuInteraction?.updateVisibleMenu { $0.replacingChildren(menu.elements) }
                }
            }
        ])
    }
}

/// The open chat's own menu. SwiftUI draws the glyph in its glass, UIKit
/// opens the menu with the rows the page has handed over.
struct ChatMenuButton: UIViewRepresentable {
    let chat: ChatSession
    let controls: ChatControls

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system)
        button.menu = chat.systemMenu(.chat, on: button)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.accessibilityIdentifier = "chat.actions"
        button.showsLargeContentViewer = true
        button.largeContentImage = UIImage(systemName: "ellipsis")
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        let label = String(localized: "This chat", locale: Locale(identifier: controls.language.rawValue))
        button.accessibilityLabel = label
        button.largeContentTitle = label
    }
}

struct ModelMenuButton: UIViewRepresentable {
    let chat: ChatSession
    let controls: ChatControls

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system)
        button.menu = chat.systemMenu(.model, on: button)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.accessibilityIdentifier = "chat.model"
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        button.accessibilityLabel = controls.model
        let locale = Locale(identifier: controls.language.rawValue)
        button.accessibilityHint = String(localized: "Choose model", locale: locale)
    }
}
