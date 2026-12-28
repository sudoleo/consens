import ActivityKit
import ConsensKit
import Foundation
import UIKit

/// What ActivityKit does about the one display, for tests to stand in for.
protocol RunsSystem: AnyObject {
    /// The person allows them in iOS.
    var allowed: Bool { get }
    /// Only then the app may start one itself.
    var inFront: Bool { get }
    func displays() -> [RunsShown]
    /// Every display that begins from now on, whoever starts it.
    func arrivals() -> AsyncStream<RunsShown>
    /// Shows it and waits for its address, or shows none.
    func start(_ state: RunsActivity.ContentState, key: String) async -> Data?
    func token(of id: String) -> Data?
    /// The address of this display, and each one iOS gives it later.
    func tokens(of id: String) -> AsyncStream<Data>
    /// Where a message can start one while the app is closed.
    func startToken() async -> Data?
    func end(_ ids: [String])
}

struct RunsShown: Equatable, Sendable {
    let id: String
    let key: String
    /// iOS only still shows how it ended.
    let over: Bool
}

/// All running answers in one display (docs/ios-app.md, "Live-Anzeige"). The
/// page brings it up for a run it began, the server for any other, also while
/// the app is closed. Then iOS wakes the app, which tells the server where
/// the display is. The server alone changes and ends it; whenever the app
/// opens, it asks whether the server still does.
final class RunsDisplay {
    static let shared = RunsDisplay(system: SystemRuns(), store: Defaults(), follows: Server.follows)
    static let signedOn = "io.consens.runs-display"

    private let system: any RunsSystem
    private let store: any PreferenceStore
    /// Whether the server follows the display, nil when it could not be asked.
    private let follows: (_ key: String, _ token: String) async -> Bool?
    /// Started by this process. The page hands in their first address.
    private var own: Set<String> = []
    private var heard: Set<String> = []

    init(
        system: any RunsSystem, store: any PreferenceStore, follows: @escaping (String, String) async -> Bool?
    ) {
        self.system = system
        self.store = store
        self.follows = follows
    }

    private var standing: [RunsShown] { system.displays().filter { !$0.over } }

    func handle(_ request: LiveRunsRequest) async -> BridgeReply {
        switch request {
        case .start(let state):
            if let one = standing.first, let token = system.token(of: one.id) { return address(token, key: one.key) }
            end(system.displays())
            guard system.allowed, system.inFront else { return .refused(.failed) }
            let key = RunsActivity.newKey()
            own.insert(key)
            guard let token = await system.start(state, key: key) else { return .refused(.failed) }
            return address(token, key: key)
        case .end:
            end(system.displays())
            return .done()
        case .address:
            guard system.allowed else { return .done() }
            guard let token = await system.startToken() else { return .refused(.failed) }
            store.set("on", forKey: Self.signedOn)
            return address(token)
        }
    }

    /// From the launch on, also one without a scene: iOS wakes the app for
    /// a display the server started and gives it a few seconds.
    func watch() async {
        let arrivals = system.arrivals()
        for one in standing { listen(to: one) }
        for await one in arrivals where !one.over && !heard.contains(one.id) {
            if !own.contains(one.key) {
                // The server starts one only where it knows of none.
                end(system.displays().filter { $0.id != one.id })
            }
            listen(to: one)
        }
    }

    /// The app is in front: what is over was seen. What stands may have missed
    /// messages or have nobody left who sends any.
    func tidy() {
        end(system.displays().filter(\.over))
        for one in standing {
            guard let token = system.token(of: one.id) else { continue }
            Task { await ask(one, token) }
        }
    }

    /// The phone signs off. A server that did not hear of it may still start one.
    func signOff() {
        store.set(nil, forKey: Self.signedOn)
        end(system.displays())
    }

    private func listen(to one: RunsShown) {
        guard heard.insert(one.id).inserted else { return }
        guard store.string(forKey: Self.signedOn) != nil || own.contains(one.key) else {
            system.end([one.id])
            return
        }
        var first = own.contains(one.key)
        Task {
            for await token in system.tokens(of: one.id) {
                if !first { await ask(one, token) }
                first = false
            }
        }
    }

    private func ask(_ one: RunsShown, _ token: Data) async {
        if await follows(one.key, token.hex) == false { system.end([one.id]) }
    }

    private func end(_ displays: [RunsShown]) {
        if !displays.isEmpty { system.end(displays.map(\.id)) }
    }

    private func address(_ token: Data, key: String? = nil) -> BridgeReply {
        .registered(token: token.hex, environment: .current, key: key)
    }
}

/// What the app itself says to the server. All else is the page's.
private enum Server {
    /// Without a connection right after waking, a moment later there is one.
    /// All of it stays within the half minute iOS gives.
    static let again: [Duration] = [.zero, .seconds(2), .seconds(5)]

    static func follows(key: String, token: String) async -> Bool? {
        guard let config = try? AppConfig.launched(),
            let request = try? RunsActivity.handover(key: key, token: token, environment: .current, at: config)
        else { return nil }
        let asking = Task { await ask(request) }
        // iOS ends an app that holds on to its time.
        let time = UIApplication.shared.beginBackgroundTask { asking.cancel() }
        defer { UIApplication.shared.endBackgroundTask(time) }
        return await asking.value
    }

    private static func ask(_ request: URLRequest) async -> Bool? {
        for pause in again {
            guard (try? await Task.sleep(for: pause)) != nil else { return nil }
            guard let (_, response) = try? await URLSession.shared.data(for: request),
                let status = (response as? HTTPURLResponse)?.statusCode
            else { continue }
            if status == 204 { return true }
            if status == 404 { return false }
        }
        return nil
    }
}

final class SystemRuns: RunsSystem {
    private nonisolated static let limit: Duration = .seconds(10)
    /// The page signs the phone on only after this.
    private nonisolated static let startLimit: Duration = .seconds(4)

    var allowed: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }
    var inFront: Bool { UIApplication.shared.applicationState == .active }

    func displays() -> [RunsShown] { Activity<RunsActivity>.activities.map(RunsShown.init) }

    func arrivals() -> AsyncStream<RunsShown> {
        AsyncStream { continuation in
            let task = Task {
                for await activity in Activity<RunsActivity>.activityUpdates { continuation.yield(RunsShown(activity)) }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func token(of id: String) -> Data? { Self.activity(id)?.pushToken }

    func tokens(of id: String) -> AsyncStream<Data> {
        AsyncStream { continuation in
            let task = Task {
                await Self.addresses(id) { continuation.yield($0) }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func start(_ state: RunsActivity.ContentState, key: String) async -> Data? {
        let content = ActivityContent(state: state, staleDate: .now.addingTimeInterval(RunsActivity.unconfirmed))
        guard
            let activity = try? Activity.request(attributes: RunsActivity(key: key), content: content, pushType: .token)
        else { return nil }
        let id = activity.id
        let token = await Self.within(Self.limit) { await Self.address(id) }
        // Without an address nobody could ever end it.
        if token == nil { end([id]) }
        return token
    }

    func startToken() async -> Data? {
        await Self.within(Self.startLimit) {
            if let token = Activity<RunsActivity>.pushToStartToken { return token }
            for await token in Activity<RunsActivity>.pushToStartTokenUpdates { return token }
            return nil
        }
    }

    func end(_ ids: [String]) {
        for id in ids { Task { await Self.close(id) } }
    }

    // An activity may not cross actors, its id may.

    private nonisolated static func activity(_ id: String) -> Activity<RunsActivity>? {
        Activity<RunsActivity>.activities.first { $0.id == id }
    }

    @concurrent private static func address(_ id: String) async -> Data? {
        guard let activity = activity(id) else { return nil }
        if let token = activity.pushToken { return token }
        for await token in activity.pushTokenUpdates { return token }
        return nil
    }

    @concurrent private static func addresses(_ id: String, _ tell: @Sendable (Data) -> Void) async {
        guard let activity = activity(id) else { return }
        var last = activity.pushToken
        if let last { tell(last) }
        for await token in activity.pushTokenUpdates where token != last {
            last = token
            tell(token)
        }
    }

    @concurrent private static func close(_ id: String) async {
        await activity(id)?.end(nil, dismissalPolicy: .immediate)
    }

    private nonisolated static func within(
        _ limit: Duration, _ work: @escaping @Sendable () async -> Data?
    ) async -> Data? {
        await withTaskGroup(of: Data?.self) { group in
            group.addTask { await work() }
            group.addTask {
                try? await Task.sleep(for: limit)
                return nil
            }
            defer { group.cancelAll() }
            return await group.next() ?? nil
        }
    }
}

extension RunsShown {
    fileprivate nonisolated init(_ activity: Activity<RunsActivity>) {
        self.init(
            id: activity.id, key: activity.attributes.key,
            over: activity.activityState == .ended || activity.activityState == .dismissed)
    }
}
