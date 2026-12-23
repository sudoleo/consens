import Foundation

/// A way into the app from outside it: Siri and Shortcuts, the menu of its
/// icon, a file opened with it, the share sheet of another app, a notification.
/// The page follows in place where it can (native-entry.js); nothing is ever
/// sent by one.
public enum Entrance: Equatable, Sendable {
    case newChat
    case ask(String)
    case files([PickedFile])
    case tab(AppNavigation.Tab)
    /// Something waits in the `ShareInbox`. The page asks for it once an
    /// account can take it (`shared-items`).
    case shared
    /// The chat a notification is about.
    case chat(String)

    public static let eventName = "consens-native:enter"

    /// The rows of the icon's menu, by the type Info.plist gives them.
    public init?(shortcut type: String) {
        switch type {
        case "new": self = .newChat
        case "history": self = .tab(.history)
        case "watches": self = .tab(.watches)
        default: return nil
        }
    }

    /// The event's `detail`, or nil for a tab the page has no such way to.
    public var detail: [String: Any]? {
        switch self {
        case .newChat: ["view": "new"]
        case .ask(let question): ["view": "new", "question": question]
        case .files(let files): ["view": "new", "files": files.map(\.webObject)]
        case .shared: ["view": "shared"]
        case .chat(let id): ["view": "chat", "chat": id]
        case .tab(.history): ["view": "history"]
        case .tab(.watches): ["view": "watches"]
        case .tab: nil
        }
    }

    /// The page to load when the open one does not take the event: a dialog
    /// waits for an answer there, or the web is older. Files have none,
    /// and a drop stays in the inbox.
    public func address(at config: AppConfig) -> URL? {
        switch self {
        case .newChat, .tab(.history), .tab(.chat), .tab(.profile): return config.home
        case .tab(.watches): return config.home.appending(path: "watches")
        case .files, .shared: return nil
        case .chat(let id):
            var parts = URLComponents(url: config.home, resolvingAgainstBaseURL: false)
            parts?.fragment = "chat=" + id
            return parts?.url
        case .ask(let question):
            var parts = URLComponents(url: config.home, resolvingAgainstBaseURL: false)
            parts?.percentEncodedFragment = question.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
                .map { "q=" + $0 }
            return parts?.url
        }
    }

    /// iOS hands over several files one by one. While the page is on its
    /// way they gather; of anything else the last one counts.
    public func following(_ earlier: Entrance?) -> Entrance {
        if case .files(let files) = self, case .files(let first) = earlier { return .files(first + files) }
        return self
    }
}
