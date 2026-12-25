import Foundation
import Testing

@testable import ConsensKit

/// The snapshot fixtures are the contract with the server
/// (`GET /api/admin/ops-snapshot`, docs/ios-app.md, "Das Widget").
@Suite struct OpsSnapshotTests {
    @Test func readsTheServersSnapshot() throws {
        let snapshot = try OpsSnapshot.decode(try OpsFixture.data("snapshot"))
        #expect(snapshot.generatedAt == Date(timeIntervalSince1970: 1_797_863_525))
        #expect(snapshot.running == 2)
        #expect(snapshot.hours.count == 24)
        #expect(snapshot.hours.first?.start == Date(timeIntervalSince1970: 1_797_778_800))
        #expect(
            snapshot.hours.last
                == .init(start: Date(timeIntervalSince1970: 1_797_861_600), chats: 2, watches: 1, failed: 0))
        #expect(snapshot.previous24h == .init(chats: 33, watches: 31, failed: 1))
        #expect(snapshot.people == .init(total: 412, active24h: 17, signups24h: 3, signups7d: 11, paid: 9))
        #expect(snapshot.activeWatches == 23)
        #expect(
            snapshot.attention == [
                .init(kind: .answersFailed, count: 2), .init(kind: .watchesFailing, count: 2),
                .init(kind: .reportedPages, count: 1),
            ])
        #expect(snapshot.spend == .init(microEuros: 4_210_000))
        #expect(
            snapshot.search
                == .init(
                    week: .init(impressions: 1840, clicks: 96, position: 14.2),
                    previousWeek: .init(impressions: 1510, clicks: 81, position: 15.0)))
    }

    @Test func costsAndSearchAreLeftOutWhereTheServerHasNoReading() throws {
        for value in [nil, NSNull()] as [Any?] {
            var json = try OpsFixture.object("snapshot")
            json.root["spend"] = value
            json.root["seo"] = value
            let snapshot = try OpsSnapshot.decode(try json.data())
            #expect(snapshot.spend == nil && snapshot.search == nil)
            #expect(snapshot.answers24h == 39)
        }
    }

    @Test(arguments: [
        #"{"unit": "micro_usd", "last_24h": 4210000}"#, #"{"unit": "micro_eur", "last_24h": -1}"#,
        #"{"unit": "micro_eur", "last_24h": "4.21"}"#, #"{"unit": "micro_eur"}"#, #"{"last_24h": 4210000}"#, "4.21",
    ])
    func aCostItCannotReadIsLeftOut(_ spend: String) throws {
        var json = try OpsFixture.object("snapshot")
        json.root["spend"] = try JSONSerialization.jsonObject(with: Data(spend.utf8), options: .fragmentsAllowed)
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.spend == nil)
        #expect(snapshot.search != nil)
    }

    @Test func searchCanDoWithoutTheWeekBeforeAndAPosition() throws {
        var json = try OpsFixture.object("snapshot")
        json.root["seo"] = [
            "week": ["impressions": 1840, "clicks": 96, "position": NSNull()], "previous_week": NSNull(),
        ]
        let search = try #require(try OpsSnapshot.decode(try json.data()).search)
        #expect(search == .init(week: .init(impressions: 1840, clicks: 96, position: nil), previousWeek: nil))
        #expect(search.impressionsChange == nil)
        json.root["seo"] = ["week": ["impressions": 1840, "clicks": 96, "position": 0]]
        #expect(try OpsSnapshot.decode(try json.data()).search?.week.position == nil)
    }

    @Test(arguments: [
        #"{"week": {"impressions": -1, "clicks": 96}}"#, #"{"week": {"clicks": 96}}"#, #"{"week": "1840"}"#,
        #"{"previous_week": {"impressions": 1, "clicks": 1}}"#, "[]",
    ])
    func searchFiguresItCannotReadAreLeftOut(_ seo: String) throws {
        var json = try OpsFixture.object("snapshot")
        json.root["seo"] = try JSONSerialization.jsonObject(with: Data(seo.utf8), options: .fragmentsAllowed)
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.search == nil)
        #expect(snapshot.spend != nil)
    }

    @Test(arguments: [(1840, 1510, 22), (1510, 1840, -18), (96, 96, 0), (5, 0, nil)] as [(Int, Int, Int?)])
    func comparesImpressionsWithTheWeekBefore(_ week: Int, _ before: Int, _ percent: Int?) {
        let search = OpsSnapshot.Search(
            week: .init(impressions: week, clicks: 0, position: nil),
            previousWeek: .init(impressions: before, clicks: 0, position: nil))
        #expect(search.impressionsChange?.percent == percent)
    }

    @Test func comparesTheAnswersWithTheDayBefore() throws {
        // 39 answers against 33: 18.2 % more.
        #expect(try OpsSnapshot.decode(try OpsFixture.data("snapshot")).answersChange?.percent == 18)
        // The quiet day follows a day without answers: nothing to compare.
        #expect(try OpsSnapshot.decode(try OpsFixture.data("quiet")).answersChange == nil)
    }

    /// Whole percent, rounded half away from zero; nothing to compare with
    /// before zero, and too little to compare with past +999 %, as when the
    /// server has counted for less than two days.
    @Test(
        arguments: [
            (39, 33, 18), (33, 39, -15), (0, 12, -100), (5, 5, 0), (201, 200, 1), (199, 200, -1), (1099, 100, 999),
            (1100, 100, nil), (40, 2, nil), (5, 0, nil), (0, 0, nil),
        ] as [(Int, Int, Int?)])
    func aChangeIsWholePercentWithinReason(_ value: Int, _ before: Int, _ percent: Int?) {
        #expect(OpsSnapshot.Change(value, before: before)?.percent == percent)
    }

    @Test(arguments: [nil, "null", #"{"chats": -1, "watches": 0, "failed": 0}"#, #"{"chats": 5}"#, #""33""#])
    func aDayBeforeItCannotReadIsLeftOut(_ previous: String?) throws {
        var json = try OpsFixture.object("snapshot")
        json["answers", "previous_24h"] = try previous.map {
            try JSONSerialization.jsonObject(with: Data($0.utf8), options: .fragmentsAllowed)
        }
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.previous24h == nil && snapshot.answersChange == nil)
        #expect(snapshot.answers24h == 39 && snapshot.spend != nil)
    }

    @Test func worksOutWhatTheWidgetShows() throws {
        let snapshot = try OpsSnapshot.decode(try OpsFixture.data("snapshot"))
        #expect(snapshot.answers24h == 39)
        #expect(snapshot.watchRuns24h == 34)
        #expect(snapshot.failed24h == 2)
        #expect(snapshot.limited24h == 2)
        #expect(snapshot.peakHour?.start == Date(timeIntervalSince1970: 1_797_850_800))
        #expect(snapshot.peakHour?.chats == 6)
        #expect(snapshot.hourScale == 6)
        #expect(snapshot.attentionCount == 5)
        #expect(!snapshot.isIdle)
    }

    @Test func readsTheLastSevenDays() throws {
        let snapshot = try OpsSnapshot.decode(try OpsFixture.data("snapshot"))
        let days = try #require(snapshot.days)
        #expect(days.map(\.chats) == [22, 27, 35, 30, 26, 20, 32] && days.map(\.failed) == [0, 1, 0, 0, 0, 2, 1])
        #expect(snapshot.answers7d == 192)
        // Monday, 21 December 2026, whatever the phone's zone.
        let last = OpsSnapshot.Day.calendar.dateComponents([.year, .month, .day, .weekday], from: days[6].date)
        #expect(last == DateComponents(year: 2026, month: 12, day: 21, weekday: 2))
    }

    /// The large widget draws the hours then, as before.
    @Test(arguments: ["missing", "short", "gap", "negative", "notADate"])
    func aWeekItCannotReadIsLeftOut(_ breakage: String) throws {
        var json = try OpsFixture.object("snapshot")
        var days = json.array("answers.days").compactMap { $0 as? [String: Any] }
        switch breakage {
        case "short": days.removeFirst()
        case "gap": days[0]["day"] = "2026-12-13"
        case "negative": days[2]["chats"] = -1
        case "notADate": days[6]["day"] = "today"
        default: break
        }
        json["answers", "days"] = breakage == "missing" ? nil : days
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.days == nil && snapshot.answers7d == nil && snapshot.answers24h == 39)
    }

    /// Meeting the daily limit is neither a failure nor a bar of the chart.
    @Test func theDailyLimitIsNoFailure() throws {
        var json = try OpsFixture.object("quiet")
        json["answers.hours", 4, "limited"] = 3
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.limited24h == 3 && snapshot.failed24h == 0 && snapshot.hourScale == 1)
        #expect(!snapshot.isIdle)
    }

    @Test func aServerThatDoesNotCountTheLimitStillReads() throws {
        var json = try OpsFixture.object("snapshot")
        for index in 0..<OpsSnapshot.hourCount { json["answers.hours", index, "limited"] = nil }
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.limited24h == 0 && snapshot.failed24h == 2)
    }

    @Test func aQuietDayIsIdleAndDrawsFlat() throws {
        let snapshot = try OpsSnapshot.decode(try OpsFixture.data("quiet"))
        #expect(snapshot.isIdle)
        #expect(snapshot.peakHour == nil)
        #expect(snapshot.hourScale == 1)
        #expect(snapshot.attention.isEmpty)
    }

    @Test func theLatestOfEqualHoursIsThePeak() throws {
        var json = try OpsFixture.object("snapshot")
        json["answers.hours", 3, "chats"] = 6
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.peakHour?.start == Date(timeIntervalSince1970: 1_797_850_800))
    }

    @Test func ignoresFieldsAndKindsItDoesNotKnow() throws {
        var json = try OpsFixture.object("snapshot")
        json.root["revenue"] = ["today": 12]
        json["people", "trial"] = 4
        json["answers.hours", 0, "tokens"] = 1000
        json.root["attention"] = [
            ["kind": "billing_failing", "count": 5], ["kind": "watches_overdue", "count": 1, "oldest": "x"],
            ["kind": "reported_pages", "count": 0],
        ]
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.attention == [.init(kind: .watchesOverdue, count: 1)])
        #expect(snapshot.attentionCount == 1)
    }

    @Test func anotherSchemaIsANewerServerWhateverItsShape() throws {
        #expect(throws: OpsSnapshot.Problem.schema(2)) { try OpsSnapshot.decode(try OpsFixture.data("newer-schema")) }
        var json = try OpsFixture.object("snapshot")
        json.root["schema"] = 0
        #expect(throws: OpsSnapshot.Problem.schema(0)) { try OpsSnapshot.decode(try json.data()) }
    }

    @Test(arguments: OpsBreakage.allCases)
    func refusesWhatWouldDrawAWrongPicture(_ breakage: OpsBreakage) throws {
        var json = try OpsFixture.object("snapshot")
        breakage.apply(to: &json)
        #expect(throws: OpsSnapshot.Problem.malformed, "\(breakage)") { try OpsSnapshot.decode(try json.data()) }
    }

    @Test func readsInstantsWithFractionsAndOffsets() throws {
        var json = try OpsFixture.object("snapshot")
        json.root["generated_at"] = "2026-12-21T15:32:05.250+01:00"
        let snapshot = try OpsSnapshot.decode(try json.data())
        #expect(snapshot.generatedAt == Date(timeIntervalSince1970: 1_797_863_525.25))
    }

    @Test func theGallerySampleEndsInTheCurrentHourAndPassesTheChecks() throws {
        let now = Date(timeIntervalSince1970: 1_797_863_525)
        let sample = OpsSnapshot.sample(now: now)
        #expect(sample.hours.last?.start == Date(timeIntervalSince1970: 1_797_861_600))
        #expect(sample.answers24h > 0 && !sample.attention.isEmpty)
        #expect(sample.answersChange != nil && sample.days != nil)
        #expect(sample.spend != nil && sample.search?.impressionsChange != nil)
        #expect(sample.generatedAt == now)
    }
}

enum OpsBreakage: String, CaseIterable, CustomTestStringConvertible, Sendable {
    case anHourMissing, anHourTooMany, aNegativeCount, aNegativeAttention, hoursOutOfOrder, notAnInstant
    case noPeople, aCountAsText, noSchema

    var testDescription: String { rawValue }

    func apply(to json: inout OpsJSON) {
        switch self {
        case .anHourMissing:
            json["answers", "hours"] = Array(json.array("answers.hours").dropFirst())
        case .anHourTooMany:
            json["answers", "hours"] =
                json.array("answers.hours") + [
                    ["start": "2026-12-21T15:00:00Z", "chats": 1, "watches": 0, "failed": 0]
                ]
        case .aNegativeCount:
            json["answers.hours", 5, "failed"] = -1
        case .aNegativeAttention:
            json.root["attention"] = [["kind": "watches_failing", "count": -2]]
        case .hoursOutOfOrder:
            var hours = json.array("answers.hours")
            hours.swapAt(3, 4)
            json["answers", "hours"] = hours
        case .notAnInstant:
            json["answers.hours", 0, "start"] = "yesterday"
        case .noPeople:
            json.root["people"] = nil
        case .aCountAsText:
            json["watches", "active"] = "23"
        case .noSchema:
            json.root["schema"] = nil
        }
    }
}

/// A fixture as a mutable JSON tree, for the cases built from it.
struct OpsJSON {
    var root: [String: Any]

    func data() throws -> Data { try JSONSerialization.data(withJSONObject: root) }

    func array(_ path: String) -> [Any] {
        let (outer, inner) = Self.split(path)
        return (root[outer] as? [String: Any])?[inner] as? [Any] ?? []
    }

    subscript(object: String, key: String) -> Any? {
        get { (root[object] as? [String: Any])?[key] }
        set {
            var nested = root[object] as? [String: Any] ?? [:]
            nested[key] = newValue
            root[object] = nested
        }
    }

    /// One field of one entry of a nested list: `json["answers.hours", 3, "chats"]`.
    subscript(path: String, index: Int, key: String) -> Any? {
        get { (array(path)[index] as? [String: Any])?[key] }
        set {
            let (outer, inner) = Self.split(path)
            var list = array(path)
            var entry = list[index] as? [String: Any] ?? [:]
            entry[key] = newValue
            list[index] = entry
            self[outer, inner] = list
        }
    }

    private static func split(_ path: String) -> (String, String) {
        let parts = path.split(separator: ".", maxSplits: 1).map(String.init)
        return (parts[0], parts[1])
    }
}

enum OpsFixture {
    static func data(_ name: String) throws -> Data {
        let url = try #require(
            Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures/ops-snapshot"))
        return try Data(contentsOf: url)
    }

    static func object(_ name: String) throws -> OpsJSON {
        OpsJSON(root: try #require(try JSONSerialization.jsonObject(with: data(name)) as? [String: Any]))
    }
}
