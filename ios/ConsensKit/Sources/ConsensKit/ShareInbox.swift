import Foundation
import ImageIO
import UniformTypeIdentifiers

/// What the person shared from another app in one go (docs/ios-app.md,
/// "Aus anderen Apps teilen").
public struct ShareDrop: Codable, Equatable, Sendable {
    public struct File: Codable, Equatable, Sendable {
        public let name: String
        public let mime: String
        public let size: Int
        /// Its copy in the drop's folder. Nil for a file the chat would turn
        /// away: its name and size are enough to say why.
        public let copy: String?

        public init(name: String, mime: String, size: Int, copy: String?) {
            self.name = name
            self.mime = mime
            self.size = size
            self.copy = copy
        }
    }

    public let text: String?
    public let files: [File]

    public init(text: String?, files: [File]) {
        self.text = text
        self.files = files
    }

    public var isEmpty: Bool { text == nil && files.isEmpty }

    /// Apps say one thing twice. A text holds the link that comes beside it,
    /// Safari gives a page's own address and the one that was open, and to a
    /// PDF where it came from.
    public static func joined(texts: [String], links: [URL], files: [String] = []) -> String? {
        var pages: [URL] = []
        for link in links where !files.contains(link.lastPathComponent) {
            if pages.contains(where: { samePage($0, link) }) { continue }
            pages.append(link)
        }
        var parts: [String] = []
        for part in texts + pages.map(\.absoluteString) {
            let words = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if !words.isEmpty, !parts.contains(where: { $0.contains(words) }) { parts.append(words) }
        }
        return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
    }

    /// One page under two addresses: its mobile site, or with and without
    /// what the way there added. Two different queries are two pages.
    private static func samePage(_ one: URL, _ other: URL) -> Bool {
        guard one.path().count > 1, one.path() == other.path(), site(one) == site(other) else { return false }
        return one.query() == other.query() || one.query() == nil || other.query() == nil
    }

    private static func site(_ url: URL) -> [Substring] {
        (url.host()?.lowercased() ?? "").split(separator: ".").filter { !["www", "m", "mobile"].contains($0) }
    }
}

/// The folder in the App Group through which the share extension hands a drop
/// to the app. A drop counts once its manifest is written, so a half copied
/// one is never offered. Nothing stays: the app removes a drop when the page
/// has it, all of them at sign-out, and whatever is older than `lifetime`.
public struct ShareInbox: Sendable {
    public static let infoKey = "ConsensAppGroup"
    public static let lifetime: TimeInterval = 60 * 60
    public static let maxFiles = Bridge.maxPickCount
    /// A longer text goes in as a file: it would not fit the field.
    public static let maxText = 100_000
    /// A photo is made smaller before the page gets it, so it may be larger here.
    public static let maxPhotoBytes = 64 * 1024 * 1024

    static let manifest = "drop.json"
    let root: URL

    public init(folder: URL) {
        root = folder.appending(path: "Shared", directoryHint: .isDirectory)
    }

    /// Nil without the App Group: nothing can be handed over then.
    public init?(group: Any?) {
        guard let group = group as? String, !group.isEmpty,
            let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return nil }
        self.init(folder: folder)
    }

    // MARK: The extension's side

    /// A new folder for the copies. Its name carries the time, so that they
    /// expire without a look at the files' own dates.
    public func begin(now: Date = .now) throws -> URL {
        sweep(now: now)
        let folder = root.appending(
            path: "\(Int(now.timeIntervalSince1970 * 1000))-\(UUID().uuidString)",
            directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var place = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? place.setResourceValues(values)
        return folder
    }

    public func finish(_ drop: ShareDrop, in folder: URL) throws {
        let data = try JSONEncoder().encode(drop)
        try data.write(to: folder.appending(path: Self.manifest), options: .atomic)
    }

    public func abandon(_ folder: URL) {
        try? FileManager.default.removeItem(at: folder)
    }

    /// What may be copied of a file of this type, by what the page takes.
    public static func limit(for type: UTType) -> Int {
        type.conforms(to: .image) ? maxPhotoBytes : Bridge.maxOpenedBytes
    }

    // MARK: The app's side

    /// The oldest finished drop, read for the page.
    public func next(now: Date = .now) -> SharedItems? {
        sweep(now: now)
        for folder in folders() {
            guard let data = try? Data(contentsOf: folder.appending(path: Self.manifest)) else { continue }
            guard let drop = try? JSONDecoder().decode(ShareDrop.self, from: data), !drop.isEmpty else {
                abandon(folder)
                continue
            }
            return SharedItems(
                id: folder.lastPathComponent, text: drop.text, files: drop.files.map { Self.read($0, in: folder) })
        }
        return nil
    }

    public func holdsSomething(now: Date = .now) -> Bool {
        sweep(now: now)
        return folders().contains {
            FileManager.default.fileExists(atPath: $0.appending(path: Self.manifest).path)
        }
    }

    public func remove(_ id: String) {
        guard let folder = folders().first(where: { $0.lastPathComponent == id }) else { return }
        abandon(folder)
    }

    public func clear() {
        folders().forEach(abandon)
    }

    func sweep(now: Date) {
        for folder in folders() {
            let at = Self.time(of: folder)
            // A clock that was set back would keep a drop for ever.
            if at == nil || abs(now.timeIntervalSince(at!)) > Self.lifetime { abandon(folder) }
        }
    }

    private func folders() -> [URL] {
        let found = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
        return (found ?? []).sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private static func time(of folder: URL) -> Date? {
        folder.lastPathComponent.split(separator: "-").first.flatMap { Double($0) }
            .map { Date(timeIntervalSince1970: $0 / 1000) }
    }

    private static func read(_ file: ShareDrop.File, in folder: URL) -> PickedFile {
        let named = PickedFile(name: FileName.safe(file.name), mime: file.mime, size: file.size, data: nil)
        guard let copy = file.copy else { return named }
        let url = folder.appending(path: FileName.safe(copy))
        if let type = UTType(mimeType: file.mime), type.conforms(to: .image), !Photo.taken.contains(type) {
            guard let jpeg = Photo.jpeg(url) else { return named }
            return PickedFile(
                name: FileName.picked(suggested: named.name, as: .jpeg), mime: "image/jpeg", size: jpeg.count,
                data: jpeg.base64EncodedString())
        }
        guard file.size <= Bridge.maxOpenedBytes, let bytes = try? Data(contentsOf: url) else { return named }
        return PickedFile(name: named.name, mime: file.mime, size: bytes.count, data: bytes.base64EncodedString())
    }
}

/// A drop as the page receives it, its files as those of a pick.
public struct SharedItems: Codable, Equatable, Sendable {
    public let id: String
    public let text: String?
    public let files: [PickedFile]

    public init(id: String, text: String?, files: [PickedFile]) {
        self.id = id
        self.text = text
        self.files = files
    }
}

enum Photo {
    /// The kinds every page takes; an iPhone's own HEIC is none of them.
    static let taken: [UTType] = [.jpeg, .png, .webP]
    /// Twice what the page keeps of a picture (attachments.js).
    static let edge = 3136

    /// Decoded at the size it is needed in: a 48 megapixel photo would take
    /// 200 MB as it is.
    static func jpeg(_ url: URL) -> Data? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge, kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
            let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { return nil }
        let data = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(
            target, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        return CGImageDestinationFinalize(target) ? data as Data : nil
    }
}

/// The address the share extension opens the app with. Any app may open it:
/// it only says "look into the inbox". `consens://` stays unregistered, so
/// that nothing but the app's own widget can name one of its pages.
public enum ShareLink {
    public static func scheme(bundle: String) -> String { bundle.lowercased() + ".share" }

    /// The extension's bundle ID is the app's with one more part.
    public static func url(extensionBundle: String) -> URL? {
        guard let dot = extensionBundle.lastIndex(of: ".") else { return nil }
        return URL(string: scheme(bundle: String(extensionBundle[..<dot])) + "://open")
    }

    public static func opens(_ url: URL, bundle: String) -> Bool {
        url.scheme?.lowercased() == scheme(bundle: bundle)
    }
}
