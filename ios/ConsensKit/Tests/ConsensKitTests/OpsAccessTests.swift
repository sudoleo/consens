import Foundation
import Testing

@testable import ConsensKit

/// Made as Python's `secrets.token_urlsafe(32)` makes one, with the id
/// `hashlib.sha256(token.encode()).hexdigest()` gives (widget-access.json).
let opsToken = OpsToken("cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")!
let otherToken = OpsToken("cns_ops_ZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXp7fH1-f4CBgoM")!
let production = try! AppConfig(origin: URL(string: "https://www.consens.io")!)
let localServer = try! AppConfig(origin: URL(string: "http://localhost:8000")!)

@Suite struct OpsTokenTests {
    @Test func knowsItsIdAsTheServerDoes() {
        #expect(opsToken.id == "37780294769aeff916de57395220153cfe12ef3e4542cd6c95670e8c2984a47e")
        #expect(otherToken.id == "b4c7280e1a9745c3e1994c09b5b9444d4205e961f9dc7cf311b039d5e09a6d7a")
    }

    @Test(arguments: [
        "", "cns_ops_", "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh",
        "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8A", "CNS_OPS_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        "cns_api_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh+",
        "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh=", " cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh",
        "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8\n", "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHé",
    ])
    func takesOnlyAnOpsToken(_ value: String) {
        #expect(OpsToken(value) == nil)
    }

    @Test func neverShowsItselfInALog() {
        #expect(!"\(opsToken)".contains("AAECAwQ"))
        #expect("\(opsToken)" == "OpsToken(37780294)")
    }
}

@Suite struct OpsCredentialTests {
    @Test func keepsTheOriginItCameFrom() throws {
        let credential = OpsCredential(config: localServer, token: opsToken)
        let data = try JSONEncoder().encode(credential)
        let fields = try #require(try JSONSerialization.jsonObject(with: data) as? [String: String])
        #expect(fields == ["origin": "http://localhost:8000", "token": opsToken.value])
        #expect(try JSONDecoder().decode(OpsCredential.self, from: data) == credential)
    }

    @Test(arguments: [
        #"{"origin": "http://example.org", "token": "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}"#,
        #"{"origin": "https://www.consens.io/app", "token": "cns_ops_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}"#,
        #"{"origin": "https://www.consens.io", "token": "cns_ops_short"}"#,
        #"{"origin": "https://www.consens.io"}"#,
    ])
    func refusesAStoredCredentialItWouldNotMake(_ stored: String) {
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(OpsCredential.self, from: Data(stored.utf8)) }
    }
}

@Suite struct OpsFeedTests {
    @Test func asksTheTokensOwnOriginOnly() {
        let request = OpsFeed.request(for: OpsCredential(config: production, token: opsToken))
        #expect(request.url?.absoluteString == "https://www.consens.io/api/admin/ops-snapshot")
        #expect(request.httpMethod == "GET")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(opsToken.value)")
        #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
        #expect(!request.httpShouldHandleCookies)
        #expect(request.cachePolicy == .reloadIgnoringLocalAndRemoteCacheData)
        let local = OpsFeed.request(for: OpsCredential(config: localServer, token: opsToken))
        #expect(local.url?.absoluteString == "http://localhost:8000/api/admin/ops-snapshot")
    }

    @Test func aGoodAnswerIsASnapshot() throws {
        let snapshot = try OpsFeed.snapshot(from: try OpsFixture.data("snapshot"), status: 200)
        #expect(snapshot.answers24h == 39)
    }

    @Test(arguments: [
        (401, OpsFeed.Failure.accessEnded), (403, .accessEnded), (429, .unavailable), (500, .unavailable),
        (502, .unavailable), (503, .unavailable), (404, .unavailable), (302, .unavailable), (0, .unavailable),
    ])
    func readsWhatAStatusMeans(_ status: Int, _ failure: OpsFeed.Failure) throws {
        let body = try OpsFixture.data("snapshot")
        #expect(throws: failure) { try OpsFeed.snapshot(from: body, status: status) }
    }

    @Test(
        arguments: [
            ("120", 120.0), ("0", 0), (" 60 ", 60), ("Mon, 21 Dec 2026 15:30:00 GMT", 1_797_867_000 - 1_797_863_600),
            // Never longer than six hours, whatever the server says.
            ("86400", 6 * 3600), ("Thu, 31 Dec 2026 00:00:00 GMT", 6 * 3600),
        ] as [(String, Double)])
    func readsWhenTheServerWantsToBeAskedAgain(_ header: String, _ seconds: Double) throws {
        let now = Date(timeIntervalSince1970: 1_797_863_600)
        let response = try #require(
            HTTPURLResponse(
                url: production.origin, statusCode: 429, httpVersion: nil, headerFields: ["Retry-After": header]))
        #expect(OpsFeed.retryAfter(response, now: now) == now + seconds)
    }

    @Test(arguments: [nil, "", "-5", "soon", "1.5", "21 Dec 2026"] as [String?])
    func ignoresARetryAfterItCannotRead(_ header: String?) throws {
        let response = try #require(
            HTTPURLResponse(
                url: production.origin, statusCode: 503, httpVersion: nil,
                headerFields: header.map { ["Retry-After": $0] } ?? [:]))
        #expect(OpsFeed.retryAfter(response, now: .now) == nil)
    }

    @Test func aNewerSchemaMeansTheAppIsTooOldAndNonsenseMeansTryAgain() throws {
        let newer = try OpsFixture.data("newer-schema")
        #expect(throws: OpsFeed.Failure.tooOld) { try OpsFeed.snapshot(from: newer, status: 200) }
        #expect(throws: OpsFeed.Failure.unavailable) { try OpsFeed.snapshot(from: Data("<html>".utf8), status: 200) }
    }
}

@Suite struct OpsLoaderTests {
    let now = Date(timeIntervalSince1970: 1_797_863_600)
    let credential = OpsCredential(config: production, token: opsToken)
    let snapshot = try! OpsSnapshot.decode(try! OpsFixture.data("snapshot"))

    func cached(_ token: OpsToken = opsToken, at origin: AppConfig = production, fetchedAt: Date) throws
        -> OpsCachedSnapshot
    {
        OpsCachedSnapshot(
            origin: origin.origin, tokenID: token.id, fetchedAt: fetchedAt, body: try OpsFixture.data("snapshot"))
    }

    @Test func withoutATokenThereIsNothingToAsk() async {
        let server = Server(status: 200)
        let state = await OpsLoader(credentials: Credentials(), cache: Cache(), fetch: server.fetch).load(now: now)
            .state
        #expect(state == .notConnected)
        #expect(server.requests.isEmpty)
    }

    /// The app cannot reach the widget's container: after a disconnect the
    /// widget's next load finds no token and drops what it kept.
    @Test func withoutATokenTheWidgetKeepsNothing() async throws {
        let cache = Cache(try cached(fetchedAt: now - 60), pause: OpsPause(origin: production.origin, until: now + 600))
        let load = await OpsLoader(credentials: Credentials(), cache: cache, fetch: Server(status: 200).fetch).load(
            now: now)
        #expect(load == OpsLoad(state: .notConnected))
        #expect(cache.stored == nil)
        #expect(cache.pause == nil)
    }

    /// A Keychain that cannot be read yet (before the first unlock) is no
    /// disconnect: the figures stay for when it can.
    @Test func aLockedKeychainKeepsWhatTheWidgetHas() async throws {
        let stored = try cached(fetchedAt: now - 60)
        let pause = OpsPause(origin: production.origin, until: now + 600)
        let cache = Cache(stored, pause: pause)
        let load = await OpsLoader(
            credentials: Credentials(locked: true), cache: cache, fetch: Server(status: 200).fetch
        )
        .load(now: now)
        #expect(load == OpsLoad(state: .waiting))
        #expect(cache.stored == stored)
        #expect(cache.pause == pause)
    }

    @Test func aGoodAnswerIsShownAndKept() async throws {
        let cache = Cache()
        let server = Server(status: 200, body: try OpsFixture.data("snapshot"))
        let loader = OpsLoader(credentials: Credentials(credential), cache: cache, fetch: server.fetch)
        let snapshot = try OpsSnapshot.decode(try OpsFixture.data("snapshot"))
        #expect(
            await loader.load(now: now).state
                == .report(OpsReport(snapshot: snapshot, fetchedAt: now, refreshFailed: false)))
        #expect(cache.stored?.fetchedAt == now)
        #expect(cache.stored?.tokenID == opsToken.id)
        #expect(server.requests.map(\.url?.host) == ["www.consens.io"])
    }

    @Test func aFailedRefreshShowsTheLastGoodFigures() async throws {
        let earlier = now - 40 * 60
        let cache = Cache(try cached(fetchedAt: earlier))
        let snapshot = try OpsSnapshot.decode(try OpsFixture.data("snapshot"))
        for server in [Server(status: 503), Server(status: 429), Server(failing: URLError(.notConnectedToInternet))] {
            let loader = OpsLoader(credentials: Credentials(credential), cache: cache, fetch: server.fetch)
            let state = await loader.load(now: now).state
            #expect(state == .report(OpsReport(snapshot: snapshot, fetchedAt: earlier, refreshFailed: true)))
        }
        #expect(cache.stored?.fetchedAt == earlier)
    }

    @Test func figuresFetchedWithAnotherTokenOrServerAreNotShownNorKept() async throws {
        for stored in [try cached(otherToken, fetchedAt: now), try cached(at: localServer, fetchedAt: now)] {
            let cache = Cache(stored)
            let loader = OpsLoader(credentials: Credentials(credential), cache: cache, fetch: Server(status: 500).fetch)
            #expect(await loader.load(now: now).state == .waiting)
            #expect(cache.stored == nil)
        }
    }

    /// Connected again with a new token: its first answer replaces the old
    /// token's figures, and until it comes none of them show.
    @Test func aNewTokenStartsWithoutTheOldFigures() async throws {
        let cache = Cache(try cached(otherToken, fetchedAt: now - 60))
        let busy = Server(failing: URLError(.timedOut))
        #expect(
            await OpsLoader(credentials: Credentials(credential), cache: cache, fetch: busy.fetch).load(now: now).state
                == .waiting)
        let ready = Server(status: 200, body: try OpsFixture.data("snapshot"))
        _ = await OpsLoader(credentials: Credentials(credential), cache: cache, fetch: ready.fetch).load(now: now)
        #expect(cache.stored?.tokenID == opsToken.id)
    }

    @Test func anEndedAccessTakesTheFiguresWithIt() async throws {
        for status in [401, 403] {
            let cache = Cache(try cached(fetchedAt: now))
            let loader = OpsLoader(
                credentials: Credentials(credential), cache: cache, fetch: Server(status: status).fetch)
            #expect(await loader.load(now: now).state == .accessEnded)
            #expect(cache.stored == nil)
        }
    }

    @Test func aNewerServerAsksForAnUpdate() async throws {
        let server = Server(status: 200, body: try OpsFixture.data("newer-schema"))
        let loader = OpsLoader(credentials: Credentials(credential), cache: Cache(), fetch: server.fetch)
        #expect(await loader.load(now: now).state == .tooOld)
    }

    @Test func aLockedPhoneWaitsWithoutAsking() async {
        let server = Server(status: 200)
        let loader = OpsLoader(credentials: Credentials(locked: true), cache: Cache(), fetch: server.fetch)
        #expect(await loader.load(now: now) == OpsLoad(state: .waiting))
        #expect(server.requests.isEmpty)
    }

    @Test func aBusyServerIsLeftAloneAsLongAsItAsks() async throws {
        for status in [429, 503] {
            let cache = Cache(try cached(fetchedAt: now - 60))
            let server = Server(status: status, headers: ["Retry-After": "1800"])
            let loader = OpsLoader(credentials: Credentials(credential), cache: cache, fetch: server.fetch)
            let load = await loader.load(now: now)
            #expect(load.notBefore == now + 1800)
            guard case .report(let report) = load.state else {
                Issue.record("no figures")
                return
            }
            #expect(report.refreshFailed)
            // Five minutes would be the first retry; the server said half an hour.
            #expect(OpsRefresh.next(after: load.state, now: now, notBefore: load.notBefore) == now + 1800)
            #expect(cache.pause == OpsPause(origin: production.origin, until: now + 1800))
        }
        let quick = Server(status: 429, headers: ["Retry-After": "30"])
        let load = await OpsLoader(
            credentials: Credentials(credential), cache: Cache(try cached(fetchedAt: now - 60)), fetch: quick.fetch
        ).load(now: now)
        #expect(OpsRefresh.next(after: load.state, now: now, notBefore: load.notBefore) == now + 5 * 60)
    }

    /// The refresh button runs the same load as the system's schedule: while
    /// the pause holds, neither asks, and both show the figures there are.
    @Test func everyRefreshHoldsToThePauseTheServerAskedFor() async throws {
        let cache = Cache(try cached(fetchedAt: now - 60))
        let busy = Server(status: 429, headers: ["Retry-After": "600"])
        _ = await OpsLoader(credentials: Credentials(credential), cache: cache, fetch: busy.fetch).load(now: now)

        let ready = Server(status: 200, body: try OpsFixture.data("snapshot"))
        let loader = OpsLoader(credentials: Credentials(credential), cache: cache, fetch: ready.fetch)
        let held = await loader.load(now: now + 599)
        #expect(ready.requests.isEmpty)
        #expect(held.notBefore == now + 600)
        #expect(held.state == .report(OpsReport(snapshot: snapshot, fetchedAt: now - 60, refreshFailed: true)))

        let asked = await loader.load(now: now + 600)
        #expect(ready.requests.count == 1)
        #expect(asked.state == .report(OpsReport(snapshot: snapshot, fetchedAt: now + 600, refreshFailed: false)))
        #expect(cache.pause == nil)
    }

    @Test func aPauseWithoutFiguresWaitsWithoutAsking() async {
        let server = Server(status: 200)
        let cache = Cache(pause: OpsPause(origin: production.origin, until: now + 60))
        let load = await OpsLoader(credentials: Credentials(credential), cache: cache, fetch: server.fetch).load(
            now: now)
        #expect(load == OpsLoad(state: .waiting, notBefore: now + 60))
        #expect(server.requests.isEmpty)
    }

    @Test func anotherServersPauseDoesNotHoldHere() async throws {
        let server = Server(status: 200, body: try OpsFixture.data("snapshot"))
        let cache = Cache(pause: OpsPause(origin: localServer.origin, until: now + 600))
        let load = await OpsLoader(credentials: Credentials(credential), cache: cache, fetch: server.fetch).load(
            now: now)
        #expect(server.requests.count == 1)
        #expect(load.state == .report(OpsReport(snapshot: snapshot, fetchedAt: now, refreshFailed: false)))
    }

    /// Only a busy or broken server pauses the widget: no answer at all
    /// says nothing about when to ask, and an ended access or a newer
    /// schema has a schedule of its own.
    @Test func onlyABusyServerPausesTheWidget() async throws {
        for server in [
            Server(failing: URLError(.notConnectedToInternet)),
            Server(status: 401, headers: ["Retry-After": "600"]),
            Server(status: 200, body: try OpsFixture.data("newer-schema"), headers: ["Retry-After": "600"]),
        ] {
            let cache = Cache(try cached(fetchedAt: now - 60))
            _ = await OpsLoader(credentials: Credentials(credential), cache: cache, fetch: server.fetch).load(now: now)
            #expect(cache.pause == nil)
        }
    }
}

@Suite struct OpsRefreshTests {
    let now = Date(timeIntervalSince1970: 1_797_863_600)

    func report(age: TimeInterval, failed: Bool) throws -> OpsWidgetState {
        .report(
            OpsReport(
                snapshot: try OpsSnapshot.decode(try OpsFixture.data("snapshot")), fetchedAt: now - age,
                refreshFailed: failed))
    }

    @Test func asksAgainAQuarterOfAnHourAfterSuccess() throws {
        #expect(OpsRefresh.next(after: try report(age: 0, failed: false), now: now) == now + 15 * 60)
    }

    @Test(arguments: [(10, 5), (40, 10), (60, 15), (100, 25), (180, 30), (24 * 60, 30)] as [(Double, Double)])
    func triesAgainSoonerWhileTheFiguresAreFresh(_ ageMinutes: Double, _ retryMinutes: Double) throws {
        let state = try report(age: ageMinutes * 60, failed: true)
        #expect(OpsRefresh.next(after: state, now: now) == now + retryMinutes * 60)
    }

    @Test func waitsForThePersonWhereOnlyTheyCanHelp() {
        #expect(OpsRefresh.next(after: .notConnected, now: now) == nil)
        #expect(OpsRefresh.next(after: .accessEnded, now: now) == now + 6 * 3600)
        #expect(OpsRefresh.next(after: .tooOld, now: now) == now + 6 * 3600)
        #expect(OpsRefresh.next(after: .waiting, now: now) == now + 5 * 60)
    }

    @Test func figuresTurnOutOfDateAfterTwoHours() {
        let report = OpsReport(snapshot: .sample(now: now), fetchedAt: now, refreshFailed: false)
        #expect(!report.isStale(at: now + 2 * 3600 - 1))
        #expect(report.isStale(at: now + 2 * 3600))
    }

    @Test func theWidgetChangesItsLookWhenTheFiguresTurnOld() throws {
        // Fetched 100 minutes ago and the refresh failed: the figures turn
        // old in 20 minutes, before the next try in 25.
        #expect(OpsRefresh.entryDates(for: try report(age: 100 * 60, failed: true), now: now) == [now, now + 20 * 60])
        // A load is due in 15 minutes; should it not come, the look still
        // changes after two hours.
        #expect(OpsRefresh.entryDates(for: try report(age: 0, failed: false), now: now) == [now, now + 2 * 3600])
        #expect(OpsRefresh.entryDates(for: try report(age: 3 * 3600, failed: true), now: now) == [now])
        #expect(OpsRefresh.entryDates(for: .accessEnded, now: now) == [now])
    }
}

@Suite struct WidgetAccessTests {
    @Test func connectingStoresTheOriginAndSaysWhichToken() {
        let credentials = Credentials()
        let access = WidgetAccess(config: production, credentials: credentials)
        #expect(access.handle(.status) == (.widgetAccess(tokenId: nil), false))
        #expect(access.handle(.connect(opsToken)) == (.widgetAccess(tokenId: opsToken.id), true))
        #expect(credentials.stored == OpsCredential(config: production, token: opsToken))
        #expect(access.handle(.status) == (.widgetAccess(tokenId: opsToken.id), false))
        #expect(access.handle(.connect(otherToken)).reply == .widgetAccess(tokenId: otherToken.id))
    }

    @Test func aTokenForAnotherServerIsNoConnectionHere() {
        let credentials = Credentials(OpsCredential(config: localServer, token: opsToken))
        let access = WidgetAccess(config: production, credentials: credentials)
        #expect(access.handle(.status).reply == .widgetAccess(tokenId: nil))
    }

    @Test func disconnectingForgetsTheTokenAndReloadsTheWidget() {
        let credentials = Credentials(OpsCredential(config: production, token: opsToken))
        let access = WidgetAccess(config: production, credentials: credentials)
        #expect(access.handle(.disconnect) == (.widgetAccess(tokenId: nil), true))
        #expect(credentials.stored == nil)
    }

    @Test func aKeychainThatFailsIsSaidToFail() {
        let access = WidgetAccess(config: production, credentials: Credentials(locked: true))
        #expect(access.handle(.status) == (.refused(.failed), false))
        #expect(access.handle(.connect(opsToken)) == (.refused(.failed), true))
        #expect(access.handle(.disconnect) == (.refused(.failed), true))
    }
}

@Suite struct AppLinkTests {
    @Test func theWidgetOpensTheAdminPageOfTheShellsOrigin() throws {
        #expect(AppLink.page(for: AppLink.admin, at: production)?.absoluteString == "https://www.consens.io/admin")
        #expect(AppLink.page(for: AppLink.admin, at: localServer)?.absoluteString == "http://localhost:8000/admin")
        let link = try #require(URL(string: "CONSENS://Admin/"))
        let page = try #require(AppLink.page(for: link, at: production))
        #expect(HostPolicy(config: production).target(for: page, mainFrame: true) == .shell)
    }

    @Test(arguments: [
        "consens://app", "consens://admin/users", "consens://admin?next=https://evil.example", "consens://admin#x",
        "consens://user@admin", "consens://admin:8000", "consens:admin", "https://www.consens.io/admin",
        "consens://evil.example/admin", "other://admin",
    ])
    func opensNoOtherLink(_ link: String) throws {
        #expect(AppLink.page(for: try #require(URL(string: link)), at: production) == nil)
    }
}

@Suite struct OpsKeychainGroupTests {
    /// The group starts with the team's prefix; a simulator build without a
    /// team gets Xcode's stand-in.
    @Test(arguments: ["LGQH8TJ4BQ.io.consens.app.shared", "FAKETEAMID.io.consens.app.shared"])
    func takesTheGroupTheBuildNamed(_ value: String) throws {
        #expect(try OpsKeychainGroup.resolve(infoValue: value) == value)
    }

    @Test(
        arguments: [
            nil, "", "$(AppIdentifierPrefix)io.consens.app.shared", "$(CONSENS_KEYCHAIN_GROUP)",
            "io.consens.app .shared",
        ] as [String?])
    func refusesABrokenBuild(_ value: String?) {
        #expect(throws: OpsKeychainGroup.Unusable(value: value)) { try OpsKeychainGroup.resolve(infoValue: value) }
    }

    @Test func refusesAnythingButText() {
        #expect(throws: OpsKeychainGroup.Unusable(value: nil)) { try OpsKeychainGroup.resolve(infoValue: 42) }
    }
}

@Suite struct FileSnapshotCacheTests {
    @Test func keepsOneSnapshotAndForgetsIt() throws {
        let folder = FileManager.default.temporaryDirectory.appending(
            path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let cache = FileSnapshotCache(folder: folder)
        #expect(cache.load() == nil)
        let stored = OpsCachedSnapshot(
            origin: production.origin, tokenID: opsToken.id, fetchedAt: Date(timeIntervalSince1970: 1_797_863_525),
            body: try OpsFixture.data("snapshot"))
        try cache.save(stored)
        #expect(cache.load() == stored)
        #expect(cache.load()?.snapshot(for: OpsCredential(config: production, token: opsToken))?.answers24h == 39)
        try cache.delete()
        try cache.delete()
        #expect(cache.load() == nil)
    }

    @Test func keepsThePauseApartFromTheSnapshot() throws {
        let folder = FileManager.default.temporaryDirectory.appending(
            path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let cache = FileSnapshotCache(folder: folder)
        #expect(cache.loadPause() == nil)
        let pause = OpsPause(origin: production.origin, until: Date(timeIntervalSince1970: 1_797_864_125))
        try cache.savePause(pause)
        try cache.delete()
        #expect(cache.loadPause() == pause)
        try cache.savePause(nil)
        try cache.savePause(nil)
        #expect(cache.loadPause() == nil)
    }
}

@Suite struct OpsFormatTests {
    let english = Locale(identifier: "en_US")
    let german = Locale(identifier: "de_DE")

    @Test(arguments: [
        (0, "0", "0"), (412, "412", "412"), (1840, "1,840", "1.840"), (9999, "9,999", "9.999"),
        (12_345, "12K", "12.345"), (1_234_567, "1.2M", "1,2 Mio."),
    ])
    func writesACountAsItFits(_ value: Int, _ inEnglish: String, _ inGerman: String) {
        #expect(OpsFormat.count(value, locale: english) == inEnglish)
        #expect(OpsFormat.count(value, locale: german).replacingOccurrences(of: "\u{a0}", with: " ") == inGerman)
    }

    @Test(arguments: [
        (7, "7", "7"), (1234, "1234", "1234"), (9999, "9999", "9999"), (12_345, "12K", "12.345"),
        (1_234_567, "1.2M", "1,2 Mio."),
    ])
    func writesACountTightWithoutASeparator(_ value: Int, _ inEnglish: String, _ inGerman: String) {
        #expect(OpsFormat.tightCount(value, locale: english) == inEnglish)
        #expect(OpsFormat.tightCount(value, locale: german).replacingOccurrences(of: "\u{a0}", with: " ") == inGerman)
    }

    @Test(arguments: [
        (0, "€0", "0 €"), (4_000, "< €0.01", "< 0,01 €"), (4_210_000, "€4.21", "4,21 €"),
        (99_994_000, "€99.99", "99,99 €"), (123_456_000, "€123", "123 €"), (4_210_500_000, "€4,210", "4.210 €"),
        (123_456_700_000, "€123K", "123.457 €"),
    ])
    func writesCostsInEurosAsTheyMatter(_ microEuros: Int, _ inEnglish: String, _ inGerman: String) {
        let spend = OpsSnapshot.Spend(microEuros: microEuros)
        #expect(OpsFormat.euros(spend, locale: english) == inEnglish)
        #expect(OpsFormat.euros(spend, locale: german).replacingOccurrences(of: "\u{a0}", with: " ") == inGerman)
    }

    @Test(arguments: [
        (1840, 1510, "+22%", "+22 %"), (95, 100, "-5%", "-5 %"), (1004, 1000, "0%", "0 %"),
        (1099, 100, "+999%", "+999 %"),
    ])
    func writesAChangeWithItsSign(_ value: Int, _ before: Int, _ inEnglish: String, _ inGerman: String) throws {
        let change = try #require(OpsSnapshot.Change(value, before: before))
        #expect(OpsFormat.change(change, locale: english) == inEnglish)
        #expect(OpsFormat.change(change, locale: german).replacingOccurrences(of: "\u{a0}", with: " ") == inGerman)
    }

    @Test func writesAPositionToATenth() {
        #expect(OpsFormat.position(14.2, locale: english) == "14.2")
        #expect(OpsFormat.position(15, locale: german) == "15,0")
    }
}

final class Credentials: OpsCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: OpsCredential?
    private let locked: Bool

    init(_ value: OpsCredential? = nil, locked: Bool = false) {
        self.value = value
        self.locked = locked
    }

    var stored: OpsCredential? { lock.withLock { value } }

    func load() throws -> OpsCredential? {
        try check()
        return stored
    }

    func save(_ credential: OpsCredential) throws {
        try check()
        lock.withLock { value = credential }
    }

    func delete() throws {
        try check()
        lock.withLock { value = nil }
    }

    /// As the Keychain answers before the first unlock.
    private func check() throws {
        if locked { throw KeychainCredentialStore.Failure(status: errSecInteractionNotAllowed) }
    }
}

final class Cache: OpsSnapshotCache, @unchecked Sendable {
    private let lock = NSLock()
    private var value: OpsCachedSnapshot?
    private var paused: OpsPause?

    init(_ value: OpsCachedSnapshot? = nil, pause: OpsPause? = nil) {
        self.value = value
        paused = pause
    }

    var stored: OpsCachedSnapshot? { lock.withLock { value } }
    var pause: OpsPause? { lock.withLock { paused } }
    func load() -> OpsCachedSnapshot? { stored }
    func save(_ cached: OpsCachedSnapshot) throws { lock.withLock { value = cached } }
    func delete() throws { lock.withLock { value = nil } }
    func loadPause() -> OpsPause? { pause }
    func savePause(_ pause: OpsPause?) throws { lock.withLock { paused = pause } }
}

/// The server, as the widget's transport sees it.
final class Server: @unchecked Sendable {
    private let lock = NSLock()
    private var asked: [URLRequest] = []
    private let answer: Result<(Data, HTTPURLResponse), URLError>

    init(status: Int, body: Data = Data(), headers: [String: String] = [:]) {
        let url = URL(string: "https://www.consens.io/api/admin/ops-snapshot")!
        answer = .success(
            (body, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers)!))
    }

    init(failing error: URLError) {
        answer = .failure(error)
    }

    var requests: [URLRequest] { lock.withLock { asked } }

    var fetch: OpsTransport.Fetch {
        { [self] request in
            lock.withLock { asked.append(request) }
            return try answer.get()
        }
    }
}
