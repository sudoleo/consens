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
    private var file: StartPageFile { StartPageFile(folder: folder) }

    init() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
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

    @Test func aPageThatLoadsItselfAnewIsTheServers() async throws {
        let server = try await kept("aaaaaaa")
        defer { server.stop() }
        let shell = try started(at: server)
        try await until { shell.phase == .ready }
        publish("bbbbbbb", on: server)
        _ = try? await shell.page.callJavaScript("location.reload()")
        try await until { (try? await build(shell)) == "bbbbbbb" }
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

    private func publish(_ build: String, on server: LocalPages) {
        server.serve(
            "/app",
            """
            <!doctype html><html lang="en"><meta id="appBootstrapConfig" data-app-build="\(build)">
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
