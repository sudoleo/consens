import Foundation
import Testing

@testable import ConsensKit

@Suite struct StartPageTests {
    private let home = URL(string: "https://www.consens.io/app")!
    private let html = """
        <!DOCTYPE html><html lang="de"><meta id="appBootstrapConfig" data-app-build="7368e00">
        <script src="/i18n/de.f8e83dd48a51.js"></script><script src="/static/dist/head.8c7ebfa33e6c.js"></script>
        <link rel="preload" href="/static/fonts/Inter.46c8bad697dd.woff2"><link href="/static/dist/app.9bbfe8b0d1a4.css">
        <script src="/static/vendor/marked.min.js?v=e62defc5c5a8"></script>
        <script src="/static/dist/head.8c7ebfa33e6c.js"></script><script src="https://cloud.umami.is/script.js"></script>
        <link href="/static/favicon.svg?v=3a5a92d6d225"></html>
        """
    private let headers = [
        "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'self'",
        "Content-Encoding": "gzip", "Content-Length": "44127", "Set-Cookie": "a=b", "Referrer-Policy": "no-referrer",
    ]

    private func page(
        _ html: String? = nil, status: Int = 200, url: URL? = nil, without header: String = "", now: Date = .now
    ) -> StartPage? {
        let response = HTTPURLResponse(
            url: url ?? home, statusCode: status, httpVersion: nil, headerFields: headers.filter { $0.key != header })!
        return StartPage(
            body: Data((html ?? self.html).utf8), response: response, home: home, languages: ["de-DE"], now: now)
    }

    @Test func itAnswersAsTheServerDid() throws {
        let kept = try #require(page())
        #expect(kept.build == "7368e00" && kept.language == "de")
        let chat = URL(string: "https://www.consens.io/app#chat=1")!
        let answer = try #require(kept.response(for: chat) as? HTTPURLResponse)
        #expect(answer.url == chat && answer.statusCode == 200 && answer.mimeType == "text/html")
        #expect(answer.value(forHTTPHeaderField: "Content-Security-Policy") == "default-src 'self'")
        #expect(answer.value(forHTTPHeaderField: "Referrer-Policy") == "no-referrer")
        #expect(kept.headers.keys.allSatisfy { !["Content-Encoding", "Content-Length", "Set-Cookie"].contains($0) })
    }

    @Test func onlyTheAppsOwnPageIsKept() {
        #expect(page(status: 503) == nil)
        #expect(page(url: URL(string: "https://www.consens.io/")) == nil)
        #expect(page(without: "Content-Security-Policy") == nil)
        #expect(page("<html lang=\"en\">Log in to the hotel's Wi-Fi") == nil)
        #expect(page(html + String(repeating: " ", count: StartPage.largest)) == nil)
    }

    @Test func itStandsForThreeDaysAtItsAddressInItsLanguage() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let kept = try #require(page(now: now))
        #expect(kept.stands(at: home, languages: ["de-DE"], now: now + StartPage.lifetime - 1))
        #expect(!kept.stands(at: home, languages: ["de-DE"], now: now + StartPage.lifetime))
        #expect(!kept.stands(at: home, languages: ["de-DE"], now: now - 60))
        #expect(!kept.stands(at: home, languages: ["en-US"], now: now))
        #expect(!kept.stands(at: URL(string: "http://localhost/app")!, languages: ["de-DE"], now: now))
    }

    @Test func itNamesTheFilesItStartsWithOnce() throws {
        #expect(
            try #require(page()).assets == [
                "/i18n/de.f8e83dd48a51.js", "/static/dist/head.8c7ebfa33e6c.js",
                "/static/fonts/Inter.46c8bad697dd.woff2", "/static/dist/app.9bbfe8b0d1a4.css",
                "/static/vendor/marked.min.js?v=e62defc5c5a8",
            ])
    }

    @Test func aFileThatIsNoPageIsNone() throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = StartPageFile(folder: folder)
        #expect(file.load() == nil)
        let kept = try #require(page())
        file.save(kept)
        #expect(file.load() == kept)
        try Data("half".utf8).write(to: file.file)
        #expect(file.load() == nil)
        file.remove()
        #expect(!FileManager.default.fileExists(atPath: file.file.path()))
    }
}
