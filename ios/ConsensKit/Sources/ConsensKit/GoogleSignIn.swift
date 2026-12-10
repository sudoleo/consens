import CryptoKit
import Foundation

/// Google's sign-in for an installed app: OAuth 2.0 with PKCE and no client
/// secret (docs/ios-app.md, "Mit Google anmelden"). Google refuses its
/// sign-in inside a web view, so the app shows Google's page in an
/// `ASWebAuthenticationSession`, takes the code from the redirect, trades it
/// for an ID token and hands that to the page, which signs in to Firebase
/// with it. Firebase checks the token; the app keeps nothing of it.
public struct GoogleSignIn: Equatable, Sendable {
    public enum Failure: Error, Equatable, Sendable {
        /// The person closed Google's page or declined.
        case cancelled
        /// Google answered with an error, or with something that is not
        /// an answer.
        case refused(String)
    }

    public enum Problem: Error, Equatable {
        case notAClientID(String)
    }

    /// The iOS client of the Google Cloud project that consens' Firebase
    /// lives in: Firebase accepts an ID token only for a client of its own
    /// project.
    public let clientID: String

    static let authorizationEndpoint = URL(string: "https://accounts.google.com/o/oauth2/v2/auth")!
    static let tokenEndpoint = URL(string: "https://oauth2.googleapis.com/token")!
    private static let suffix = ".apps.googleusercontent.com"

    public init(clientID: String) throws(Problem) {
        let id = clientID.trimmingCharacters(in: .whitespaces)
        let prefix = id.hasSuffix(Self.suffix) ? String(id.dropLast(Self.suffix.count)) : ""
        let parts = prefix.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].allSatisfy(\.isASCIINumber), !parts[0].isEmpty,
            parts[1].allSatisfy({ $0.isASCIILowercaseLetterOrNumber }), !parts[1].isEmpty
        else { throw .notAClientID(clientID) }
        self.clientID = id
    }

    /// Google sends an iOS client back to its own reversed ID; the
    /// authentication session catches that scheme, so the app registers no
    /// URL type for it.
    public var callbackScheme: String {
        "com.googleusercontent.apps." + clientID.dropLast(Self.suffix.count)
    }

    public var redirectURI: String { callbackScheme + ":/oauthredirect" }

    /// What one sign-in keeps between opening Google's page and trading the
    /// code: the PKCE verifier, and the state the redirect must carry back.
    public struct Attempt: Equatable, Sendable {
        public let verifier: String
        public let state: String

        public init(verifier: String, state: String) {
            self.verifier = verifier
            self.state = state
        }

        public static func random() -> Attempt {
            Attempt(verifier: randomString(bytes: 32), state: randomString(bytes: 16))
        }

        var challenge: String {
            base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        }

        private static func randomString(bytes: Int) -> String {
            var generator = SystemRandomNumberGenerator()
            return base64URL(Data((0..<bytes).map { _ in UInt8.random(in: .min ... .max, using: &generator) }))
        }
    }

    /// Google's sign-in page. It asks which account every time, like the
    /// web's Google button.
    public func authorizationURL(for attempt: Attempt) -> URL {
        var components = URLComponents(url: Self.authorizationEndpoint, resolvingAgainstBaseURL: false)!
        components.percentEncodedQueryItems = [
            ("client_id", clientID),
            ("redirect_uri", redirectURI),
            ("response_type", "code"),
            ("scope", "openid email profile"),
            ("code_challenge", attempt.challenge),
            ("code_challenge_method", "S256"),
            ("state", attempt.state),
            ("prompt", "select_account"),
        ].map { URLQueryItem(name: $0, value: Self.formEncoded($1)) }
        return components.url!
    }

    /// The code from Google's redirect, if it belongs to this attempt.
    public func code(from callback: URL, for attempt: Attempt) throws(Failure) -> String {
        guard callback.scheme?.lowercased() == callbackScheme.lowercased(),
            let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems
        else { throw .refused("redirect") }
        let value = { (name: String) in items.first { $0.name == name }?.value }
        guard value("state") == attempt.state else { throw .refused("state") }
        if let error = value("error") { throw error == "access_denied" ? .cancelled : .refused(error) }
        guard let code = value("code"), !code.isEmpty else { throw .refused("code") }
        return code
    }

    /// The request that trades the code for tokens.
    public func tokenRequest(code: String, for attempt: Attempt) -> URLRequest {
        var request = URLRequest(url: Self.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(
            [
                ("grant_type", "authorization_code"),
                ("code", code),
                ("client_id", clientID),
                ("redirect_uri", redirectURI),
                ("code_verifier", attempt.verifier),
            ].map { "\($0)=\(Self.formEncoded($1))" }.joined(separator: "&").utf8)
        return request
    }

    /// The ID token from Google's answer. The access token beside it is
    /// not used and goes with the answer.
    public static func idToken(from data: Data, status: Int) throws(Failure) -> String {
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard status == 200 else { throw .refused(body?["error"] as? String ?? "http \(status)") }
        guard let token = body?["id_token"] as? String, !token.isEmpty else { throw .refused("id_token") }
        return token
    }

    /// Form encoding leaves only unreserved characters: a code holds `/`,
    /// and a `+` would arrive as a space.
    private static func formEncoded(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }

    private static let unreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
}

private func base64URL(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}

extension Character {
    fileprivate var isASCIINumber: Bool { isASCII && isNumber }
    fileprivate var isASCIILowercaseLetterOrNumber: Bool { isASCII && (isNumber || isLowercase) }
}
