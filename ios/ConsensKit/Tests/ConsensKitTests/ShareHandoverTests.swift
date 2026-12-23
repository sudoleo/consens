import Foundation
import Testing
import UniformTypeIdentifiers

@testable import ConsensKit

/// The item providers as other apps fill them.
@MainActor @Suite struct ShareHandoverTests {
    private let folder = FileManager.default.temporaryDirectory.appending(path: "handover-\(UUID().uuidString)")

    private func drop(_ providers: [NSItemProvider], caption: String? = nil) async throws -> SharedItems? {
        let inbox = ShareInbox(folder: folder)
        defer { try? FileManager.default.removeItem(at: folder) }
        let item = NSExtensionItem()
        item.attachments = providers
        item.attributedContentText = caption.map(NSAttributedString.init(string:))
        guard try await ShareHandover.leave([item], in: inbox) else { return nil }
        return inbox.next()
    }

    private func file(_ name: String?, _ types: [UTType], _ bytes: String, extension ext: String? = nil)
        -> NSItemProvider
    {
        let provider = NSItemProvider()
        provider.suggestedName = name
        for type in types {
            provider.registerFileRepresentation(for: type, visibility: .all, openInPlace: false) { done in
                let url = FileManager.default.temporaryDirectory.appending(
                    path: UUID().uuidString + "." + (ext ?? type.preferredFilenameExtension ?? "bin"))
                try? Data(bytes.utf8).write(to: url)
                done(url, false, nil)
                return nil
            }
        }
        return provider
    }

    @Test func aPageComesAsItsLinkAlone() async throws {
        let page = try #require(URL(string: "https://example.org/a"))
        let items = try await drop([NSItemProvider(object: page as NSURL)], caption: "The page's title")
        #expect(items?.text == "https://example.org/a")
        #expect(items?.files == [])
    }

    @Test func aSelectionComesWithItsLink() async throws {
        let page = try #require(URL(string: "https://example.org/a"))
        let providers = [NSItemProvider(object: "A quote" as NSString), NSItemProvider(object: page as NSURL)]
        #expect(try await drop(providers)?.text == "A quote\n\nhttps://example.org/a")
        let formatted = NSItemProvider(
            item: NSAttributedString(string: "von"), typeIdentifier: UTType.plainText.identifier)
        #expect(try await drop([formatted])?.text == "von")
        #expect(try await drop([], caption: "Only a caption")?.text == "Only a caption")
    }

    @Test func severalFilesKeepTheirNamesAndKinds() async throws {
        let items = try #require(
            try await drop([
                file("report", [.pdf, .fileURL], "PDF"), file("notes.md", [.plainText], "# Hi", extension: "md"),
                file("film", [.quickTimeMovie], "MOV"),
            ]))
        #expect(items.text == nil)
        #expect(items.files.map(\.name) == ["report.pdf", "notes.md", "film.mov"])
        #expect(items.files.map(\.mime).first == "application/pdf")
        #expect(items.files.map(\.data) == ["UERG", "IyBIaQ==", "TU9W"])
    }

    @Test func photosGiveTheKindThePageTakes() {
        #expect(ShareHandover.kind(of: file("IMG_1", [.heic, .jpeg], "")) == .file(.jpeg))
        #expect(ShareHandover.kind(of: file("IMG_2", [.heic], "")) == .file(.heic))
        // A picture from a page brings its address along.
        #expect(ShareHandover.kind(of: file(nil, [.url, .png], "")) == .file(.png))
    }

    @Test func aTextTooLongForTheFieldBecomesAFile() async throws {
        let long = String(repeating: "a", count: ShareInbox.maxText + 1)
        let items = try #require(try await drop([NSItemProvider(object: long as NSString)]))
        #expect(items.text == nil)
        #expect(items.files.map(\.name) == ["text.txt"])
        #expect(items.files.first?.size == long.count)
    }

    @Test func aFileThatIsTooLargeIsNamedAndNotCopied() async throws {
        let provider = file("huge", [.pdf], String(repeating: "a", count: Bridge.maxOpenedBytes + 1))
        let file = try #require(try await drop([provider])?.files.first)
        #expect(file.name == "huge.pdf")
        #expect(file.size == Bridge.maxOpenedBytes + 1)
        #expect(file.data == nil)
    }

    @Test func aFileThatCannotBeReadIsNamedBesideTheOthers() async throws {
        let broken = NSItemProvider()
        broken.suggestedName = "scan"
        broken.registerFileRepresentation(for: .pdf, visibility: .all, openInPlace: false) { done in
            done(nil, false, CocoaError(.fileReadUnknown))
            return nil
        }
        let items = try #require(try await drop([file("report", [.pdf], "PDF"), broken]))
        #expect(items.files.map(\.name) == ["report.pdf", "scan.pdf"])
        #expect(items.files.map { $0.data == nil } == [false, true])
        #expect(try await drop([broken]) == nil)
    }

    @Test func nothingLeavesNothingBehind() async throws {
        #expect(try await drop([]) == nil)
        #expect(!ShareInbox(folder: folder).holdsSomething())
    }
}
