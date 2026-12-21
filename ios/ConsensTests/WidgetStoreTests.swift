import ConsensKit
import Foundation
import Security
import Testing

/// The stores the app and its widget share, for real: the Keychain and the
/// App Group's folder exist only in a signed app with its entitlements, so
/// these run here and not in ConsensKit's tests on the Mac.
@Suite(.serialized) struct WidgetStoreTests {
    let config = try! AppConfig(origin: URL(string: "https://www.consens.io")!)
    let token = OpsToken("cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")!

    @Test func theTokenLivesInTheSharedKeychain() throws {
        let store = KeychainCredentialStore(service: "io.consens.app.ops-widget.tests")
        try store.delete()
        #expect(try store.load() == nil)
        let credential = OpsCredential(config: config, token: token)
        try store.save(credential)
        try store.save(credential)
        #expect(try store.load() == credential)

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "io.consens.app.ops-widget.tests",
            kSecUseDataProtectionKeychain as String: true,
            kSecReturnAttributes as String: true,
        ]
        var found: CFTypeRef?
        #expect(SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess)
        let attributes = try #require(found as? [String: Any])
        #expect(attributes[kSecAttrAccessGroup as String] as? String == OpsShared.appGroup)
        #expect(
            attributes[kSecAttrAccessible as String] as? String
                == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)

        try store.delete()
        try store.delete()
        #expect(try store.load() == nil)
    }

    @Test func aGroupTheAppDoesNotBelongToIsClosed() {
        let store = KeychainCredentialStore(
            service: "io.consens.app.ops-widget.tests", accessGroup: "group.io.example.other")
        #expect {
            try store.save(OpsCredential(config: config, token: token))
        } throws: { error in
            (error as? KeychainCredentialStore.Failure)?.status == errSecMissingEntitlement
        }
    }

    @Test func theLastSnapshotLivesInTheGroupsFolder() throws {
        let cache = try #require(FileSnapshotCache.shared())
        let stored = OpsCachedSnapshot(origin: config.origin, tokenID: token.id, fetchedAt: .now, body: Data("{}".utf8))
        try cache.save(stored)
        #expect(cache.load() == stored)
        try cache.delete()
        #expect(cache.load() == nil)
    }
}
