import Foundation
import Testing

@testable import Consens

@Suite struct LaunchDictationTests {
    @Test func aNewBlankChatCanAuthorizeOneCaptureOnANewLaunch() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let start = ContinuousClock.now
        func phone() -> LaunchDictation {
            let launch = LaunchDictation(origin: URL(string: "https://consens.io")!, defaults: defaults, now: start)
            launch.documentCommitted()
            return launch
        }
        let settings = phone()
        #expect(!settings.enabled(for: "anna"))
        #expect(!settings.begin(for: "anna", ready: true, now: start))
        settings.set(true, for: "anna")
        #expect(!settings.begin(for: "anna", ready: true, now: start))
        let launch = phone()
        #expect(!launch.enabled(for: "sam"))
        #expect(!launch.takeGrant(now: start))
        let fresh = phone()
        #expect(fresh.begin(for: "anna", ready: true, now: start))
        #expect(fresh.takeGrant(now: start + .milliseconds(50)))
        #expect(!fresh.takeGrant(now: start + .milliseconds(100)))
        #expect(!fresh.begin(for: "anna", ready: true, now: start))
        let otherOrigin = LaunchDictation(origin: URL(string: "http://localhost")!, defaults: defaults)
        #expect(!otherOrigin.enabled(for: "anna"))
        #expect(!phone().begin(for: "sam", ready: true, now: start))
        settings.set(false, for: "sam")
        #expect(phone().enabled(for: "anna"))
        settings.set(false, for: "anna")
        #expect(!phone().enabled(for: "anna"))
    }

    @Test func reloadLateLoginAndLeavingTheAppCloseTheOpportunity() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let origin = URL(string: "https://consens.io")!
        let start = ContinuousClock.now
        LaunchDictation(origin: origin, defaults: defaults).set(true, for: "me")
        func phone() -> LaunchDictation {
            let launch = LaunchDictation(origin: origin, defaults: defaults, now: start)
            launch.documentCommitted()
            return launch
        }
        let busy = phone()
        #expect(!busy.begin(for: "me", ready: false, now: start))
        #expect(!busy.begin(for: "me", ready: true, now: start))
        let reload = phone()
        reload.documentCommitted()
        #expect(!reload.begin(for: "me", ready: true, now: start))
        #expect(!phone().begin(for: "me", ready: true, now: start + .seconds(9)))
        let slow = phone()
        #expect(slow.begin(for: "me", ready: true, now: start))
        #expect(!slow.takeGrant(now: start + .seconds(3)))
        let interrupted = phone()
        #expect(interrupted.begin(for: "me", ready: true, now: start))
        interrupted.invalidate()
        #expect(!interrupted.takeGrant(now: start))
        let revoked = phone()
        #expect(revoked.begin(for: "me", ready: true, now: start))
        phone().set(false, for: "me")
        #expect(!revoked.takeGrant(now: start))
    }
}
