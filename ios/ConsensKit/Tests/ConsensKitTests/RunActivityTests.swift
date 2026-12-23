import Foundation
import Testing

@testable import ConsensKit

@Suite struct RunActivityTests {
    /// iOS drops a message whose `content-state` it cannot decode, silently.
    @Test func readsWhatTheServerSends() throws {
        for (said, state) in [("working", RunActivity.State.working), ("waiting", .waiting)] {
            let content = Data("{\"state\":\"\(said)\"}".utf8)
            #expect(try JSONDecoder().decode(RunActivity.ContentState.self, from: content).state == state)
        }
    }

    @Test func itsLinkNamesTheChatAndNoPage() throws {
        let link = try #require(AppLink.chat("chat_1-A"))
        #expect(AppLink.chat(in: link) == "chat_1-A")
        #expect(AppLink.chat("a/b") == nil)
        let config = try AppConfig(origin: URL(string: "https://www.consens.io")!)
        #expect(AppLink.page(for: link, at: config) == nil)
        for other in [
            "consens://admin", "consens://chat", "consens://chat/", "consens://chat/a/b", "consens://chat/a?b=c",
            "https://chat/a", "consens://user@chat/a",
        ] {
            #expect(AppLink.chat(in: try #require(URL(string: other))) == nil, "\(other)")
        }
    }
}
