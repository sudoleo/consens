import AVFAudio
import ConsensKit
import CryptoKit
import Foundation

/// Starting without a tap requires a separate opt-in on this iPhone.
/// An OS permission alone says nothing about launching a recorder.
final class LaunchDictation {
    private let defaults: UserDefaults
    private let key: String
    private let expires: ContinuousClock.Instant
    private var fresh = true
    private var committed = false
    private var grantUntil: ContinuousClock.Instant?
    private var owner: String?

    init(origin: URL, defaults: UserDefaults = .standard, now: ContinuousClock.Instant = .now) {
        self.defaults = defaults
        key = "dictateAtLaunch." + origin.absoluteString
        // A slow login, retry or return from the background should never
        // start a recorder after someone has begun using the app.
        expires = now + .seconds(8)
    }

    private func identifier(_ account: String) -> Data {
        Data(SHA256.hash(data: Data(account.utf8)))
    }

    func enabled(for account: String) -> Bool {
        defaults.data(forKey: key) == identifier(account)
    }

    func set(_ enabled: Bool, for account: String) {
        invalidate()
        if enabled {
            defaults.set(identifier(account), forKey: key)
        } else if self.enabled(for: account) {
            defaults.removeObject(forKey: key)
        }
    }

    func documentCommitted() {
        if committed { invalidate() }
        committed = true
    }

    func invalidate() {
        fresh = false
        grantUntil = nil
        owner = nil
    }

    func begin(for account: String, ready: Bool, now: ContinuousClock.Instant = .now) -> Bool {
        guard fresh else { return false }
        fresh = false
        guard ready, committed, now < expires, enabled(for: account) else { return false }
        grantUntil = now + .seconds(2)
        owner = account
        return true
    }

    func takeGrant(now: ContinuousClock.Instant = .now) -> Bool {
        defer { invalidate() }
        guard let grantUntil, now < grantUntil, let owner else { return false }
        return enabled(for: owner)
    }

    func enable(for account: String, stillCurrent: () -> Bool) async -> BridgeReply {
        invalidate()
        let message = String(
            localized:
                "Start the microphone whenever you launch consens with an empty chat on this iPhone? Stop and send transcribes via OpenRouter and OpenAI and sends the message. If enabled, a pause can also send it. Cancel discards it."
        )
        guard
            await Presenter.ask(message, cancel: String(localized: "Cancel"), confirm: String(localized: "Turn on"))
                != nil,
            stillCurrent()
        else { return .done(completed: false) }
        guard await AVAudioApplication.requestRecordPermission() else { return .refused(.forbidden) }
        guard stillCurrent() else { return .done(completed: false) }
        set(true, for: account)
        return .done(completed: true)
    }
}
