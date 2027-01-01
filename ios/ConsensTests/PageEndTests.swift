import ConsensKit
import Foundation
import SwiftUI
import Testing
import UIKit
import WebKit

@testable import Consens

/// iOS ends the page's process under memory pressure, with a signal the
/// process cannot answer. In the simulator the test can send the same one.
/// WebKit's own private method only asks: a page with a script under way may
/// live on, and nobody hears of an end that never came.
@MainActor @Suite(.serialized) struct PageEndTests {
    @Test func theChatComesBackWithoutTellingTheServerWhichOne() async throws {
        let (shell, server, window) = try await opened()
        defer { close(server, window) }
        try await name("chat-1", in: shell)
        try end(in: window)
        try await until { server.paths.count == 2 && !shell.page.isLoading }
        #expect(shell.page.url?.fragment() == "chat=chat-1")
        #expect(server.paths == ["/app", "/app"])
    }

    /// iOS ends it again in the background, before the page said what it shows.
    @Test func theChatSurvivesASecondEndWhileItLoads() async throws {
        let (shell, server, window) = try await opened()
        defer { close(server, window) }
        try await name("chat-1", in: shell)
        try end(in: window)
        try await until { server.paths.count == 2 && !shell.page.isLoading }
        try end(in: window)
        try await until { server.paths.count == 3 && !shell.page.isLoading }
        #expect(shell.page.url?.fragment() == "chat=chat-1")
    }

    /// The new chat somebody went to since is not the chat the app opened.
    @Test func theStartComesBackAsTheStart() async throws {
        let (shell, server, window) = try await opened()
        defer { close(server, window) }
        try await name("chat-1", in: shell)
        try end(in: window)
        try await until { shell.chat.controls == nil && server.paths.count == 2 && !shell.page.isLoading }
        try await name("", in: shell)
        try end(in: window)
        try await until { server.paths.count == 3 && !shell.page.isLoading }
        #expect(shell.page.url == shell.config.home)
    }

    /// iOS ends the whole app in the background, and somebody comes back to it.
    @Test(arguments: [("chat-1", nil, "chat=chat-1"), ("", nil, nil), ("chat-1", Entrance.newChat, nil)])
    func theAppOpensOnTheChatItWasLeftIn(chat: String, by way: Entrance?, fragment: String?) async throws {
        let store = Preferences()
        let (shell, server, window) = try await opened(store)
        try await until { shell.phase == .ready }
        try await name(chat, in: shell)
        shell.leftForeground()
        close(server, window)
        let again = try self.shell(at: server, store)
        again.start()
        if let way { again.enter(way) }
        #expect(again.start == nil && again.address.fragment() == fragment)
    }

    @Test func aPageThatNeverStandsIsNotLoadedForEver() async throws {
        let (shell, server, window) = try await opened()
        defer { close(server, window) }
        try await name("too-much", in: shell)
        while !shell.phase.failed, server.paths.count < 12 {
            let loads = server.paths.count
            try end(in: window)
            try await until { shell.phase.failed || (server.paths.count > loads && !shell.page.isLoading) }
        }
        #expect(shell.phase == .unavailable)
        #expect(server.paths.count == 1 + Shell.endLimit)
        // Not into the same chat again.
        shell.retry()
        try await until { shell.phase == .ready }
        #expect(shell.page.url == shell.config.home)
    }

    @Test func anUnavailablePageIsTriedAgainWhenTheAppComesBack() async throws {
        let server = try await LocalPages.start(answering: 503)
        defer { server.stop() }
        let shell = try shell(at: server)
        shell.start()
        try await until { shell.phase == .unavailable }
        server.answer(200)
        shell.cameToFront()
        try await until { shell.phase == .ready }
    }

    /// iOS may take a scene away and build it anew while the app lives on.
    @Test func aShellNobodyShowsLetsItsPageGo() async throws {
        let server = try await LocalPages.start()
        defer { server.stop() }
        weak var left: Shell?
        weak var page: WebPage?
        do {
            let shell = try shell(at: server)
            shell.start()
            try await until { !shell.page.isLoading && shell.page.url != nil }
            left = shell
            page = shell.page
        }
        try await until { left == nil && page == nil }
    }

    private func shell(at server: LocalPages, _ store: Preferences = Preferences()) throws -> Shell {
        try Shell(
            config: AppConfig(origin: URL(string: "http://127.0.0.1:\(server.port)")!),
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            store: store, widgetCredentials: Credentials())
    }

    private func opened(_ store: Preferences = Preferences()) async throws -> (Shell, LocalPages, UIWindow) {
        let server = try await LocalPages.start()
        let shell = try shell(at: server, store)
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(
            rootView: ShellView(shell: shell, chat: shell.chat, start: nil, appearance: nil))
        window.makeKeyAndVisible()
        shell.start()
        // The app forgets these once it has heard of the new document. What a
        // test names before that would go with them.
        try await name("before", in: shell)
        try await until { shell.chat.controls == nil && server.paths.count == 1 && !shell.page.isLoading }
        return (shell, server, window)
    }

    private func close(_ server: LocalPages, _ window: UIWindow) {
        server.stop()
        window.isHidden = true
    }

    private func name(_ chat: String, in shell: Shell) async throws {
        let json = """
            {"channel":"c","revision":0,"focus":0,"surface":"thread","language":"de","text":"","placeholder":"",
             "title":"","model":"A","chat":"\(chat)","newChat":true,"editable":true,"attach":false,"dictate":false,
             "guest":false,"submit":"disabled"}
            """
        shell.chat.accept(try JSONDecoder().decode(ChatControls.self, from: Data(json.utf8)))
    }

    private func end(in window: UIWindow) throws {
        var queue: [UIView] = [window]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            queue.append(contentsOf: view.subviews)
            guard let web = view as? WKWebView else { continue }
            let key = "_webProcessIdentifier"
            try #require(web.responds(to: Selector((key))))
            let process = try #require(web.value(forKey: key) as? pid_t)
            try #require(process > 0)
            try #require(kill(process, SIGKILL) == 0)
            return
        }
        Issue.record("no web view")
    }
}
