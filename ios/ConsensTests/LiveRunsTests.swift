import ConsensKit
import Foundation
import Testing

@testable import Consens

/// A running answer on the Lock Screen, with ActivityKit stood in for.
@Suite struct LiveRunsTests {
    private let run = RunActivity(chat: "chat-1", since: .now)
    private let address = BridgeReply.registered(token: "0a", environment: .development)

    @Test func thePageGetsTheAddressForTheServer() async {
        let screen = LockScreen()
        #expect(await LiveRuns(system: screen).handle(.start(run)) == address)
        #expect(screen.shown.map(\.chat) == ["chat-1"])
    }

    @Test func aPageLoadedAnewKeepsWhatStands() async {
        let screen = LockScreen()
        screen.shown = [LiveDisplay(id: "old", chat: "chat-1", stale: false)]
        #expect(await LiveRuns(system: screen).handle(.start(run)) == address)
        #expect(screen.shown.map(\.id) == ["old"])
    }

    @Test func aStaleOneMakesRoomForTheNextRun() async {
        let screen = LockScreen()
        screen.shown = [LiveDisplay(id: "old", chat: "chat-1", stale: true)]
        #expect(await LiveRuns(system: screen).handle(.start(run)) == address)
        #expect(screen.shown.map(\.id) == ["new"])
    }

    @Test func switchedOffInIOSThereIsNone() async {
        let screen = LockScreen()
        screen.allowed = false
        #expect(await LiveRuns(system: screen).handle(.start(run)) == .refused(.failed))
        screen.allowed = true
        screen.token = nil
        #expect(await LiveRuns(system: screen).handle(.start(run)) == .refused(.failed))
        #expect(screen.shown.isEmpty)
    }

    @Test func theEndOfARunLeavesTheOthers() async {
        let screen = LockScreen()
        screen.shown = [
            LiveDisplay(id: "1", chat: "chat-1", stale: false), LiveDisplay(id: "2", chat: "chat-2", stale: false),
            LiveDisplay(id: "3", chat: "chat-3", stale: true),
        ]
        let live = LiveRuns(system: screen)
        #expect(await live.handle(.end(chat: "chat-1")) == .done())
        #expect(screen.shown.map(\.id) == ["2", "3"])
        live.tidy()
        #expect(screen.shown.map(\.id) == ["2"])
        live.clear()
        #expect(screen.shown.isEmpty)
    }

    /// Signing out ends them too: `unregister` is what the page says then.
    @Test func signingOffClearsThem() async {
        let screen = LockScreen()
        screen.shown = [LiveDisplay(id: "1", chat: "chat-1", stale: false)]
        _ = await Notices(system: PhoneNotices(), live: LiveRuns(system: screen)).handle(.unregister)
        #expect(screen.shown.isEmpty)
    }

    @Test func iOSKnowsThatTheAppHasThem() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "NSSupportsLiveActivities") as? Bool == true)
    }
}

final class LockScreen: LiveSystem {
    var allowed = true
    var shown: [LiveDisplay] = []
    var token: Data? = Data([0x0A])

    func displays() -> [LiveDisplay] { shown }
    func token(of id: String) -> Data? { token }
    func start(_ run: RunActivity) async -> Data? {
        if token != nil { shown.append(LiveDisplay(id: "new", chat: run.chat, stale: false)) }
        return token
    }
    func end(_ ids: [String]) { shown.removeAll { ids.contains($0.id) } }
}
