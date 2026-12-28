import Foundation
import Testing

@testable import ConsensKit

@Suite struct RunsActivityTests {
    private func read(_ json: String) throws -> RunsActivity.ContentState {
        try JSONDecoder().decode(RunsActivity.ContentState.self, from: Data(json.utf8))
    }

    /// iOS drops a message whose `content-state` it cannot decode, silently.
    @Test func readsWhatTheServerSends() throws {
        let one = try read(#"{"working": 1, "chat": "pc_c1_a", "since": 1798000000}"#)
        #expect(one == RunsActivity.ContentState(working: 1, chat: "pc_c1_a", since: 1_798_000_000))
        #expect(one.clock?.lowerBound == Date(timeIntervalSince1970: 1_798_000_000))
        #expect(try read(#"{"waiting": 1, "working": 2, "done": 3}"#).kinds == [.waiting, .working, .done])
        #expect(try read("{}") == RunsActivity.ContentState())
    }

    @Test func whatALaterServerSaysAnewCostsNothing() throws {
        let odd = try read(#"{"working": "two", "done": 1, "paused": 4, "since": "now", "chat": "a/b", "failed": -1}"#)
        #expect(odd == RunsActivity.ContentState(done: 1))
        #expect(try JSONDecoder().decode(RunsActivity.self, from: Data(#"{"key":"k","more":1}"#.utf8)).key == "k")
    }

    @Test func readsTheChatsAndCountsWhatHasNoLine() throws {
        let state = try read(
            #"{"working": 5, "waiting": 1, "chat": "a", "chats": [{"id": "a", "name": "Steuern 👩‍👩‍👧", "state": "waiting"}, {"id": "pc_c1_b", "state": "working"}]}"#
        )
        #expect(
            state.chats == [
                .init(id: "a", name: "Steuern 👩‍👩‍👧", state: .waiting), .init(id: "pc_c1_b", state: .working),
            ])
        #expect(state.more(than: 1) == 5 && state.more(than: 4) == 4)
        #expect(RunsActivity.ContentState(working: 1, chats: [.init(id: "a", state: .working)]).more(than: 4) == 0)
    }

    /// A line it cannot read costs that line alone, and a list it cannot read leaves the numbers.
    @Test func anUnreadableChatCostsNoOther() throws {
        let odd = try read(
            #"{"working": 4, "chats": [{"id": "a/b", "state": "working"}, {"id": "a", "state": "asleep"}, 7, {"state": "done"}, {"id": "b", "name": 3, "state": "working", "new": 1}]}"#
        )
        #expect(odd.chats == [.init(id: "b", state: .working)])
        #expect(odd.more(than: 4) == 3)
        #expect(try read(#"{"working": 2, "chats": "none"}"#) == RunsActivity.ContentState(working: 2))
    }

    @Test func iOSCanKeepItAndReadItAgain() throws {
        let state = RunsActivity.ContentState(
            working: 2, waiting: 1, done: 1, failed: 1, chats: [.init(id: "c", name: "C", state: .waiting)], chat: "c",
            since: 5)
        #expect(try JSONDecoder().decode(RunsActivity.ContentState.self, from: JSONEncoder().encode(state)) == state)
    }

    @Test func whoIsNeededComesFirstAndOnlyWhatRunsHasAClock() {
        let all = RunsActivity.ContentState(working: 1, waiting: 1, done: 1, failed: 1, since: 5)
        #expect(all.kinds == [.waiting, .working, .failed, .done])
        #expect(all.active && all.clock != nil)
        let over = RunsActivity.ContentState(done: 2, since: 5)
        #expect(!over.active && over.clock == nil)
    }

    /// As `KEY_RE` in app/services/live_board.py takes it.
    @Test func makesKeysTheServerTakes() {
        let keys = (0..<50).map { _ in RunsActivity.newKey() }
        #expect(Set(keys).count == 50)
        #expect(keys.allSatisfy { $0.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil })
    }

    @Test func handsTheAddressToTheServer() throws {
        let config = try AppConfig(origin: URL(string: "https://www.consens.io")!)
        let request = try RunsActivity.handover(key: "k", token: "0a", environment: .production, at: config)
        #expect(request.url?.absoluteString == "https://www.consens.io/api/push/live")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let body = try JSONDecoder().decode([String: String].self, from: try #require(request.httpBody))
        #expect(body == ["key": "k", "token": "0a", "environment": "production"])
    }
}
