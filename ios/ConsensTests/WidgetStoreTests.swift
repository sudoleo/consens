import ConsensKit
import Foundation
import Security
import Testing

/// The stores the app and its widget use, for real: the Keychain checks the
/// signed app's entitlements, so these run here and not in ConsensKit's
/// tests on the Mac.
@Suite(.serialized) struct WidgetStoreTests {
    let config = try! AppConfig(origin: URL(string: "https://www.consens.io")!)
    let token = OpsToken("cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")!
    /// The group as the app reads it at launch.
    let group = try! OpsKeychainGroup.resolve(
        infoValue: Bundle.main.object(forInfoDictionaryKey: OpsKeychainGroup.infoKey))
    let service = "io.consens.app.ops-widget.tests"

    @Test func theTokenLivesInTheSharedKeychainGroup() throws {
        let store = KeychainCredentialStore(accessGroup: group, service: service)
        try store.delete()
        #expect(try store.load() == nil)
        let credential = OpsCredential(config: config, token: token)
        try store.save(credential)
        try store.save(credential)
        #expect(try store.load() == credential)

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecUseDataProtectionKeychain as String: true,
            kSecReturnAttributes as String: true,
        ]
        var found: CFTypeRef?
        #expect(SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess)
        let attributes = try #require(found as? [String: Any])
        #expect(attributes[kSecAttrAccessGroup as String] as? String == group)
        #expect(
            attributes[kSecAttrAccessible as String] as? String
                == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)

        try store.delete()
        try store.delete()
        #expect(try store.load() == nil)
    }

    /// Another app's group, and the group of this app's other identity: the
    /// personal build and the real one never reach each other's token.
    @Test(arguments: ["io.example.other.shared", "LGQH8TJ4BQ.io.consens.app.personal.shared"])
    func aGroupTheAppDoesNotBelongToIsClosed(_ foreign: String) {
        let store = KeychainCredentialStore(accessGroup: foreign, service: service)
        #expect {
            try store.save(OpsCredential(config: config, token: token))
        } throws: { error in
            (error as? KeychainCredentialStore.Failure)?.status == errSecMissingEntitlement
        }
    }

    /// The widget looks where the app stores: both Info.plists name the
    /// group the one bundle ID setting derives.
    @Test func theWidgetLooksInTheSameGroup() throws {
        let app = try #require(Bundle.main.bundleIdentifier)
        #expect(group.hasSuffix("\(app).shared"))
        let plugIns = try #require(Bundle.main.builtInPlugInsURL)
        let widget = try #require(Bundle(url: plugIns.appending(path: "ConsensWidget.appex")))
        #expect(widget.bundleIdentifier == "\(app).widget")
        #expect(
            try OpsKeychainGroup.resolve(infoValue: widget.object(forInfoDictionaryKey: OpsKeychainGroup.infoKey))
                == group)
    }

    /// The figures are written where only the running target reads them; in
    /// the widget that is the widget's container.
    @Test func theLastSnapshotStaysInTheOwnContainer() throws {
        let cache = try FileSnapshotCache.ownContainer()
        let stored = OpsCachedSnapshot(origin: config.origin, tokenID: token.id, fetchedAt: .now, body: Data("{}".utf8))
        try cache.save(stored)
        #expect(cache.load() == stored)
        let caches = try FileManager.default.url(
            for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
        #expect(caches.path().hasPrefix(URL(filePath: NSHomeDirectory()).path()))
        try cache.delete()
        #expect(cache.load() == nil)
    }
}
