import Foundation

/// The document of `/app` as the server last sent it, for a start that waits
/// for no network. It names no account: the page finds the session, the
/// drafts and the chats itself, as it does with a fresh document.
public struct StartPage: Codable, Equatable, Sendable {
    /// Days, not weeks: a page speaks to today's server, and a tab left open
    /// is as old. Every start brings the next one.
    public static let lifetime: TimeInterval = 3 * 24 * 60 * 60
    static let largest = 2 * 1024 * 1024

    public let home: URL
    /// The iPhone's languages it was asked for with.
    public let languages: [String]
    public let headers: [String: String]
    public let body: Data
    public let build: String
    public let language: String
    public let savedAt: Date
    /// Includes the groups in #laterGroups: their URLs also expire on the server.
    public let bundles: [String]

    /// Nil for anything but the app's own page: an error, a redirect, a
    /// sign-in page of a hotel's Wi-Fi, a page without its security policy.
    public init?(body: Data, response: URLResponse, home: URL, languages: [String], now: Date = .now) {
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == home,
            http.mimeType == "text/html", body.count <= Self.largest,
            http.value(forHTTPHeaderField: "Content-Security-Policy") != nil,
            let build = Self.first(#/data-app-build="([0-9a-f]{7,40})"/#, in: String(decoding: body, as: UTF8.self)),
            let language = Self.first(#/<html[^>]*\slang="([a-z]{2})/#, in: String(decoding: body, as: UTF8.self))
        else { return nil }
        // The body is unpacked, and a cookie belongs to the visit it came with.
        let dropped: Set = ["content-encoding", "content-length", "transfer-encoding", "set-cookie"]
        var headers: [String: String] = [:]
        for case (let name as String, let value as String) in http.allHeaderFields
        where !dropped.contains(name.lowercased()) {
            headers[name] = value
        }
        self.home = home
        self.languages = languages
        self.headers = headers
        self.body = body
        self.build = build
        self.language = language
        savedAt = now
        // A URL is unchanged by the HTML escaping of data-groups. Keep the
        // list beside the document so a cold start need not parse it again.
        bundles = String(decoding: body, as: UTF8.self)
            .matches(of: #//static/dist/[a-zA-Z0-9_-]+\.[0-9a-f]+\.(?:js|css)/#)
            .map { String($0.0) }
    }

    public func stands(at home: URL, languages: [String], now: Date = .now) -> Bool {
        // A clock set back must not keep it for ever.
        self.home == home && self.languages == languages && (0..<Self.lifetime).contains(now.timeIntervalSince(savedAt))
    }

    /// The answer the server gave, for the page's address with its fragment.
    public func response(for url: URL) -> URLResponse? {
        HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/2", headerFields: headers)
    }

    /// The scripts, styles and fonts the page starts with. Their names carry
    /// their content, so WebKit keeps them.
    public var assets: [String] {
        let found = String(decoding: body, as: UTF8.self)
            .matches(of: #/(?:src|href)="(/(?:static|i18n)/[^"\s]+\.(?:js|css|woff2)(?:\?v=[0-9a-f]+)?)"/#)
            .map { String($0.1) }
        var seen: Set<String> = []
        return found.filter { seen.insert($0).inserted }
    }

    private static func first(_ pattern: Regex<(Substring, Substring)>, in text: String) -> String? {
        text.firstMatch(of: pattern).map { String($0.1) }
    }
}

/// One file in the caches folder: iOS may take it, no backup holds it.
public struct StartPageFile: Sendable {
    let file: URL

    public init(folder: URL = .cachesDirectory) {
        file = folder.appending(path: "start-page.plist")
    }

    public func load() -> StartPage? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? PropertyListDecoder().decode(StartPage.self, from: data)
    }

    public func save(_ page: StartPage) {
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        guard let data = try? encoder.encode(page) else { return }
        try? data.write(to: file, options: .atomic)
    }

    public func remove() {
        try? FileManager.default.removeItem(at: file)
    }
}
