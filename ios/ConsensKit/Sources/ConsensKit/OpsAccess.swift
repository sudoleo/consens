import CryptoKit
import Foundation

/// The token the admin page hands the app for the widget: `cns_ops_` and 43
/// URL-safe base64 characters (Python's `secrets.token_urlsafe(32)`). The
/// server knows it only by `id`, the SHA-256 of the whole token.
public struct OpsToken: Equatable, Sendable, CustomStringConvertible {
    public static let prefix = "cns_ops_"
    static let secretLength = 43

    public let value: String

    public init?(_ value: String) {
        let secret = value.utf8.dropFirst(Self.prefix.utf8.count)
        guard value.hasPrefix(Self.prefix), secret.count == Self.secretLength,
            secret.allSatisfy({ Self.urlSafe.contains($0) })
        else { return nil }
        self.value = value
    }

    /// Lowercase hex, as the server stores it: the page can name a token
    /// the app holds without the app ever handing the token back.
    public var id: String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// A token in a log or a failed test's message stays a secret.
    public var description: String { "OpsToken(\(id.prefix(8)))" }

    private static let urlSafe = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".utf8)
}

/// A token and the origin it came from. The widget sends the token to that
/// origin only, so a debug app on a local server connects its widget there
/// without a setting of its own.
public struct OpsCredential: Equatable, Sendable, Codable {
    public let config: AppConfig
    public let token: OpsToken

    public init(config: AppConfig, token: OpsToken) {
        self.config = config
        self.token = token
    }

    private enum CodingKeys: String, CodingKey {
        case origin, token
    }

    /// What is stored is checked again on the way back: a damaged entry is
    /// no credential, and an origin `AppConfig` refuses is never asked.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let origin = try container.decode(URL.self, forKey: .origin)
        guard let token = OpsToken(try container.decode(String.self, forKey: .token)) else {
            throw DecodingError.dataCorruptedError(forKey: .token, in: container, debugDescription: "not a token")
        }
        do {
            config = try AppConfig(origin: origin)
        } catch {
            throw DecodingError.dataCorruptedError(forKey: .origin, in: container, debugDescription: "not an origin")
        }
        self.token = token
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(config.origin, forKey: .origin)
        try container.encode(token.value, forKey: .token)
    }
}

/// The widget's one request and what its answer means.
public enum OpsFeed {
    public static let path = "api/admin/ops-snapshot"

    /// Why there is no new snapshot.
    public enum Failure: Error, Equatable, Sendable {
        /// The token is unknown or revoked (401), or its owner is no longer
        /// an admin (403). Only a new connection on the admin page helps.
        case accessEnded
        /// The server speaks a schema this widget does not know.
        case tooOld
        /// Busy, down, unreachable or not making sense: try again later and
        /// keep showing what there is.
        case unavailable
    }

    /// The request for the credential's own origin. `no-store` on the
    /// server's side; here nothing is cached either but the last good
    /// answer, by the widget itself.
    public static func request(for credential: OpsCredential) -> URLRequest {
        var request = URLRequest(
            url: credential.config.origin.appending(path: path), cachePolicy: .reloadIgnoringLocalAndRemoteCacheData,
            timeoutInterval: 20)
        request.setValue("Bearer \(credential.token.value)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpShouldHandleCookies = false
        return request
    }

    public static func snapshot(from data: Data, status: Int) throws(Failure) -> OpsSnapshot {
        switch status {
        case 200:
            do {
                return try OpsSnapshot.decode(data)
            } catch .schema {
                throw .tooOld
            } catch {
                throw .unavailable
            }
        case 401, 403:
            throw .accessEnded
        default:
            throw .unavailable
        }
    }

    /// The moment the server asked to be left alone until (`Retry-After`
    /// of a 429 or 503: seconds, or an HTTP date); nil when it named none
    /// it could mean. At most `longestPause` ahead: a mistaken header must
    /// not silence the widget for days.
    public static func retryAfter(_ response: HTTPURLResponse, now: Date) -> Date? {
        guard let value = response.value(forHTTPHeaderField: "Retry-After")?.trimmingCharacters(in: .whitespaces)
        else { return nil }
        let date: Date?
        if let seconds = Int(value) {
            date = seconds >= 0 ? now + TimeInterval(seconds) : nil
        } else {
            date = try? Date(value, strategy: httpDate)
        }
        return date.map { min($0, now + longestPause) }
    }

    /// As long as a state only the person can change waits.
    public static let longestPause = OpsRefresh.rarely

    /// RFC 9110's one date format a server sends: `Sun, 21 Dec 2026 15:04:05 GMT`.
    private static let httpDate = Date.ParseStrategy(
        format: """
            \(weekday: .abbreviated), \(day: .twoDigits) \(month: .abbreviated) \(year: .defaultDigits) \
            \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits):\
            \(second: .twoDigits) GMT
            """, locale: Locale(identifier: "en_US_POSIX"), timeZone: .gmt)
}

/// Fetches over the network for the widget: no cookies, no cache, and no
/// redirect, so the token never travels on to another address.
public enum OpsTransport {
    public typealias Fetch = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    public static let live: Fetch = { request in
        let (data, response) = try await session.data(for: request, delegate: RedirectRefusal())
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, response)
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForResource = 25
        return URLSession(configuration: configuration)
    }()

    /// A redirect answers as itself (3xx, so `unavailable`).
    final class RedirectRefusal: NSObject, URLSessionTaskDelegate, Sendable {
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest
        ) async -> URLRequest? {
            nil
        }
    }
}
