import CryptoKit
import Foundation
import Testing

@testable import ConsensKit

@Suite struct GoogleSignInTests {
    let google = try! GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com")
    // Its challenge as worked out apart from this code:
    // base64url(sha256(verifier)) with Python's hashlib, without padding.
    let attempt = GoogleSignIn.Attempt(verifier: "dBjftJeZ4CVP-mJ92K9xIlz2-1F_QM2mRCbE3RGhW8Q", state: "s+t/a=te")

    @Test(arguments: [
        "", "abc.apps.googleusercontent.com", "891742860423-abc.apps.googleusercontent.com.evil.example",
        "891742860423-ABC.apps.googleusercontent.com", "x-abc.apps.googleusercontent.com",
        "891742860423-abc", "891742860423-.apps.googleusercontent.com",
    ])
    func takesOnlyAGoogleClientID(_ id: String) {
        #expect(throws: GoogleSignIn.Problem.notAClientID(id)) { try GoogleSignIn(clientID: id) }
    }

    @Test func googleSendsTheAppBackToItsReversedClientID() {
        #expect(google.callbackScheme == "com.googleusercontent.apps.891742860423-abc123def456")
        #expect(google.redirectURI == "com.googleusercontent.apps.891742860423-abc123def456:/oauthredirect")
    }

    @Test func challengeIsTheVerifiersHash() {
        #expect(attempt.challenge == "5XnGYRHKpa9xpyHGs_NcIN9PoWJ9DUSHKOkUcMVIVxM")
    }

    @Test func randomAttemptsDifferAndFitPKCE() {
        let one = GoogleSignIn.Attempt.random()
        let two = GoogleSignIn.Attempt.random()
        #expect(one != two)
        #expect(one.verifier.count == 43)
        #expect(one.verifier.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })
    }

    @Test func asksGoogleForAnIDTokenWithPKCE() throws {
        let url = google.authorizationURL(for: attempt)
        #expect(url.absoluteString.hasPrefix("https://accounts.google.com/o/oauth2/v2/auth?"))
        let items = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        let query = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        #expect(
            query == [
                "client_id": google.clientID, "redirect_uri": google.redirectURI, "response_type": "code",
                "scope": "openid email profile", "code_challenge": attempt.challenge,
                "code_challenge_method": "S256", "state": "s+t/a=te", "prompt": "select_account",
            ])
        // A `+` left as it is would reach Google as a space.
        #expect(url.absoluteString.contains("state=s%2Bt%2Fa%3Dte"))
    }

    @Test func takesTheCodeFromItsOwnRedirect() throws {
        let callback = try #require(
            URL(string: "\(google.redirectURI)?state=s%2Bt%2Fa%3Dte&code=4/0AbCd-123&scope=email%20openid"))
        #expect(try google.code(from: callback, for: attempt) == "4/0AbCd-123")
    }

    @Test(arguments: [
        (
            "com.googleusercontent.apps.891742860423-abc123def456:/oauthredirect?error=access_denied&state=s%2Bt%2Fa%3Dte",
            GoogleSignIn.Failure.cancelled
        ),
        (
            "com.googleusercontent.apps.891742860423-abc123def456:/oauthredirect?error=invalid_scope&state=s%2Bt%2Fa%3Dte",
            .refused("invalid_scope")
        ),
        ("com.googleusercontent.apps.891742860423-abc123def456:/oauthredirect?code=4/x&state=other", .refused("state")),
        ("com.googleusercontent.apps.891742860423-abc123def456:/oauthredirect?code=4/x", .refused("state")),
        ("com.googleusercontent.apps.891742860423-abc123def456:/oauthredirect?state=s%2Bt%2Fa%3Dte", .refused("code")),
        ("com.googleusercontent.apps.1-other:/oauthredirect?code=4/x&state=s%2Bt%2Fa%3Dte", .refused("redirect")),
    ])
    func refusesARedirectThatIsNotThisAttempts(_ callback: String, _ failure: GoogleSignIn.Failure) throws {
        let url = try #require(URL(string: callback))
        #expect(throws: failure) { try google.code(from: url, for: attempt) }
    }

    @Test func tradesTheCodeWithTheVerifier() throws {
        let request = google.tokenRequest(code: "4/0AbCd+123", for: attempt)
        #expect(request.url?.absoluteString == "https://oauth2.googleapis.com/token")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded")
        let body = String(decoding: try #require(request.httpBody), as: UTF8.self)
        #expect(
            body
                == "grant_type=authorization_code&code=4%2F0AbCd%2B123"
                + "&client_id=891742860423-abc123def456.apps.googleusercontent.com"
                + "&redirect_uri=com.googleusercontent.apps.891742860423-abc123def456%3A%2Foauthredirect"
                + "&code_verifier=dBjftJeZ4CVP-mJ92K9xIlz2-1F_QM2mRCbE3RGhW8Q")
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
    }

    @Test func readsTheIDTokenFromGooglesAnswer() throws {
        let answer = #"{"access_token":"ya29.x","expires_in":3599,"id_token":"eyJ.a.b","token_type":"Bearer"}"#
        #expect(try GoogleSignIn.idToken(from: Data(answer.utf8), status: 200) == "eyJ.a.b")
    }

    @Test(arguments: [
        (
            #"{"error":"invalid_grant","error_description":"Bad Request"}"#, 400,
            GoogleSignIn.Failure.refused("invalid_grant")
        ),
        ("<html>", 502, .refused("http 502")),
        (#"{"access_token":"ya29.x"}"#, 200, .refused("id_token")),
        ("not json", 200, .refused("id_token")),
    ])
    func refusesAnAnswerWithoutAToken(_ answer: String, _ status: Int, _ failure: GoogleSignIn.Failure) {
        #expect(throws: failure) { try GoogleSignIn.idToken(from: Data(answer.utf8), status: status) }
    }
}
