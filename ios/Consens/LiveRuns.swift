import ActivityKit
import ConsensKit
import Foundation
import UIKit

/// What ActivityKit does about running answers, for tests to stand in for.
protocol LiveSystem: AnyObject {
    /// Allowed in iOS, and the app is in front: only then one may start.
    var allowed: Bool { get }
    func displays() -> [LiveDisplay]
    /// Shows it and waits for its address, or shows none.
    func start(_ run: RunActivity) async -> Data?
    func token(of id: String) -> Data?
    func end(_ ids: [String])
}

struct LiveDisplay: Equatable {
    let id: String
    let chat: String
    /// Nobody has said for too long how the run stands.
    let stale: Bool
}

/// The running answers on the Lock Screen (docs/ios-app.md, "Live-Anzeige").
/// The page says which; the server changes and ends them while the app
/// sleeps.
final class LiveRuns {
    static let shared = LiveRuns(system: SystemLiveRuns())

    private let system: any LiveSystem

    init(system: any LiveSystem) { self.system = system }

    func handle(_ request: LiveActivityRequest) async -> BridgeReply {
        switch request {
        case .start(let run):
            let there = system.displays().filter { $0.chat == run.chat }
            // The page was loaded anew while the answer runs.
            if let one = there.first(where: { !$0.stale }), let token = system.token(of: one.id) {
                return address(token)
            }
            end(there)
            guard system.allowed, let token = await system.start(run) else { return .refused(.failed) }
            return address(token)
        case .end(let chat):
            end(system.displays().filter { $0.chat == chat })
            return .done()
        }
    }

    /// The app is in front: what nobody follows any more goes.
    func tidy() { end(system.displays().filter(\.stale)) }

    func clear() { end(system.displays()) }

    private func end(_ displays: [LiveDisplay]) {
        if !displays.isEmpty { system.end(displays.map(\.id)) }
    }

    private func address(_ token: Data) -> BridgeReply {
        .registered(token: token.hex, environment: .current)
    }
}

extension Data {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

final class SystemLiveRuns: LiveSystem {
    private nonisolated static let limit: Duration = .seconds(10)

    var allowed: Bool {
        ActivityAuthorizationInfo().areActivitiesEnabled && UIApplication.shared.applicationState == .active
    }

    func displays() -> [LiveDisplay] {
        Activity<RunActivity>.activities.map { activity in
            LiveDisplay(
                id: activity.id, chat: activity.attributes.chat,
                stale: activity.activityState != .active && activity.activityState != .pending)
        }
    }

    func token(of id: String) -> Data? { activity(id)?.pushToken }

    func start(_ run: RunActivity) async -> Data? {
        let content = ActivityContent(
            state: RunActivity.ContentState(state: .working),
            staleDate: .now.addingTimeInterval(RunActivity.unconfirmed))
        guard let activity = try? Activity.request(attributes: run, content: content, pushType: .token) else {
            return nil
        }
        let id = activity.id
        let token = await withTaskGroup(of: Data?.self) { group in
            group.addTask { await Self.address(id) }
            group.addTask {
                try? await Task.sleep(for: Self.limit)
                return nil
            }
            defer { group.cancelAll() }
            return await group.next() ?? nil
        }
        // Without an address nobody could ever end it.
        if token == nil { end([id]) }
        return token
    }

    func end(_ ids: [String]) {
        for id in ids { Task { await Self.close(id) } }
    }

    private func activity(_ id: String) -> Activity<RunActivity>? {
        Activity<RunActivity>.activities.first { $0.id == id }
    }

    // An activity may not cross actors, its id may.

    @concurrent private static func address(_ id: String) async -> Data? {
        guard let activity = Activity<RunActivity>.activities.first(where: { $0.id == id }) else { return nil }
        if let token = activity.pushToken { return token }
        for await token in activity.pushTokenUpdates { return token }
        return nil
    }

    @concurrent private static func close(_ id: String) async {
        guard let activity = Activity<RunActivity>.activities.first(where: { $0.id == id }) else { return }
        await activity.end(nil, dismissalPolicy: .immediate)
    }
}
