import Foundation

/// The addresses the app's own widgets hand it. Each maps to one page of
/// consens; the list is closed, so no link can steer the shell anywhere
/// else, whoever made it.
public enum AppLink {
    public static let scheme = "consens"
    /// The admin page, where the widget's figures come from.
    public static let admin = URL(string: "consens://admin")!

    /// The chat a running answer on the Lock Screen belongs to.
    public static func chat(_ id: String) -> URL? {
        ChatID.isValid(id) ? URL(string: "\(scheme)://chat/\(id)") : nil
    }

    /// The other way round. It opens in place, like a notification
    /// (`Entrance.chat`), and is therefore none of the `pages`.
    public static func chat(in url: URL) -> String? {
        guard let id = url.pathComponents.last, chat(id) == url else { return nil }
        return id
    }

    static let pages = ["admin": "admin"]

    /// The page `url` stands for at `config`'s origin, or nil when the app
    /// does not know the link.
    public static func page(for url: URL, at config: AppConfig) -> URL? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            parts.scheme?.lowercased() == scheme, let host = parts.host?.lowercased(),
            let path = pages[host], parts.path.isEmpty || parts.path == "/", parts.query == nil,
            parts.fragment == nil, parts.user == nil, parts.password == nil, parts.port == nil
        else { return nil }
        return config.origin.appending(path: path)
    }
}
