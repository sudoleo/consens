import ConsensKit
import Foundation
import Testing

@testable import Consens

/// The one display of all running answers, with ActivityKit and the server
/// stood in for.
@Suite struct RunsDisplayTests {
    private let state = RunsActivity.ContentState(working: 1, chat: "chat-1", since: 5)
    private let screen = RunsScreen()
    private let store = Preferences()

    private func display(follows: Bool? = true, signedOn: Bool = true) -> RunsDisplay {
        if signedOn { store.set("on", forKey: RunsDisplay.signedOn) }
        return RunsDisplay(system: screen, store: store) { [screen] key, token in
            screen.told.append("\(key) \(token)")
            return follows
        }
    }

    private func pushed(_ id: String = "pushed", key: String = "k", over: Bool = false) -> RunsShown {
        RunsShown(id: id, key: key, over: over)
    }

    @Test func thePageBringsUpOneAndKeepsWhatStands() async throws {
        let runs = display()
        let first = await runs.handle(.start(state))
        let key = try #require(screen.shown.first?.key)
        #expect(first == .registered(token: "0a", environment: .development, key: key))
        #expect(await runs.handle(.start(state)) == first)
        #expect(screen.started == [state] && screen.shown.count == 1)
        #expect(await runs.handle(.end) == .done())
        #expect(screen.shown.isEmpty)
    }

    @Test func oneThatIsOverMakesRoom() async {
        screen.shown = [pushed(over: true)]
        _ = await display().handle(.start(state))
        #expect(screen.shown.map(\.id) == ["own"])
    }

    @Test func thereIsNoneWhereIOSAllowsNone() async {
        let runs = display()
        screen.inFront = false
        #expect(await runs.handle(.start(state)) == .refused(.failed))
        // The server may start one all the same.
        #expect(await runs.handle(.address) == .registered(token: "0a", environment: .development))
        screen.token = nil
        #expect(await runs.handle(.address) == .refused(.failed))
        screen.allowed = false
        #expect(await runs.handle(.address) == .done())
        #expect(await runs.handle(.start(state)) == .refused(.failed))
        #expect(screen.shown.isEmpty)
    }

    @Test func oneTheServerStartedIsToldToItAndReplacesTheOthers() async throws {
        let watching = Task { await display().watch() }
        defer { watching.cancel() }
        try await until { screen.watched }
        screen.shown = [pushed("old")]
        screen.arrive(pushed())
        try await until { screen.told == ["k 0a"] }
        #expect(screen.shown.map(\.id) == ["pushed"])
        screen.addresses.yield(Data([0x0B]))
        try await until { screen.told == ["k 0a", "k 0b"] }
    }

    /// The page hands in the first address of an own one. Told by the app as
    /// well, it could come before the page and be refused.
    @Test func ofAnOwnOneOnlyALaterAddressIsTold() async throws {
        let runs = display()
        let watching = Task { await runs.watch() }
        defer { watching.cancel() }
        try await until { screen.watched }
        _ = await runs.handle(.start(state))
        let own = try #require(screen.shown.first)
        screen.arrive(own)
        try await until { screen.listened }
        screen.addresses.yield(Data([0x0B]))
        try await until { screen.told == ["\(own.key) 0b"] }
        #expect(screen.shown == [own])
    }

    @Test func oneFromAnEarlierLaunchIsToldAgain() async throws {
        screen.shown = [pushed("over", key: "a", over: true), pushed(key: "b")]
        let watching = Task { await display(follows: nil).watch() }
        defer { watching.cancel() }
        try await until { screen.told == ["b 0a"] }
        // iOS names it among the new ones as well. Without an answer it stays.
        screen.arrive(pushed(key: "b"))
        await Task.yield()
        #expect(screen.told == ["b 0a"] && screen.shown.map(\.id) == ["over", "pushed"])
    }

    @Test func oneTheServerNoLongerKnowsGoes() async throws {
        let watching = Task { await display(follows: false).watch() }
        defer { watching.cancel() }
        try await until { screen.watched }
        screen.arrive(pushed())
        try await until { screen.told == ["k 0a"] && screen.shown.isEmpty }
    }

    /// Each time the app opens: messages may have been missed.
    @Test func inFrontWhatIsOverGoesAndTheRestIsAskedFor() async throws {
        screen.shown = [pushed("1", key: "a"), pushed("2", key: "b", over: true)]
        let runs = display()
        runs.tidy()
        #expect(screen.shown.map(\.id) == ["1"])
        try await until { screen.told == ["a 0a"] }
        runs.tidy()
        try await until { screen.told == ["a 0a", "a 0a"] }
        #expect(screen.shown.map(\.id) == ["1"])
    }

    /// The server may not have heard of the sign-off, or belong to another account by now.
    @Test func aPhoneThatSignedOffShowsNoneAndTellsOfNone() async throws {
        screen.shown = [pushed("1"), pushed("2", over: true)]
        let runs = display()
        _ = await Notices(system: PhoneNotices(), live: LiveRuns(system: LockScreen()), runs: runs).handle(.unregister)
        #expect(screen.shown.isEmpty)
        let watching = Task { await runs.watch() }
        defer { watching.cancel() }
        try await until { screen.watched }
        screen.arrive(pushed())
        try await until { screen.shown.isEmpty }
        #expect(screen.told.isEmpty)
        // Signed on again.
        _ = await runs.handle(.address)
        screen.arrive(pushed("next"))
        try await until { screen.told == ["k 0a"] }
    }
}

final class RunsScreen: RunsSystem {
    var allowed = true
    var inFront = true
    var shown: [RunsShown] = []
    var started: [RunsActivity.ContentState] = []
    var told: [String] = []
    var token: Data? = Data([0x0A])
    private(set) var watched = false
    private(set) var listened = false
    private let coming = AsyncStream<RunsShown>.makeStream()
    private let later = AsyncStream<Data>.makeStream()

    var addresses: AsyncStream<Data>.Continuation { later.continuation }

    func arrive(_ one: RunsShown) {
        if !shown.contains(one) { shown.append(one) }
        coming.continuation.yield(one)
    }

    func displays() -> [RunsShown] { shown }
    func arrivals() -> AsyncStream<RunsShown> {
        watched = true
        return coming.stream
    }
    func start(_ state: RunsActivity.ContentState, key: String) async -> Data? {
        started.append(state)
        if token != nil { shown.append(RunsShown(id: "own", key: key, over: false)) }
        return token
    }
    func token(of id: String) -> Data? { token }
    func tokens(of id: String) -> AsyncStream<Data> {
        listened = true
        if let token { later.continuation.yield(token) }
        return later.stream
    }
    func startToken() async -> Data? { token }
    func end(_ ids: [String]) { shown.removeAll { ids.contains($0.id) } }
}
