import Foundation
import Testing

@testable import ConsensKit

@Suite struct PushTests {
    @Test func aNotificationNamesItsChat() throws {
        // As app/services/apns.py `payload` sends it.
        let sent: [AnyHashable: Any] = [
            "aps": [
                "alert": ["title": "consens.io", "loc-key": "push.done"], "sound": "default", "thread-id": "c-1",
                "mutable-content": 1,
            ],
            "kind": "done", "chat": "c-1",
        ]
        #expect(PushNews(sent)?.chat == "c-1")
        for chat in ["", "a b", "a#q=1", "ä", "../admin", String(repeating: "a", count: 201)] {
            #expect(PushNews(["chat": chat]) == nil, "\(chat)")
        }
        #expect(PushNews(["chat": 7]) == nil)
        #expect(PushNews([:]) == nil)
    }

    /// Apple refuses an address of the other environment, and the server then
    /// forgets the phone.
    @Test func theProfileNamesTheEnvironment() throws {
        func profile(_ entitlements: [String: Any]) throws -> Data {
            let list = try PropertyListSerialization.data(
                fromPropertyList: ["Entitlements": entitlements], format: .xml, options: 0)
            return Data([0x30, 0x82, 0x00, 0xFF]) + list + Data([0x00, 0xA0, 0x82])
        }
        #expect(PushEnvironment(profile: try profile(["aps-environment": "development"])) == .development)
        #expect(PushEnvironment(profile: try profile(["aps-environment": "production"])) == .production)
        #expect(PushEnvironment(profile: try profile([:])) == .production)
        #expect(PushEnvironment(profile: Data("<?xml broken".utf8)) == .production)
        #expect(PushEnvironment(profile: nil) == .production)
    }
}
