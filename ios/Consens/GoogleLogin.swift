import AuthenticationServices
import ConsensKit
import Foundation
import UIKit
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
            let callback = try await authenticate(google.authorizationURL(for: attempt), scheme: google.callbackScheme)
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

    private static func authenticate(_ url: URL, scheme: String) async throws(GoogleSignIn.Failure) -> URL {
        guard let window = Presenter.frontmost()?.view.window else { throw .refused("window") }
        let anchor = Anchor(window: window)
        var session: ASWebAuthenticationSession?
        let result = await withCheckedContinuation {
            (continuation: CheckedContinuation<Result<URL, GoogleSignIn.Failure>, Never>) in
            let started = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) { callback, error in
                if let callback {
                    continuation.resume(returning: .success(callback))
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    continuation.resume(returning: .failure(.cancelled))
                } else {
                    continuation.resume(returning: .failure(.refused("session")))
                }
            }
            // The person's Google accounts in Safari are offered; an
            // ephemeral session would ask for the password every time.
            started.prefersEphemeralWebBrowserSession = false
            started.presentationContextProvider = anchor
            session = started
            if !started.start() { continuation.resume(returning: .failure(.refused("start"))) }
        }
        // The session and its anchor are only weakly held while Google's
        // page is up.
        withExtendedLifetime((session, anchor)) {}
        return try result.get()
    }

    private final class Anchor: NSObject, ASWebAuthenticationPresentationContextProviding {
        private let window: UIWindow

        init(window: UIWindow) {
            self.window = window
        }

        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            window
        }
    }
}
