import AuthenticationServices
import ConsensKit
import UIKit

/// A service's sign-in page in an authentication session, Safari's own
/// sheet: many services refuse to sign in inside a web view, and here the
/// person sees whose page it is. It ends at the address the page sends them
/// back to.
enum WebSignIn {
    typealias Failure = GoogleSignIn.Failure

    static func callback(from url: URL, scheme: String) async throws(Failure) -> URL {
        guard let window = Presenter.frontmost()?.view.window else { throw .refused("window") }
        let anchor = Anchor(window: window)
        var session: ASWebAuthenticationSession?
        let result = await withCheckedContinuation {
            (continuation: CheckedContinuation<Result<URL, Failure>, Never>) in
            let started = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) { callback, error in
                if let callback {
                    continuation.resume(returning: .success(callback))
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    continuation.resume(returning: .failure(.cancelled))
                } else {
                    continuation.resume(returning: .failure(.refused("session")))
                }
            }
            // The accounts the person uses in Safari are offered; an
            // ephemeral session would ask for the password every time.
            started.prefersEphemeralWebBrowserSession = false
            started.presentationContextProvider = anchor
            session = started
            if !started.start() { continuation.resume(returning: .failure(.refused("start"))) }
        }
        // The session and its anchor are only weakly held while the page is
        // up.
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
