import Foundation
import Security

/// The Keychain group in which the app hands the widget its token: the one
/// thing the two share. The build names it (`CONSENS_KEYCHAIN_GROUP`,
/// ios/Config/Base.xcconfig) in the entitlements and the Info.plist of
/// both, so each build identity gets its own group and the code no name.
public enum OpsKeychainGroup {
    public static let infoKey = "ConsensKeychainGroup"

    public struct Unusable: Error, Equatable {
        public let value: String?
    }

    /// The group an Info.plist names. Missing, empty or with a build
    /// setting left unexpanded, the build is broken: no fallback to the
    /// target's private Keychain, where the other side would never look.
    public static func resolve(infoValue: Any?) throws(Unusable) -> String {
        guard let value = infoValue as? String, !value.isEmpty, !value.contains("$"),
            !value.contains(where: \.isWhitespace)
        else { throw Unusable(value: infoValue as? String) }
        return value
    }
}

/// Where the widget's credential lives: the Keychain in the app and the
/// widget, a dictionary in the tests.
public protocol OpsCredentialStore: Sendable {
    /// Nil when nothing is stored. Throws when the store cannot be read,
    /// as before the first unlock after a restart: that is not "not
    /// connected".
    func load() throws -> OpsCredential?
    func save(_ credential: OpsCredential) throws
    func delete() throws
}

/// What a refresh leaves for the next one: the last good snapshot, so a
/// failed refresh still has something to show, and the server's request to
/// wait, so the next refresh holds to it whoever starts it.
public protocol OpsSnapshotCache: Sendable {
    func load() -> OpsCachedSnapshot?
    func save(_ cached: OpsCachedSnapshot) throws
    func delete() throws
    func loadPause() -> OpsPause?
    /// Nil lifts the pause.
    func savePause(_ pause: OpsPause?) throws
}

/// The server asked not to be asked again before `until` (`Retry-After` of
/// a 429 or 503). It holds for that server only: a widget connected to
/// another one asks at once.
public struct OpsPause: Codable, Equatable, Sendable {
    public let origin: URL
    public let until: Date

    public init(origin: URL, until: Date) {
        self.origin = origin
        self.until = until
    }

    public func holds(for credential: OpsCredential, at date: Date) -> Bool {
        origin == credential.config.origin && date < until
    }
}

/// A snapshot as it was received, and for whom: the server's body is kept
/// as it came and read again on the way out, through the same checks.
public struct OpsCachedSnapshot: Codable, Equatable, Sendable {
    public let origin: URL
    public let tokenID: String
    public let fetchedAt: Date
    public let body: Data

    public init(origin: URL, tokenID: String, fetchedAt: Date, body: Data) {
        self.origin = origin
        self.tokenID = tokenID
        self.fetchedAt = fetchedAt
        self.body = body
    }

    /// Only the credential that fetched it may show it: after a new token
    /// or another server the old figures would be someone else's.
    public func belongs(to credential: OpsCredential) -> Bool {
        origin == credential.config.origin && tokenID == credential.token.id
    }

    public func snapshot(for credential: OpsCredential) -> OpsSnapshot? {
        guard belongs(to: credential) else { return nil }
        return try? OpsSnapshot.decode(body)
    }
}

/// The token in the Keychain, in the group app and widget share
/// (`OpsKeychainGroup`). Readable after the first unlock, because widgets
/// refresh on a locked phone, and never leaves this device (no iCloud
/// Keychain, no backup to another phone).
public struct KeychainCredentialStore: OpsCredentialStore {
    public struct Failure: Error, Equatable {
        public let status: OSStatus
    }

    let accessGroup: String
    let service: String

    public init(accessGroup: String, service: String = "io.consens.app.ops-widget") {
        self.accessGroup = accessGroup
        self.service = service
    }

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "credential",
            kSecAttrAccessGroup as String: accessGroup,
            // On a Mac the legacy keychain knows no access groups.
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    public func load() throws -> OpsCredential? {
        var search = query
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw Failure(status: status) }
        // A damaged entry is as good as none; the next connection replaces it.
        return try? JSONDecoder().decode(OpsCredential.self, from: data)
    }

    public func save(_ credential: OpsCredential) throws {
        let data = try JSONEncoder().encode(credential)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(attributes) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    public func delete() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }
}

/// The last snapshot and the pause as files. Only the widget reads and
/// writes them, so they live in its own container. Files, not UserDefaults:
/// no required-reason API, and the times are inside them, so no file dates
/// are needed either.
public struct FileSnapshotCache: OpsSnapshotCache {
    let file: URL
    let pauseFile: URL

    public init(folder: URL) {
        file = folder.appending(path: "ops-snapshot.json", directoryHint: .notDirectory)
        pauseFile = folder.appending(path: "ops-pause.json", directoryHint: .notDirectory)
    }

    /// The caches folder of the running target's own container. Backups
    /// leave it out, so the figures stay on this phone like the token; that
    /// the system may clear it costs no more than one refresh.
    public static func ownContainer() throws -> FileSnapshotCache {
        FileSnapshotCache(
            folder: try FileManager.default.url(
                for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
    }

    public func load() -> OpsCachedSnapshot? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(OpsCachedSnapshot.self, from: data)
    }

    public func save(_ cached: OpsCachedSnapshot) throws {
        try Self.write(cached, to: file)
    }

    public func delete() throws {
        try Self.remove(file)
    }

    public func loadPause() -> OpsPause? {
        guard let data = try? Data(contentsOf: pauseFile) else { return nil }
        return try? JSONDecoder().decode(OpsPause.self, from: data)
    }

    public func savePause(_ pause: OpsPause?) throws {
        if let pause { try Self.write(pause, to: pauseFile) } else { try Self.remove(pauseFile) }
    }

    /// Readable once the phone was unlocked after a restart, like the token.
    private static func write(_ value: some Encodable, to file: URL) throws {
        try JSONEncoder().encode(value).write(
            to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private static func remove(_ file: URL) throws {
        do {
            try FileManager.default.removeItem(at: file)
        } catch CocoaError.fileNoSuchFile {
            return
        }
    }
}
