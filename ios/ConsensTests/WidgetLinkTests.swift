import ConsensKit
import Foundation
import Network
import Synchronization
import Testing

@testable import Consens

/// A widget's link that launches the app reaches the shell just after it
/// has started on /app, so two loads follow each other at once. Only a
/// real server shows whether the second one arrives.
@Suite struct WidgetLinkTests {
    @Test func aLinkRightAfterTheStartOpensItsPage() async throws {
        let server = try await LocalPages.start()
        defer { server.stop() }
        let config = try AppConfig(origin: URL(string: "http://127.0.0.1:\(server.port)")!)
        let shell = try Shell(
            config: config,
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            store: Preferences(), widgetCredentials: Credentials())
        shell.start()
        shell.follow(try #require(URL(string: "consens://admin")))
        // The cover lifts once the page has committed and Shell.coverLimit
        // has passed, as for a page outside a window, which paints nothing.
        try await until { shell.phase != .covered }
        #expect(shell.phase == .ready)
        #expect(shell.page.url == config.origin.appending(path: "admin"))
        #expect(server.paths.contains("/admin"))
    }

    @Test func tryAgainOpensTheChatThatCouldNotLoad() async throws {
        let server = try await LocalPages.start(answering: 503)
        defer { server.stop() }
        let config = try AppConfig(origin: URL(string: "http://127.0.0.1:\(server.port)")!)
        let shell = try Shell(
            config: config,
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            store: Preferences(), widgetCredentials: Credentials())
        shell.start()
        shell.enter(.chat("b_agent_1"))
        try await until { shell.phase == .unavailable }
        server.answer(200)
        shell.retry()
        try await until { shell.phase == .ready }
        #expect(shell.page.url == Entrance.chat("b_agent_1").address(at: config))
    }
}

/// Every request gets a small page; the paths asked for are kept.
nonisolated final class LocalPages: Sendable {
    private let listener: NWListener
    private let asked = Mutex<[String]>([])
    private let status: Mutex<Int>
    /// What a path answers in place of the plain page, with its headers.
    private let own = Mutex<[String: (head: String, body: String)]>([:])

    private let check = Mutex<String?>(nil)
    var checkRequest: String? { check.withLock { $0 } }

    var port: UInt16 { listener.port?.rawValue ?? 0 }
    var paths: [String] { asked.withLock { $0 } }

    private init(listener: NWListener, status: Int) {
        self.listener = listener
        self.status = Mutex(status)
    }

    func answer(_ next: Int) { status.withLock { $0 = next } }
    func serve(_ path: String, _ body: String, head: String) { own.withLock { $0[path] = (head, body) } }
    func drop(_ path: String) { own.withLock { $0[path] = nil } }

    static func start(answering status: Int = 200) async throws -> LocalPages {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let pages = LocalPages(listener: try NWListener(using: parameters), status: status)
        pages.listener.newConnectionHandler = { [pages] connection in pages.answer(connection) }
        await withCheckedContinuation { (listening: CheckedContinuation<Void, Never>) in
            let waiting = Mutex<CheckedContinuation<Void, Never>?>(listening)
            pages.listener.stateUpdateHandler = { state in
                guard case .ready = state else { return }
                waiting.withLock { $0.take() }?.resume()
            }
            pages.listener.start(queue: .global())
        }
        return pages
    }

    func stop() {
        listener.cancel()
    }

    private func answer(_ connection: NWConnection) {
        connection.start(queue: .global())
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
            guard let data, let request = String(data: data, encoding: .utf8) else { return connection.cancel() }
            let path = request.split(separator: " ").dropFirst().first.map(String.init) ?? ""
            if path == "/check" { self.check.withLock { $0 = request } }
            self.asked.withLock { $0.append(path) }
            let own = self.own.withLock { $0[path] }
            let body = own?.body ?? "<!doctype html><p>\(path)</p>"
            // A file of the page that nobody serves is one an old page asks for.
            let status = own == nil && path.hasPrefix("/static/") ? 404 : self.status.withLock { $0 }
            let response =
                "HTTP/1.1 \(status) Answer\r\n\(own?.head ?? "Content-Type: text/html; charset=utf-8")\r\n"
                + "Content-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n" + body
            connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }
}
