import Foundation

/// What is going on at consens, as the owner's widget shows it: one answer of
/// `GET /api/admin/ops-snapshot` (docs/ios-app.md, "Das Widget"), checked.
///
/// The server keeps changing while an installed widget stays as it is, so
/// the reading is tolerant where it can be (unknown fields and attention
/// kinds go unseen, an unreadable cost or search figure is left out) and
/// strict where a figure would otherwise lie (24 consecutive hours, no
/// negative counts). Another `schema` is a shape this widget does not know:
/// it says so instead of guessing.
public struct OpsSnapshot: Equatable, Sendable {
    public static let schema = 1
    public static let hourCount = 24
    public static let dayCount = 7

    public let generatedAt: Date
    /// Agent turns running right now.
    public let running: Int
    /// The last 24 hours, oldest first; the last is the current hour (UTC).
    public let hours: [Hour]
    /// The same counts for the 24 hours before `hours`; nil where the
    /// server has none to give.
    public let previous24h: Totals?
    /// The last seven calendar days, oldest first; the last is today, still
    /// under way. Nil from a server that has none to give.
    public let days: [Day]?
    public let people: People
    public let activeWatches: Int
    /// What needs the owner, most important first, as the server ranks it.
    public let attention: [Attention]
    /// Nil where the server has no reading.
    public let spend: Spend?
    public let search: Search?

    public struct Hour: Equatable, Sendable {
        public let start: Date
        /// Completed answers to people.
        public let chats: Int
        /// Completed watch runs.
        public let watches: Int
        /// Turns that broke.
        public let failed: Int
        /// Turns that met their account's empty daily allowance: the limit
        /// at work, nothing broken.
        public let limited: Int

        public init(start: Date, chats: Int, watches: Int, failed: Int, limited: Int = 0) {
            self.start = start
            self.chats = chats
            self.watches = watches
            self.failed = failed
            self.limited = limited
        }
    }

    /// One calendar day of the owner's, counted as `Hour` counts one hour.
    public struct Day: Equatable, Sendable {
        /// Midnight UTC of the date the server names: the date is what
        /// counts, so read it in UTC (`calendar`), whatever the phone's zone.
        public let date: Date
        /// Completed answers to people.
        public let chats: Int
        /// Turns that broke.
        public let failed: Int

        public static let calendar: Calendar = {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = .gmt
            return calendar
        }()

        public init(date: Date, chats: Int, failed: Int) {
            self.date = date
            self.chats = chats
            self.failed = failed
        }
    }

    /// What a span of hours counted, as `Hour` does for one.
    public struct Totals: Equatable, Sendable {
        public let chats: Int
        public let watches: Int
        public let failed: Int

        public init(chats: Int, watches: Int, failed: Int) {
            self.chats = chats
            self.watches = watches
            self.failed = failed
        }
    }

    /// A figure against the same figure of the span before it, in whole
    /// percent: +18, -12, 0.
    public struct Change: Equatable, Sendable {
        /// Past this the span before held too little to compare with, as in
        /// the first days of a new count: the change would only say that.
        public static let largest = 999

        public let percent: Int

        /// Nil when there is nothing before to compare with, or too little.
        public init?(_ value: Int, before: Int) {
            guard before > 0 else { return nil }
            let percent = (Double(value - before) / Double(before) * 100).rounded()
            guard percent <= Double(Self.largest) else { return nil }
            self.percent = Int(percent)
        }
    }

    public struct People: Equatable, Sendable {
        public let total: Int
        public let active24h: Int
        public let signups24h: Int
        public let signups7d: Int
        public let paid: Int

        public init(total: Int, active24h: Int, signups24h: Int, signups7d: Int, paid: Int) {
            self.total = total
            self.active24h = active24h
            self.signups24h = signups24h
            self.signups7d = signups7d
            self.paid = paid
        }
    }

    public struct Attention: Equatable, Sendable {
        public let kind: AttentionKind
        public let count: Int

        public init(kind: AttentionKind, count: Int) {
            self.kind = kind
            self.count = count
        }
    }

    /// The kinds this widget can put into words. The server may name more;
    /// those stay in the admin page.
    public enum AttentionKind: String, CaseIterable, Sendable {
        case tasksUnhealthy = "tasks_unhealthy"
        case answersFailed = "answers_failed"
        case watchesFailing = "watches_failing"
        case watchesOverdue = "watches_overdue"
        case reportedPages = "reported_pages"
        case topicsFailing = "topics_failing"
        case seoPulseFailed = "seo_pulse_failed"
    }

    /// What all accounts together were charged for model use in the last 24
    /// hours.
    public struct Spend: Equatable, Sendable {
        /// Millionths of a euro, as the server counts them: whole numbers
        /// keep a sum of many small charges exact.
        public let microEuros: Int

        public init(microEuros: Int) {
            self.microEuros = microEuros
        }

        public var euros: Decimal { Decimal(microEuros) / 1_000_000 }
    }

    /// Google's search figures of the last reported week and the one before.
    public struct Search: Equatable, Sendable {
        public let week: SearchWeek
        public let previousWeek: SearchWeek?

        public init(week: SearchWeek, previousWeek: SearchWeek?) {
            self.week = week
            self.previousWeek = previousWeek
        }

        /// Impressions against the week before; nil without a week before
        /// that had any.
        public var impressionsChange: Change? {
            previousWeek.flatMap { Change(week.impressions, before: $0.impressions) }
        }
    }

    public struct SearchWeek: Equatable, Sendable {
        public let impressions: Int
        public let clicks: Int
        /// The average position in the results, 1 the top; nil when Google
        /// reported none.
        public let position: Double?

        public init(impressions: Int, clicks: Int, position: Double?) {
            self.impressions = impressions
            self.clicks = clicks
            self.position = position
        }
    }

    public enum Problem: Error, Equatable, Sendable {
        /// Another schema: the server is newer than this widget.
        case schema(Int)
        /// Not the shape schema 1 promises.
        case malformed
    }

    public init(
        generatedAt: Date, running: Int, hours: [Hour], previous24h: Totals? = nil, days: [Day]? = nil,
        people: People, activeWatches: Int, attention: [Attention], spend: Spend? = nil, search: Search? = nil
    ) throws(Problem) {
        let weeks = [search?.week, search?.previousWeek].compactMap { $0 }
        let before = previous24h.map { [$0.chats, $0.watches, $0.failed] } ?? []
        let counts =
            [running, activeWatches, people.total, people.active24h, people.signups24h, people.signups7d, people.paid]
            + hours.flatMap { [$0.chats, $0.watches, $0.failed, $0.limited] } + before + attention.map(\.count)
            + [spend?.microEuros ?? 0] + weeks.flatMap { [$0.impressions, $0.clicks] }
        guard hours.count == Self.hourCount, counts.allSatisfy({ $0 >= 0 }),
            weeks.allSatisfy({ ($0.position ?? 1) >= 1 }), Self.steps(hours.map(\.start))
        else { throw .malformed }
        self.generatedAt = generatedAt
        self.running = running
        self.hours = hours
        self.previous24h = previous24h
        self.days = days.flatMap { Self.isWeek($0) ? $0 : nil }
        self.people = people
        self.activeWatches = activeWatches
        self.attention = attention.filter { $0.count > 0 }
        self.spend = spend
        self.search = search
    }

    /// One answer's body, as the server sent it.
    public static func decode(_ data: Data) throws(Problem) -> OpsSnapshot {
        let decoder = JSONDecoder()
        guard let version = try? decoder.decode(Version.self, from: data) else { throw .malformed }
        guard version.schema == schema else { throw .schema(version.schema) }
        guard let wire = try? decoder.decode(Wire.self, from: data) else { throw .malformed }
        return try wire.snapshot()
    }

    /// Consecutive hours, oldest first: a gap or a reordering would put a
    /// bar under the wrong hour.
    private static func steps(_ dates: [Date]) -> Bool {
        zip(dates, dates.dropFirst()).allSatisfy { $1.timeIntervalSince($0) == 3600 }
    }

    /// Seven days in a row without a negative count; anything else is no
    /// week to draw.
    private static func isWeek(_ days: [Day]) -> Bool {
        days.count == dayCount && days.allSatisfy { $0.chats >= 0 && $0.failed >= 0 }
            && zip(days, days.dropFirst()).allSatisfy { $1.date.timeIntervalSince($0.date) == 86_400 }
    }

    private struct Version: Decodable {
        let schema: Int
    }

    private struct Wire: Decodable {
        struct Answers: Decodable {
            let running: Int
            let hours: [WireHour]
            let previous24h: Lenient<WireTotals>?
            let days: Lenient<[WireDay]>?

            enum CodingKeys: String, CodingKey {
                case running, hours, days
                case previous24h = "previous_24h"
            }
        }

        struct WireHour: Decodable {
            let start: String
            let chats: Int
            let watches: Int
            let failed: Int
            /// Missing from a server that still counts these as failed.
            let limited: Int?
        }

        struct WireDay: Decodable {
            let day: String
            let chats: Int
            let failed: Int

            var value: Day? {
                Instant.parse(day + "T00:00:00Z").map { Day(date: $0, chats: chats, failed: failed) }
            }
        }

        struct WireTotals: Decodable {
            let chats: Int
            let watches: Int
            let failed: Int

            /// A count below zero makes the comparison meaningless, not the
            /// snapshot: it is left out like a missing one.
            var totals: Totals? {
                [chats, watches, failed].allSatisfy { $0 >= 0 }
                    ? Totals(chats: chats, watches: watches, failed: failed) : nil
            }
        }

        struct WirePeople: Decodable {
            let total: Int
            let active24h: Int
            let signups24h: Int
            let signups7d: Int
            let paid: Int

            enum CodingKeys: String, CodingKey {
                case total, paid
                case active24h = "active_24h"
                case signups24h = "signups_24h"
                case signups7d = "signups_7d"
            }
        }

        struct Watches: Decodable {
            let active: Int
        }

        struct WireAttention: Decodable {
            let kind: String
            let count: Int
        }

        struct WireSpend: Decodable {
            let unit: String
            let last24h: Int

            enum CodingKeys: String, CodingKey {
                case unit
                case last24h = "last_24h"
            }

            /// Only a unit this widget can convert; another one is as good
            /// as no reading.
            var spend: Spend? {
                unit == "micro_eur" && last24h >= 0 ? Spend(microEuros: last24h) : nil
            }
        }

        struct WireSearch: Decodable {
            let week: WireWeek
            let previousWeek: Lenient<WireWeek>?

            enum CodingKeys: String, CodingKey {
                case week
                case previousWeek = "previous_week"
            }

            var search: Search? {
                week.week.map { Search(week: $0, previousWeek: previousWeek?.value?.week) }
            }
        }

        struct WireWeek: Decodable {
            let impressions: Int
            let clicks: Int
            let position: Double?

            var week: SearchWeek? {
                guard impressions >= 0, clicks >= 0 else { return nil }
                return SearchWeek(
                    impressions: impressions, clicks: clicks, position: position.flatMap { $0 >= 1 ? $0 : nil })
            }
        }

        let generatedAt: String
        let answers: Answers
        let people: WirePeople
        let watches: Watches
        let attention: [WireAttention]
        let spend: Lenient<WireSpend>?
        let seo: Lenient<WireSearch>?

        enum CodingKeys: String, CodingKey {
            case answers, people, watches, attention, spend, seo
            case generatedAt = "generated_at"
        }

        func snapshot() throws(Problem) -> OpsSnapshot {
            guard let generated = Instant.parse(generatedAt) else { throw .malformed }
            var hours: [Hour] = []
            for hour in answers.hours {
                guard let start = Instant.parse(hour.start) else { throw .malformed }
                hours.append(
                    Hour(
                        start: start, chats: hour.chats, watches: hour.watches, failed: hour.failed,
                        limited: hour.limited ?? 0))
            }
            guard attention.allSatisfy({ $0.count >= 0 }) else { throw .malformed }
            return try OpsSnapshot(
                generatedAt: generated, running: answers.running, hours: hours,
                previous24h: answers.previous24h?.value?.totals,
                days: answers.days?.value?.compactMap(\.value),
                people: People(
                    total: people.total, active24h: people.active24h, signups24h: people.signups24h,
                    signups7d: people.signups7d, paid: people.paid),
                activeWatches: watches.active,
                attention: attention.compactMap { item in
                    AttentionKind(rawValue: item.kind).map { Attention(kind: $0, count: item.count) }
                },
                spend: spend?.value?.spend, search: seo?.value?.search)
        }
    }
}

/// A figure the widget can do without: one that does not read is left out
/// instead of costing the whole snapshot.
private struct Lenient<Value: Decodable>: Decodable {
    let value: Value?

    init(from decoder: any Decoder) throws {
        value = try? Value(from: decoder)
    }
}

/// The server's times: ISO 8601 instants, with or without fractions of a
/// second.
enum Instant {
    static func parse(_ value: String) -> Date? {
        (try? Date(value, strategy: .iso8601))
            ?? (try? Date(value, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
    }
}

extension OpsSnapshot {
    /// Completed answers to people in the last 24 hours: the widget's hero.
    public var answers24h: Int { hours.reduce(0) { $0 + $1.chats } }
    public var watchRuns24h: Int { hours.reduce(0) { $0 + $1.watches } }
    public var failed24h: Int { hours.reduce(0) { $0 + $1.failed } }
    public var limited24h: Int { hours.reduce(0) { $0 + $1.limited } }
    /// Completed answers to people in the days of `days`; nil without them.
    public var answers7d: Int? { days.map { $0.reduce(0) { $0 + $1.chats } } }

    /// The hero against the 24 hours before; nil without a count of those
    /// or with too little in it.
    public var answersChange: Change? {
        previous24h.flatMap { Change(answers24h, before: $0.chats) }
    }

    /// The hour with the most answers to people, the latest of equals; nil
    /// when there was none.
    public var peakHour: Hour? {
        hours.filter { $0.chats > 0 }.max { ($0.chats, $0.start) < ($1.chats, $1.start) }
    }

    /// The top of the hourly chart, which draws the hero's answers with the
    /// failed turns on top: the busiest hour of both together, at least 1 so
    /// a quiet day draws flat, not empty.
    public var hourScale: Int { max(1, hours.map { $0.chats + $0.failed }.max() ?? 0) }

    /// Everything that needs the owner, counted together.
    public var attentionCount: Int { attention.reduce(0) { $0 + $1.count } }

    /// Nothing happened and nothing runs: the widget shows a calm state
    /// instead of a row of zeros.
    public var isIdle: Bool {
        answers24h == 0 && watchRuns24h == 0 && failed24h == 0 && limited24h == 0 && running == 0
    }
}
