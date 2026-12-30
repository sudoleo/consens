import Foundation
import Testing

@testable import ConsensKit

@Suite struct AppleSignInTests {
    @Test func appleGetsTheHashOfTheNonceAsLowercaseHex() {
        #expect(
            AppleSignIn(nonce: "abc").hashedNonce
                == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    @Test func everySignInHasItsOwnNonce() {
        let one = AppleSignIn.random()
        #expect(one.nonce.count == 64)
        #expect(one != AppleSignIn.random())
    }

    @Test func readsWhatAppleHandsBack() throws {
        var name = PersonNameComponents()
        name.givenName = "Ada"
        name.familyName = "Lovelace"
        let grant = try #require(
            AppleSignIn.Grant(
                identityToken: Data("eyJ.a.b".utf8), authorizationCode: Data("c.0.x".utf8), name: name, nonce: "n"))
        #expect(grant.idToken == "eyJ.a.b")
        #expect(grant.nonce == "n")
        #expect(grant.code == "c.0.x")
        #expect(grant.name?.contains("Ada") == true && grant.name?.contains("Lovelace") == true)
    }

    @Test func aLaterSignInHasNoNameAndNoTokenIsNoSignIn() throws {
        let grant = try #require(
            AppleSignIn.Grant(
                identityToken: Data("t".utf8), authorizationCode: nil, name: PersonNameComponents(), nonce: "n"))
        #expect(grant.name == nil && grant.code == nil)
        #expect(AppleSignIn.Grant(identityToken: nil, authorizationCode: nil, name: nil, nonce: "n") == nil)
        #expect(AppleSignIn.Grant(identityToken: Data(), authorizationCode: nil, name: nil, nonce: "n") == nil)
    }
}
