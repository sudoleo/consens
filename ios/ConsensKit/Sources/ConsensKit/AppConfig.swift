import Foundation

/// Where the app finds consens: the origin whose `/app` the shell shows.
public struct AppConfig: Equatable, Sendable {
    public enum Problem: Error, Equatable {
        case missing
        case notAnOrigin(String)
        case insecure(String)
    }

    /// Scheme, host and port only; every in-app address shares it.
    public let origin: URL

    public var home: URL { origin.appending(path: "app") }

    public init(origin: URL) throws(Problem) {
        guard let parts = URLComponents(url: origin, resolvingAgainstBaseURL: false),
            let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty,
            parts.path.isEmpty || parts.path == "/", parts.query == nil, parts.fragment == nil,
            parts.user == nil, parts.password == nil
        else { throw .notAnOrigin(origin.absoluteString) }
        // Plain HTTP only reaches a server on this machine (the simulator
        // shares the Mac's localhost); App Transport Security allows no more.
        guard scheme == "https" || (scheme == "http" && Self.localHosts.contains(host)) else {
            throw .insecure(origin.absoluteString)
        }
        var clean = URLComponents()
        clean.scheme = scheme
        clean.host = host
        clean.port = parts.port
        guard let url = clean.url else { throw .notAnOrigin(origin.absoluteString) }
        self.origin = url
    }

    /// The origin from the app's Info.plist (`ConsensBaseURL`). A debug build
    /// may point elsewhere through the `CONSENS_BASE_URL` environment
    /// variable, for a local server; a release build ignores it.
    public static func resolve(infoValue: String?, override: String?) throws(Problem) -> AppConfig {
        let chosen = [override, infoValue].lazy.compactMap { $0?.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
        guard let chosen, let url = URL(string: chosen) else { throw .missing }
        return try AppConfig(origin: url)
    }

    static let localHosts: Set<String> = ["localhost", "127.0.0.1", "::1", "[::1]"]
}
