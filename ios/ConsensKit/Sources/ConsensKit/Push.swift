import Foundation

/// What the page asks about notifications while the app is closed
/// (docs/ios-app.md, "Mitteilungen"). Only `ask` can bring up iOS's question,
/// so the page sends it from a tap alone.
public enum PushRequest: String, Decodable, Equatable, Sendable {
    case status
    case ask
    /// The phone's address at Apple. Refused without the permission.
    case register
    /// Off, or signed out: no address any more, and nothing left on the
    /// Lock Screen.
    case unregister
}

/// In the words of the web's `Notification.permission`.
public enum PushPermission: String, Codable, Sendable {
    case undecided = "default"
    case granted
    case denied
}

/// Apple keeps two worlds apart, and an address of one is unknown to the
/// other. The signature decides which: a build from Xcode carries a profile
/// that names the environment, one from TestFlight or the App Store none.
public enum PushEnvironment: String, Codable, Sendable {
    case development
    case production

    public init(profile: Data?) {
        // A signed container around a readable property list.
        guard let profile, let start = profile.range(of: Data("<?xml".utf8)),
            let end = profile.range(of: Data("</plist>".utf8), in: start.lowerBound..<profile.endIndex),
            let list = try? PropertyListSerialization.propertyList(
                from: profile[start.lowerBound..<end.upperBound], format: nil) as? [String: Any],
            let entitlements = list["Entitlements"] as? [String: Any],
            let named = (entitlements["aps-environment"] as? String).flatMap(PushEnvironment.init(rawValue:))
        else {
            self = .production
            return
        }
        self = named
    }
}

/// One notification. It says a kind and a chat, never a word of the chat.
public struct PushNews: Equatable, Sendable {
    public let chat: String

    public init?(_ userInfo: [AnyHashable: Any]) {
        guard let chat = userInfo["chat"] as? String, ChatID.isValid(chat) else { return nil }
        self.chat = chat
    }
}

/// A chat's id as in its address, `/app#chat=<id>` (chat-address.js).
public enum ChatID {
    public static func isValid(_ value: String) -> Bool {
        (1...200).contains(value.utf8.count)
            && value.utf8.allSatisfy { byte in
                switch byte {
                case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
                    UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "_"), UInt8(ascii: "-"):
                    true
                default: false
                }
            }
    }
}
