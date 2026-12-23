import Foundation
import UniformTypeIdentifiers

#if canImport(UIKit)
    import UIKit
#endif

/// Copies what another app shared into the App Group. An extension gets
/// little memory (iOS ends it at about 120 MB): files are only ever copied
/// on disk, never read, and one after the other.
@MainActor public enum ShareHandover {
    /// False if there was nothing the chat could be told about.
    public static func leave(_ items: [NSExtensionItem], in inbox: ShareInbox) async throws -> Bool {
        let folder = try inbox.begin()
        do {
            let drop = try await read(items, into: folder)
            guard !drop.isEmpty, !Task.isCancelled else {
                inbox.abandon(folder)
                return false
            }
            try inbox.finish(drop, in: folder)
            return true
        } catch {
            inbox.abandon(folder)
            throw error
        }
    }

    static func read(_ items: [NSExtensionItem], into folder: URL) async throws -> ShareDrop {
        var texts: [String] = []
        var links: [URL] = []
        var files: [ShareDrop.File] = []
        var unread: [ShareDrop.File] = []
        for item in items {
            let attachments = item.attachments ?? []
            for provider in attachments {
                switch kind(of: provider) {
                case .link: if let link = await link(provider) { links.append(link) }
                case .text: if let text = await text(provider) { texts.append(text) }
                case .file(let type):
                    guard files.count < ShareInbox.maxFiles, !Task.isCancelled else { continue }
                    if let file = try await copy(provider, as: type, index: files.count, into: folder) {
                        files.append(file)
                    } else if provider.suggestedName != nil || type.conforms(to: .image) || type.conforms(to: .pdf) {
                        let name = FileName.picked(suggested: provider.suggestedName, as: type)
                        let mime = type.preferredMIMEType ?? "application/octet-stream"
                        unread.append(.init(name: name, mime: mime, size: 0, copy: nil))
                    }
                }
            }
            // Beside attachments it is their caption or the page's title,
            // unless nothing could be read of them.
            if texts.isEmpty, links.isEmpty, files.isEmpty, let text = item.attributedContentText?.string {
                texts.append(text)
            }
        }
        // Named, so that the page says it could not be read. Alone, the card says so.
        if !(texts.isEmpty && links.isEmpty && files.isEmpty) { files += unread }
        let text = ShareDrop.joined(texts: texts, links: links, files: files.map(\.name))
        guard let text, text.count > ShareInbox.maxText else { return ShareDrop(text: text, files: files) }
        let copy = "text.txt"
        let data = Data(text.utf8)
        try data.write(to: folder.appending(path: copy))
        files.append(.init(name: copy, mime: "text/plain", size: data.count, copy: copy))
        return ShareDrop(text: nil, files: files)
    }

    enum Kind: Equatable {
        case link
        case text
        case file(UTType)
    }

    static func kind(of provider: NSItemProvider) -> Kind {
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        // A file names itself, or says that it is one.
        let isFile = types.contains(.fileURL) || provider.suggestedName != nil
        let content = types.filter { !$0.conforms(to: .url) }
        // The kinds every page takes come first: Photos offers a JPEG beside its own format.
        for wanted in [UTType.jpeg, .png, .webP, .image, .pdf] {
            if let type = content.first(where: { $0.conforms(to: wanted) }) { return .file(type) }
        }
        if types.contains(where: { $0.conforms(to: .url) && !$0.conforms(to: .fileURL) }) { return .link }
        let words: [UTType] = [.plainText, .utf8PlainText, .utf16PlainText, .text]
        if !isFile, types.contains(where: words.contains) { return .text }
        return .file(content.first ?? .data)
    }

    // MARK: Reading a provider

    private static func link(_ provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                let web = ["http", "https"].contains(url?.scheme?.lowercased())
                continuation.resume(returning: web ? url : nil)
            }
        }
    }

    private static func text(_ provider: NSItemProvider) async -> String? {
        let text: String? = await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: String.self) { text, _ in continuation.resume(returning: text) }
        }
        if let text { return text }
        // Safari's selection is a formatted text under the type of a plain one.
        return await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) { item, _ in
                switch item {
                case let text as String: continuation.resume(returning: text)
                case let text as NSAttributedString: continuation.resume(returning: text.string)
                case let data as Data: continuation.resume(returning: String(data: data, encoding: .utf8))
                default: continuation.resume(returning: nil)
                }
            }
        }
    }

    private static func copy(_ provider: NSItemProvider, as type: UTType, index: Int, into folder: URL) async throws
        -> ShareDrop.File?
    {
        let suggested = provider.suggestedName
        let copied = await withCheckedContinuation { continuation in
            // iOS deletes its file when the handler returns.
            _ = provider.loadFileRepresentation(for: type) { url, _, _ in
                continuation.resume(
                    returning: url.flatMap { Self.keep($0, named: suggested, as: type, index: index, in: folder) })
            }
        }
        if let copied { return copied }
        return try await picture(provider, as: type, index: index, into: folder)
    }

    private nonisolated static func keep(_ url: URL, named: String?, as type: UTType, index: Int, in folder: URL)
        -> ShareDrop.File?
    {
        guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize else { return nil }
        // The file's own extension says more than the type it was offered as
        // (Files offers a .md as text).
        let own = UTType(filenameExtension: url.pathExtension)
        let exact = own.map { $0.conforms(to: type) } == true ? own ?? type : type
        let name = named.map { FileName.picked(suggested: $0, as: exact) } ?? FileName.safe(url.lastPathComponent)
        let mime = exact.preferredMIMEType ?? "application/octet-stream"
        guard size <= ShareInbox.limit(for: exact) else { return .init(name: name, mime: mime, size: size, copy: nil) }
        let copy = "\(index)" + (exact.preferredFilenameExtension.map { "." + $0 } ?? "")
        do {
            try FileManager.default.copyItem(at: url, to: folder.appending(path: copy))
        } catch {
            return nil
        }
        return .init(name: name, mime: mime, size: size, copy: copy)
    }

    /// A screenshot comes as a picture in memory, without a file.
    private static func picture(_ provider: NSItemProvider, as type: UTType, index: Int, into folder: URL) async throws
        -> ShareDrop.File?
    {
        #if canImport(UIKit)
            guard type.conforms(to: .image), provider.canLoadObject(ofClass: UIImage.self) else { return nil }
            let data: Data? = await withCheckedContinuation { continuation in
                _ = provider.loadObject(ofClass: UIImage.self) { image, _ in
                    continuation.resume(returning: (image as? UIImage)?.pngData())
                }
            }
            guard let data else { return nil }
            let copy = "\(index).png"
            try data.write(to: folder.appending(path: copy))
            return .init(
                name: FileName.picked(suggested: provider.suggestedName, as: .png), mime: "image/png",
                size: data.count, copy: copy)
        #else
            return nil
        #endif
    }
}
