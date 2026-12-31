import Foundation

/// How the native controls stood on the last empty start, kept across
/// starts: `/app` opens on it again, whatever was open before. Until the
/// page speaks, the app shows this instead of a cover. It holds what the
/// header, the reviewers' row and the bar draw, and nothing anyone wrote
/// or that names a chat or an account.
public struct StartLook: Codable, Equatable, Sendable {
    let language: AppNavigation.Language
    let model: String
    let reviewers: String?
    let named: String?
    let providers: String?
    let guest: Bool
    /// Whether the header offers a temporary chat. One that is on ends with
    /// the app, so it is never a start to return to.
    let temporary: Bool

    init?(_ controls: ChatControls, _ navigation: AppNavigation) {
        guard navigation.visible, navigation.tab == .chat, controls.surface == .start, controls.mark == true,
            controls.text.isEmpty, controls.demoPreview != true, controls.temporary != true, !controls.newChat,
            !controls.model.isEmpty
        else { return nil }
        language = controls.language
        model = controls.model
        reviewers = controls.reviewers
        named = controls.named
        providers = controls.providers
        guest = controls.guest
        temporary = controls.temporary != nil
    }

    public var navigation: AppNavigation {
        AppNavigation(tab: .chat, visible: true, language: language)
    }

    /// For drawing only. No document stands behind it, so nothing may be
    /// sent with it.
    public var controls: ChatControls {
        ChatControls(
            channel: "start", revision: 0, focus: 0, surface: .start, language: language, text: "", placeholder: "",
            suggestion: nil, title: "", chat: nil,
            model: model, demoPreview: nil, menus: true, actions: nil, voice: nil, mark: true, reviewers: reviewers,
            named: named, providers: providers, caret: nil, latestInset: nil, trayHeight: nil, pasteLimit: nil,
            newChat: false, project: nil,
            editable: false, attach: false, dictate: false, temporary: temporary ? false : nil, guest: guest,
            submit: .disabled, blank: nil, written: nil)
    }
}

public struct StartMemory {
    static let key = "consens.start.v1"
    private let store: any PreferenceStore

    public init(store: any PreferenceStore) {
        self.store = store
    }

    /// Nil before the first start and for anything that cannot be drawn.
    public var remembered: StartLook? {
        guard let json = store.string(forKey: Self.key), json.utf8.count <= 8192,
            let look = try? JSONDecoder().decode(StartLook.self, from: Data(json.utf8)),
            !look.model.isEmpty, look.controls.valid
        else { return nil }
        return look
    }

    /// What a page that is ready says about itself.
    public func confirm(_ controls: ChatControls, _ navigation: AppNavigation) {
        // Its scripts have not named a model yet: neither do they know
        // whether someone is signed in.
        guard !controls.model.isEmpty else { return }
        let known = remembered
        if let look = StartLook(controls, navigation) {
            guard look != known, let json = try? JSONEncoder().encode(look) else { return }
            store.set(String(decoding: json, as: UTF8.self), forKey: Self.key)
        } else if let known, known.guest != controls.guest || (controls.guest && !controls.text.isEmpty) {
            // Signed in or out behind another view, or a guest's draft, which
            // the page brings back: the next start will not look like this.
            store.set(nil, forKey: Self.key)
        }
    }
}
