import Foundation
import Testing

@testable import ConsensKit

/// The fixture is shared with tests/js/native-entry.test.mjs: what the page
/// reads there is what the app sends from here.
@Suite struct EntranceTests {
    private let config = try! AppConfig(origin: URL(string: "https://www.consens.io")!)
    private let report = PickedFile(name: "report.pdf", mime: "application/pdf", size: 3, data: "UERG")

    @Test func tellsThePageWhatTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("entrance") as? [String: Any])
        #expect(Entrance.eventName == fixture["event"] as? String)
        for (key, entrance) in [
            "ask": Entrance.ask("Is the moon landing real?"), "history": .tab(.history), "files": .files([report]),
            "shared": .shared, "chat": .chat("chat_1-A"),
        ] {
            #expect(entrance.detail as NSDictionary? == fixture[key] as? NSDictionary)
        }
    }

    @Test func theIconsMenuOpensItsThreePlacesOnly() {
        #expect(Entrance(shortcut: "new") == .newChat)
        #expect(Entrance(shortcut: "history") == .tab(.history))
        #expect(Entrance(shortcut: "watches") == .tab(.watches))
        #expect(Entrance(shortcut: "admin") == nil)
    }

    @Test func aPageThatDoesNotFollowIsLoadedInstead() throws {
        #expect(Entrance.newChat.address(at: config) == config.home)
        #expect(Entrance.tab(.watches).address(at: config)?.absoluteString == "https://www.consens.io/app/watches")
        #expect(Entrance.files([report]).address(at: config) == nil)
        #expect(Entrance.shared.address(at: config) == nil)
        #expect(Entrance.chat("a_1-B").address(at: config)?.absoluteString == "https://www.consens.io/app#chat=a_1-B")
        let asked = try #require(Entrance.ask("1 + 1 & #2? Ü").address(at: config))
        #expect(asked.absoluteString == "https://www.consens.io/app#q=1%20%2B%201%20%26%20%232%3F%20%C3%9C")
        #expect(HostPolicy(config: config).target(for: asked, mainFrame: true) == .shell)
    }

    @Test func filesGatherWhileThePageIsOnItsWay() {
        #expect(Entrance.files([report]).following(.files([report])) == .files([report, report]))
        #expect(Entrance.newChat.following(.files([report])) == .newChat)
        #expect(Entrance.ask("a").following(nil) == .ask("a"))
    }
}
