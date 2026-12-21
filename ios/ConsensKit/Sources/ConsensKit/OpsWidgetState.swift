import Foundation

/// What the widget can show, decided without a view: the widget's timeline
/// provider asks `OpsLoader` and draws the answer.
public enum OpsWidgetState: Equatable, Sendable {
    /// No token on this phone: the admin page connects one.
    case notConnected
    /// The server turned the token away. The figures went with it.
    case accessEnded
    /// The server speaks a newer schema: the app needs an update.
    case tooOld
    /// Connected, but nothing to show yet: the first fetch failed, or the
    /// phone has not been unlocked since it started.
    case waiting
    case report(OpsReport)
}

/// Figures and how fresh they are.
public struct OpsReport: Equatable, Sendable {
    public let snapshot: OpsSnapshot
    /// When this phone received it, not when the server made it: the age
    /// the person reads is the age of what they see.
    public let fetchedAt: Date
    /// The last try to refresh failed; these are the last good figures.
    public let refreshFailed: Bool

    public init(snapshot: OpsSnapshot, fetchedAt: Date, refreshFailed: Bool) {
        self.snapshot = snapshot
        self.fetchedAt = fetchedAt
        self.refreshFailed = refreshFailed
    }

    /// Past `OpsRefresh.staleAfter` the widget says plainly that its
    /// figures are old, not only how old.
    public func isStale(at date: Date) -> Bool {
        date.timeIntervalSince(fetchedAt) >= OpsRefresh.staleAfter
    }
}

/// When the widget asks again. WidgetKit treats the dates as wishes and
/// spends a daily budget; asking every 15 minutes gets an update every 15
/// to 60 minutes in practice.
public enum OpsRefresh {
    public static let interval: TimeInterval = 15 * 60
    /// After a failure, a quick second try, then longer the older the
    /// figures get, so an outage does not use up the day's budget.
    public static let firstRetry: TimeInterval = 5 * 60
    public static let longestRetry: TimeInterval = 30 * 60
    /// For a state only the person can change (access ended, app too old):
    /// rarely, in case it was the server's mistake. Connecting or updating
    /// the app reloads the widget at once anyway.
    public static let rarely: TimeInterval = 6 * 60 * 60
    /// Twice the slowest normal rhythm: older figures are out of date.
    public static let staleAfter: TimeInterval = 2 * 60 * 60

    /// When to load again after `state`, nil for never; never before
    /// `notBefore`, the moment the server asked for.
    public static func next(after state: OpsWidgetState, now: Date, notBefore: Date? = nil) -> Date? {
        wish(after: state, now: now).map { max($0, notBefore ?? $0) }
    }

    private static func wish(after state: OpsWidgetState, now: Date) -> Date? {
        switch state {
        case .notConnected:
            nil
        case .accessEnded, .tooOld:
            now + rarely
        case .waiting:
            now + firstRetry
        case .report(let report) where !report.refreshFailed:
            now + interval
        case .report(let report):
            now + min(longestRetry, max(firstRetry, now.timeIntervalSince(report.fetchedAt) / 4))
        }
    }

    /// The moments the widget's look changes: now, and the moment its
    /// figures become out of date. That one comes even when a load is due
    /// before it: WidgetKit may skip the load (no budget left, no network)
    /// and keep showing this timeline.
    public static func entryDates(for state: OpsWidgetState, now: Date) -> [Date] {
        guard case .report(let report) = state, report.fetchedAt + staleAfter > now else { return [now] }
        return [now, report.fetchedAt + staleAfter]
    }
}

/// What one load found: what to show, and when the server wants to be
/// asked again at the earliest, if it said.
public struct OpsLoad: Equatable, Sendable {
    public let state: OpsWidgetState
    public let notBefore: Date?

    public init(state: OpsWidgetState, notBefore: Date? = nil) {
        self.state = state
        self.notBefore = notBefore
    }
}

/// One refresh of the widget: the credential, the request, the answer, and
/// the last good snapshot when the answer is none. While the server's pause
/// holds there is no request at all, for the refresh button as for the
/// system's schedule. The cache is the widget's alone, so it also drops what
/// no stored token may show any more.
public struct OpsLoader: Sendable {
    let credentials: any OpsCredentialStore
    let cache: (any OpsSnapshotCache)?
    let fetch: OpsTransport.Fetch

    public init(
        credentials: any OpsCredentialStore, cache: (any OpsSnapshotCache)?, fetch: @escaping OpsTransport.Fetch
    ) {
        self.credentials = credentials
        self.cache = cache
        self.fetch = fetch
    }

    public func load(now: Date) async -> OpsLoad {
        let credential: OpsCredential
        do {
            guard let stored = try credentials.load() else {
                // Disconnected: the figures and the pause went with the token.
                try? cache?.delete()
                try? cache?.savePause(nil)
                return OpsLoad(state: .notConnected)
            }
            credential = stored
        } catch {
            return OpsLoad(state: lastGood(for: nil))
        }
        if let cached = cache?.load(), !cached.belongs(to: credential) {
            // Another token's or server's figures: never shown, so not kept.
            try? cache?.delete()
        }
        if let pause = cache?.loadPause(), pause.holds(for: credential, at: now) {
            // What the answer that asked for the pause showed, read again.
            return OpsLoad(state: lastGood(for: credential), notBefore: pause.until)
        }
        let answer: (data: Data, response: HTTPURLResponse)
        do {
            answer = try await fetch(OpsFeed.request(for: credential))
        } catch {
            return OpsLoad(state: lastGood(for: credential))
        }
        let notBefore = OpsFeed.retryAfter(answer.response, now: now)
        do {
            let snapshot = try OpsFeed.snapshot(from: answer.data, status: answer.response.statusCode)
            try? cache?.save(
                OpsCachedSnapshot(
                    origin: credential.config.origin, tokenID: credential.token.id, fetchedAt: now,
                    body: answer.data))
            try? cache?.savePause(nil)
            return OpsLoad(state: .report(OpsReport(snapshot: snapshot, fetchedAt: now, refreshFailed: false)))
        } catch .accessEnded {
            // The owner took the access back: the phone keeps no figures.
            try? cache?.delete()
            return OpsLoad(state: .accessEnded, notBefore: notBefore)
        } catch .tooOld {
            return OpsLoad(state: .tooOld, notBefore: notBefore)
        } catch {
            if let notBefore { try? cache?.savePause(OpsPause(origin: credential.config.origin, until: notBefore)) }
            return OpsLoad(state: lastGood(for: credential), notBefore: notBefore)
        }
    }

    /// Without a readable credential (a locked phone) the cache is locked
    /// as well: there is nothing to show yet.
    private func lastGood(for credential: OpsCredential?) -> OpsWidgetState {
        guard let credential, let cached = cache?.load(), let snapshot = cached.snapshot(for: credential) else {
            return .waiting
        }
        return .report(OpsReport(snapshot: snapshot, fetchedAt: cached.fetchedAt, refreshFailed: true))
    }
}
