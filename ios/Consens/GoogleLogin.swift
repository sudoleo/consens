import ConsensKit
import Foundation
import os

/// Google's sign-in page in an authentication session, Safari's own sheet
/// that Google accepts, then the code traded for an ID token
/// (ConsensKit.GoogleSignIn). Nothing of it is stored: the page signs in to
/// Firebase with the token, and Firebase keeps the session.
enum GoogleLogin {
    private static let log = Logger(subsystem: "io.consens.app", category: "google-sign-in")

    static func idToken(_ google: GoogleSignIn) async -> Result<String, BridgeFailure> {
        do throws(GoogleSignIn.Failure) {
            let attempt = GoogleSignIn.Attempt.random()
            let callback = try await WebSignIn.callback(
                from: google.authorizationURL(for: attempt), scheme: google.callbackScheme)
            let code = try google.code(from: callback, for: attempt)
            let (data, response): (Data, URLResponse)
            do {
                (data, response) = try await URLSession.shared.data(for: google.tokenRequest(code: code, for: attempt))
            } catch {
                throw GoogleSignIn.Failure.refused("network")
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            return .success(try GoogleSignIn.idToken(from: data, status: status))
        } catch {
            switch error {
            case .cancelled:
                return .failure(.cancelled)
            case .refused(let reason):
                log.error("Google sign-in failed: \(reason, privacy: .public)")
                return .failure(.failed)
            }
        }
    }
}
