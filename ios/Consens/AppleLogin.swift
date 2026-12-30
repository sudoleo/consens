import AuthenticationServices
import ConsensKit
import UIKit
import os

/// Apple's own sheet. Nothing of it is stored: the page signs in to Firebase
/// with the token, and Firebase keeps the session.
enum AppleLogin {
    private static let log = Logger(subsystem: "io.consens.app", category: "apple-sign-in")

    static func grant() async -> Result<AppleSignIn.Grant, BridgeFailure> {
        guard let window = Presenter.frontmost()?.view.window else { return .failure(.failed) }
        let attempt = AppleSignIn.random()
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.fullName, .email]
        request.nonce = attempt.hashedNonce
        let controller = ASAuthorizationController(authorizationRequests: [request])
        let sheet = Sheet(window: window)
        controller.delegate = sheet
        controller.presentationContextProvider = sheet
        let result = await withCheckedContinuation { continuation in
            sheet.answer = continuation
            controller.performRequests()
        }
        // Both are only weakly held while the sheet is up.
        withExtendedLifetime((controller, sheet)) {}
        switch result {
        case .success(let credential):
            guard
                let grant = AppleSignIn.Grant(
                    identityToken: credential.identityToken, authorizationCode: credential.authorizationCode,
                    name: credential.fullName, nonce: attempt.nonce)
            else {
                log.error("Apple sign-in came without a token")
                return .failure(.failed)
            }
            return .success(grant)
        case .failure(let error):
            if (error as? ASAuthorizationError)?.code == .canceled { return .failure(.cancelled) }
            log.error("Apple sign-in failed: \((error as NSError).code, privacy: .public)")
            return .failure(.failed)
        }
    }

    private final class Sheet: NSObject, ASAuthorizationControllerDelegate,
        ASAuthorizationControllerPresentationContextProviding
    {
        var answer: CheckedContinuation<Result<ASAuthorizationAppleIDCredential, any Error>, Never>?
        private let window: UIWindow

        init(window: UIWindow) {
            self.window = window
        }

        func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
            window
        }

        func authorizationController(
            controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
        ) {
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential else {
                finish(.failure(ASAuthorizationError(.invalidResponse)))
                return
            }
            finish(.success(credential))
        }

        func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
            finish(.failure(error))
        }

        private func finish(_ result: Result<ASAuthorizationAppleIDCredential, any Error>) {
            answer?.resume(returning: result)
            answer = nil
        }
    }
}
