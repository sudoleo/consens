import ConsensKit
import Foundation
import Testing
import WebKit

@testable import Consens

/// A start from the page the app holds (StartPages): it shows without asking
/// the server, the server's newer one is there the next time, and one that
/// cannot run gives way at once.
@MainActor @Suite(.serialized) struct StartPagesTests {
    private let folder = URL.temporaryDirectory.appending(path: "start-pages-\(UUID().uuidString)")
    // A simulator can reuse the same local port while WebKit still holds
    // immutable files from another run. Only visits in this test share URLs.
    private let settings = "/static/dist/later-settings-\(UUID().uuidString)"
    private var file: StartPageFile { StartPageFile(folder: folder) }

    init() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    @Test func aLaterGroupIsThereEvenWhenTheServerHasRemovedIt() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        #expect(server.paths.contains("\(settings).aaaaaaa.js"))
        publish("bbbbbbb", on: server)
        let shell = try started(at: server)
        try await until { shell.phase == .ready && file.load()?.build == "bbbbbbb" }
        let url = "\(settings).bbbbbbb.js"
        #expect(server.paths.contains(url))
        server.drop(url)
        publish("ccccccc", on: server)
        let next = try started(at: server)
        try await until { next.phase == .ready }
        #expect(try await build(next) == "bbbbbbb")
        let loaded = try await next.page.callJavaScript(
            """
            return await new Promise(resolve => {
                const script = document.createElement('script');
                script.src = url;
                script.onload = () => resolve(window.settings);
                script.onerror = () => resolve("missing");
                document.head.append(script);
            });
            """, arguments: ["url": url])
        #expect(loaded as? String == "bbbbbbb")
    }

    @Test func onlyALaterSheetHasLeftTheCacheAndTheServer() async throws {
        let server = try await LocalPages.start()
        defer { server.stop() }
        publish("aaaaaaa", on: server, cache: "no-store")
        let first = try started(at: server)
        try await until { file.load()?.build == "aaaaaaa" && first.phase == .ready }
        let sheet = "\(settings).aaaaaaa.css"
        server.drop(sheet)
        publish("bbbbbbb", on: server)
        let shell = try started(at: server)
        try await until { shell.phase == .ready }
        #expect(try await build(shell) == "bbbbbbb")
        #expect(server.paths.filter { $0 == sheet }.count == 1)
    }

    @Test func aKeptPageUsesTheCurrentCookiesStorageAndOrigin() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        let first = try started(at: server)
        try await until { first.phase == .ready }
        _ = try await first.page.callJavaScript(
            """
            document.cookie = 'reviewSession=second; path=/';
            localStorage.setItem("reviewTheme", "dark");
            """)
        let shell = try started(at: server)
        try await until { shell.phase == .ready }
        let theme =
            try await shell.page.callJavaScript(
                """
                await fetch("/check", { method: "POST" });
                document.cookie = 'reviewSession=; Max-Age=0; path=/';
                return localStorage.getItem("reviewTheme");
                """) as? String
        #expect(theme == "dark")
        let request = try #require(server.checkRequest)
        #expect(request.contains("reviewSession=second"))
        #expect(request.contains("Origin: \(origin(server))\r\n"))
        #expect(request.contains("Referer: \(origin(server))/app\r\n"))
        #expect(
            try await shell.page.callJavaScript("return !document.cookie.includes('reviewSession=')") as? Bool == true)
    }

    @Test func aLanguageChangeSurvivesClosingBeforeTheNextRefresh() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        let first = try started(at: server)
        try await until { first.phase == .ready }
        _ = try await first.page.callJavaScript("document.cookie = 'consens_lang=de; path=/'")
        publish("bbbbbbb", on: server)
        let shell = try started(at: server)
        try await until { shell.phase == .ready }
        #expect(try await build(shell) == "bbbbbbb")
        _ = try await shell.page.callJavaScript("document.cookie = 'consens_lang=; Max-Age=0; path=/'")
    }

    @Test func aMissingGroupAndAnUnavailableServerAllowRetry() async throws {
        let server = try await LocalPages.start()
        defer { server.stop() }
        publish("aaaaaaa", on: server, cache: "no-store")
        let first = try started(at: server)
        try await until { file.load()?.build == "aaaaaaa" && first.phase == .ready }
        server.answer(503)
        let shell = try started(at: server)
        try await until { shell.phase != .covered }
        try #require(shell.phase == .unavailable)
        #expect(file.load() == nil)
        server.answer(200)
        publish("bbbbbbb", on: server)
        shell.retry()
        try await until { shell.phase == .ready }
        #expect(try await build(shell) == "bbbbbbb")
    }

    @Test func theNextStartShowsTheLastPageAndFetchesTheNewOneBehindIt() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        publish("bbbbbbb", on: server)
        let shell = try started(at: server)
        try await until { shell.phase == .ready }
        #expect(try await build(shell) == "aaaaaaa")
        #expect(shell.page.url == shell.config.home)
        // Kept only once WebKit has the new page's file as well.
        try await until { file.load()?.build == "bbbbbbb" }
        #expect(server.paths.contains("/static/bbbbbbb.js"))
        let next = try started(at: server)
        try await until { next.phase == .ready }
        #expect(try await build(next) == "bbbbbbb")
    }

    @Test func theAppUpdateReloadsTheChatWithoutAddingHistory() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        let shell = try shell(at: server)
        shell.start()
        shell.enter(.chat("chat-1"))
        try await until { shell.phase == .ready }
        let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        let update = try String(contentsOf: root.appending(path: "static/js/app-update.js"), encoding: .utf8)
        publish("bbbbbbb", on: server)
        server.serve("/api/build", #"{"build":"bbbbbbb"}"#, head: "Content-Type: application/json")
        _ = try? await shell.page.callJavaScript(
            """
            sessionStorage.setItem("before", history.length);
            document.body.classList.add("is-hero");
            window.App = {runRegistry: {activeCount: () => 0}};
            Object.defineProperty(document, 'hidden', {value: true, configurable: true});
            \(update)
            await App.appUpdate.check();
            """)
        try await until { (try? await build(shell)) == "bbbbbbb" }
        #expect(shell.page.url?.fragment() == "chat=chat-1")
        #expect(
            try await shell.page.callJavaScript("return +sessionStorage.before === history.length") as? Bool == true)
        _ = try await shell.page.callJavaScript("history.pushState(null, '', '#chat=next')")
        try await until { shell.page.url?.fragment() == "chat=next" }
        _ = try await shell.page.callJavaScript("history.back()")
        try await until { shell.page.url?.fragment() == "chat=chat-1" }
    }

    @Test func aFileThatIsGoneBringsTheServersPage() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        publish("bbbbbbb", on: server)
        server.drop("/static/aaaaaaa.js")
        let shell = try started(at: server)
        try await until { shell.phase == .ready }
        #expect(try await build(shell) == "bbbbbbb")
    }

    @Test func aNewPageWhoseFilesDoNotComeDoesNotReplaceTheKeptOne() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        publish("bbbbbbb", on: server)
        server.drop("/static/bbbbbbb.js")
        let shell = try started(at: server)
        try await until { shell.phase == .ready && server.paths.contains("/static/bbbbbbb.js") }
        try await Task.sleep(for: .milliseconds(200))
        #expect(file.load()?.build == "aaaaaaa")
    }

    @Test func theKeptPageKeepsItsSecurityPolicyAndItsChat() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        let shell = try shell(at: server)
        shell.start()
        shell.enter(.chat("chat-1"))
        try await until { shell.phase == .ready }
        #expect(shell.page.url?.fragment() == "chat=chat-1")
        #expect(try await shell.page.callJavaScript("return window.loose === undefined") as? Bool == true)
        #expect(try await shell.page.callJavaScript("return location.origin") as? String == origin(server))
    }

    /// A first start against the server, until its page is kept.
    private func kept(_ build: String) async throws -> LocalPages {
        let server = try await LocalPages.start()
        publish(build, on: server)
        let shell = try started(at: server)
        try await until { file.load()?.build == build && shell.phase == .ready }
        return server
    }

    private func publish(_ build: String, on server: LocalPages, cache: String = "public, max-age=31536000, immutable")
    {
        let script = "\(settings).\(build).js"
        let sheet = "\(settings).\(build).css"
        server.serve(
            script, "window.settings = '\(build)'",
            head: "Content-Type: text/javascript\r\nCache-Control: public, max-age=31536000, immutable")
        server.serve(sheet, "body {}", head: "Content-Type: text/css\r\nCache-Control: \(cache)")
        server.serve(
            "/app",
            """
            <!doctype html><html lang="en"><meta id="appBootstrapConfig" data-app-build="\(build)">
            <meta id="laterGroups" data-groups="[{&#34;scripts&#34;:[&#34;\(script)&#34;],&#34;styles&#34;:[&#34;\(sheet)&#34;]}]">
            <select id="languageSelect"><option value="auto" selected>Auto</option></select>
            <script>window.loose = true</script><script src="/static/\(build).js"></script></html>
            """,
            head: "Content-Type: text/html; charset=utf-8\r\nContent-Security-Policy: default-src 'self'")
        server.serve(
            "/static/\(build).js", "webkit.messageHandlers.consens.postMessage({v: 1, type: 'ready', payload: {}})",
            head: "Content-Type: text/javascript\r\nCache-Control: no-store")
    }

    private func origin(_ server: LocalPages) -> String { "http://127.0.0.1:\(server.port)" }

    private func shell(at server: LocalPages) throws -> Shell {
        try Shell(
            config: AppConfig(origin: URL(string: origin(server))!),
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            store: Preferences(), widgetCredentials: Credentials(), pages: file)
    }

    private func started(at server: LocalPages) throws -> Shell {
        let shell = try shell(at: server)
        shell.start()
        return shell
    }

    private func build(_ shell: Shell) async throws -> String? {
        try await shell.page.callJavaScript("return document.querySelector('meta').dataset.appBuild") as? String
    }
}
