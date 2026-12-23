import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import ConsensKit

@Suite struct ShareInboxTests {
    private let folder = FileManager.default.temporaryDirectory.appending(path: "inbox-\(UUID().uuidString)")
    private var inbox: ShareInbox { ShareInbox(folder: folder) }
    private let now = Date(timeIntervalSince1970: 1_798_000_000)

    @discardableResult
    private func put(_ text: String, at date: Date) throws -> URL {
        let place = try inbox.begin(now: date)
        try inbox.finish(ShareDrop(text: text, files: []), in: place)
        return place
    }

    @Test func aDropIsOfferedOnceItIsWholeAndUntilItWasTaken() throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let place = try inbox.begin(now: now)
        try Data("PDF".utf8).write(to: place.appending(path: "0.pdf"))
        #expect(!inbox.holdsSomething(now: now))
        #expect(inbox.next(now: now) == nil)
        try inbox.finish(
            ShareDrop(
                text: "https://example.org/",
                files: [
                    .init(name: "report.pdf", mime: "application/pdf", size: 3, copy: "0.pdf"),
                    .init(name: "film.mov", mime: "video/quicktime", size: 900, copy: nil),
                ]), in: place)
        #expect(inbox.holdsSomething(now: now))
        let items = try #require(inbox.next(now: now))
        #expect(items.text == "https://example.org/")
        #expect(
            items.files == [
                PickedFile(name: "report.pdf", mime: "application/pdf", size: 3, data: "UERG"),
                PickedFile(name: "film.mov", mime: "video/quicktime", size: 900, data: nil),
            ])
        // The page may go away before it has said that it has them.
        #expect(inbox.next(now: now) == items)
        inbox.remove(items.id)
        #expect(inbox.next(now: now) == nil)
        #expect(!FileManager.default.fileExists(atPath: place.path))
    }

    @Test func severalDropsComeInTheirOrder() throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        try put("second", at: now)
        try put("first", at: now - 60)
        let first = try #require(inbox.next(now: now))
        #expect(first.text == "first")
        inbox.remove("../" + first.id)
        #expect(inbox.next(now: now) == first)
        inbox.remove(first.id)
        #expect(inbox.next(now: now)?.text == "second")
        inbox.clear()
        #expect(!inbox.holdsSomething(now: now))
    }

    @Test func nothingWaitsLongerThanAnHour() throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let old = try put("old", at: now)
        let half = try inbox.begin(now: now)
        #expect(inbox.holdsSomething(now: now + ShareInbox.lifetime - 1))
        // The next share clears up as well as the app does.
        _ = try inbox.begin(now: now + ShareInbox.lifetime + 1)
        #expect(!FileManager.default.fileExists(atPath: old.path))
        #expect(!FileManager.default.fileExists(atPath: half.path))
        // Set back by a day, the clock would otherwise keep it for a day more.
        try put("ahead", at: now)
        #expect(inbox.next(now: now - 86400) == nil)
    }

    @Test func aPhotoInTheIPhonesOwnFormatBecomesASmallerJpeg() throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let place = try inbox.begin(now: now)
        let photo = place.appending(path: "0.heic")
        try #require(Self.write(width: 6000, height: 4000, type: .heic, to: photo))
        try inbox.finish(
            ShareDrop(
                text: nil, files: [.init(name: "IMG_1.HEIC", mime: "image/heic", size: 70_000_000, copy: "0.heic")]),
            in: place)
        let file = try #require(inbox.next(now: now)?.files.first)
        #expect(file.name == "IMG_1.jpeg")
        #expect(file.mime == "image/jpeg")
        let data = try #require(file.data.flatMap { Data(base64Encoded: $0) })
        #expect(data.count == file.size)
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        #expect(image.width == Photo.edge)
    }

    @Test func whatTwoNamesSayStandsThereOnce() throws {
        let page = try #require(URL(string: "https://example.org/a"))
        #expect(ShareDrop.joined(texts: [], links: [page]) == "https://example.org/a")
        #expect(
            ShareDrop.joined(texts: ["Read this https://example.org/a "], links: [page])
                == "Read this https://example.org/a")
        #expect(ShareDrop.joined(texts: ["Quote", "Quote"], links: [page]) == "Quote\n\nhttps://example.org/a")
        #expect(ShareDrop.joined(texts: [" \n"], links: []) == nil)
        let open = try #require(URL(string: "https://m.example.org/a?from=mail"))
        #expect(ShareDrop.joined(texts: [], links: [page, open]) == "https://example.org/a")
        for other in ["https://example.org/a?id=2", "https://example.com/a?id=1"] {
            let links = try ["https://example.org/a?id=1", other].map { try #require(URL(string: $0)) }
            #expect(ShareDrop.joined(texts: [], links: links) == "https://example.org/a?id=1\n\n" + other)
        }
        let homes = try ["https://example.org/", "https://example.com/"].map { try #require(URL(string: $0)) }
        #expect(ShareDrop.joined(texts: [], links: homes) == "https://example.org/\n\nhttps://example.com/")
        #expect(ShareDrop.joined(texts: [], links: [page], files: ["a"]) == nil)
    }

    @Test func theLinkOpensThisAppAlone() throws {
        let link = try #require(ShareLink.url(extensionBundle: "io.consens.app.share"))
        #expect(link.absoluteString == "io.consens.app.share://open")
        #expect(ShareLink.opens(link, bundle: "io.consens.app"))
        #expect(!ShareLink.opens(link, bundle: "io.consens.app.second"))
        #expect(!ShareLink.opens(AppLink.admin, bundle: "io.consens.app"))
        let config = try AppConfig(origin: URL(string: "https://www.consens.io")!)
        #expect(AppLink.page(for: link, at: config) == nil)
    }

    private static func write(width: Int, height: Int, type: UTType, to url: URL) -> Bool {
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        guard let image = context?.makeImage(),
            let target = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil)
        else { return false }
        CGImageDestinationAddImage(target, image, nil)
        return CGImageDestinationFinalize(target)
    }
}
