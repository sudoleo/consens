import ConsensKit
import Foundation
import Testing
import UserNotifications

@testable import Consens

/// Notifications while the app is closed, with iOS stood in for.
@Suite struct NoticesTests {
    @Test func iOSIsAskedOnlyWhenThePageSaysSo() async {
        let phone = PhoneNotices()
        let notices = Notices(system: phone)
        #expect(await notices.handle(.status) == .push(.undecided, registered: false))
        // Without the permission there is no address, and no question either.
        #expect(await notices.handle(.register) == .refused(.failed))
        #expect(phone.asked == 0)
        #expect(await notices.handle(.ask) == .push(.granted, registered: false))
        #expect(phone.asked == 1)
    }

    @Test func thePageGetsApplesAddress() async {
        let phone = PhoneNotices(allowed: .granted)
        let notices = Notices(system: phone)
        phone.answer = { notices.arrived(Data([0x0A, 0x1B, 0xFF])) }
        // The simulator only ever has the development side.
        #expect(await notices.handle(.register) == .registered(token: "0a1bff", environment: .development))
        phone.answer = { notices.arrived(nil) }
        #expect(await notices.handle(.register) == .refused(.failed))
    }

    @Test func withoutAnAnswerFromAppleItGivesUp() async {
        let notices = Notices(system: PhoneNotices(allowed: .granted), limit: .milliseconds(20))
        #expect(await notices.handle(.register) == .refused(.failed))
        // Too late: nobody waits any more.
        notices.arrived(Data([1]))
    }

    @Test func signingOffClearsTheLockScreen() async {
        let phone = PhoneNotices(allowed: .granted)
        phone.shown = [("1", "a"), ("2", "b")]
        phone.registered = true
        #expect(await Notices(system: phone).handle(.unregister) == .push(.granted, registered: false))
        #expect(!phone.registered && phone.shown.isEmpty)
    }

    @Test func aChatOnScreenTakesItsNotificationAway() async throws {
        let phone = PhoneNotices(allowed: .granted)
        phone.shown = [("1", "chat-1"), ("2", "other"), ("3", "chat-1")]
        Notices(system: phone).seen("chat-1")
        let deadline = ContinuousClock.now + .seconds(5)
        while phone.shown.count > 1, .now < deadline { try await Task.sleep(for: .milliseconds(5)) }
        #expect(phone.shown.map(\.id) == ["2"])
    }

    /// Else the tap that launches the app is lost.
    @Test func theAppHearsOfTaps() {
        #expect(UNUserNotificationCenter.current().delegate is AppDelegate)
    }

    @Test func aTapWhileThePageLoadsOpensItOnTheChat() async throws {
        let shell = try await BridgeIntegrationTests().page()
        #expect(shell.phase == .covered)
        shell.enter(.chat("chat-1"))
        #expect(shell.start == nil)
        let deadline = ContinuousClock.now + .seconds(5)
        while shell.page.url?.fragment() != "chat=chat-1", .now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(shell.page.url?.fragment() == "chat=chat-1")
    }
}

final class PhoneNotices: NoticeSystem {
    var registered = false
    var asked = 0
    var shown: [(id: String, chat: String)] = []
    var answer: () -> Void = {}
    private var allowed: PushPermission

    init(allowed: PushPermission = .undecided) { self.allowed = allowed }

    func permission() async -> PushPermission { allowed }
    func ask() async {
        asked += 1
        allowed = .granted
    }
    func register() {
        registered = true
        answer()
    }
    func unregister() { registered = false }
    func delivered() async -> [(id: String, chat: String)] { shown }
    func remove(_ ids: [String]) { shown.removeAll { ids.contains($0.id) } }
    func removeAll() { shown = [] }
}
