import CryptoKit
import Foundation

/// Sign in with Apple as Firebase takes it (docs/ios-app.md, "Mit Apple
/// anmelden"): Apple signs the hash of a nonce into its token, and Firebase
/// gets the nonce itself, so a token taken elsewhere signs nobody in.
public struct AppleSignIn: Equatable, Sendable {
    public let nonce: String

    public init(nonce: String) {
        self.nonce = nonce
    }

    public static func random() -> AppleSignIn {
        var generator = SystemRandomNumberGenerator()
        return AppleSignIn(nonce: hex((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) }))
    }

    /// What the request to Apple carries. Firebase compares it as lowercase hex.
    public var hashedNonce: String {
        Self.hex(SHA256.hash(data: Data(nonce.utf8)))
    }

    private static func hex(_ bytes: some Sequence<UInt8>) -> String {
        bytes.map { String(format: "%02x", $0) }.joined()
    }

    /// What Apple's sheet ends with. `code` is good once, for five minutes:
    /// the server ends Apple's tokens with it when an account is deleted.
    /// Apple tells the name on the very first sign-in only.
    public struct Grant: Equatable, Sendable {
        public let idToken: String
        public let nonce: String
        public let code: String?
        public let name: String?

        public init?(identityToken: Data?, authorizationCode: Data?, name: PersonNameComponents?, nonce: String) {
            guard let token = Self.text(identityToken) else { return nil }
            idToken = token
            self.nonce = nonce
            code = Self.text(authorizationCode)
            let told = name.map { PersonNameComponentsFormatter.localizedString(from: $0, style: .default) } ?? ""
            let trimmed = told.trimmingCharacters(in: .whitespacesAndNewlines)
            self.name = trimmed.isEmpty ? nil : trimmed
        }

        private static func text(_ data: Data?) -> String? {
            data.flatMap { String(data: $0, encoding: .utf8) }.flatMap { $0.isEmpty ? nil : $0 }
        }
    }
}
