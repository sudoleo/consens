import Foundation

/// The chat somebody left the app in. iOS ends an app in the background
/// without a word, and who comes back soon after goes on reading there; later
/// the app begins with an empty start, as it does for a new thought. Only the
/// id is kept: the page opens it for the account it belongs to and for no other.
public struct ChatMemory {
    static let key = "consens.chat.v1"
    public static let limit: TimeInterval = 60 * 60
    private let store: any PreferenceStore

    public init(store: any PreferenceStore) {
        self.store = store
    }

    /// Nil where no chat was open, and once the limit has passed.
    public func remembered(at now: Date = .now) -> String? {
        let parts = store.string(forKey: Self.key)?.split(separator: " ", maxSplits: 1)
        guard let parts, parts.count == 2, let left = TimeInterval(parts[0]), ChatID.isValid(String(parts[1])),
            (0..<Self.limit).contains(now.timeIntervalSince1970 - left)
        else { return nil }
        return String(parts[1])
    }

    public func leave(_ chat: String?, at now: Date = .now) {
        guard let chat, ChatID.isValid(chat) else { return store.set(nil, forKey: Self.key) }
        store.set("\(Int(now.timeIntervalSince1970)) \(chat)", forKey: Self.key)
    }
}
