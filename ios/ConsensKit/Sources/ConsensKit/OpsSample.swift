import Foundation

extension OpsSnapshot {
    /// Believable figures for the widget gallery and the placeholder, ending
    /// in the hour of `now`: a working day in Europe, a little busier than
    /// the one before, costs and search figures, and one thing that needs a
    /// look. Never real data.
    public static func sample(now: Date) -> OpsSnapshot {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let hour = calendar.dateInterval(of: .hour, for: now)?.start ?? now
        let chats = [0, 0, 0, 0, 0, 1, 2, 4, 6, 5, 7, 8, 6, 5, 7, 6, 4, 5, 3, 2, 2, 1, 1, 0]
        let watches = [1, 1, 2, 1, 1, 3, 2, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 1, 1, 2, 1]
        let hours = (0..<hourCount).map { index in
            let start = hour - TimeInterval(hourCount - 1 - index) * 3600
            let utcHour = calendar.component(.hour, from: start)
            return Hour(
                start: start, chats: chats[utcHour], watches: watches[utcHour], failed: utcHour == 10 ? 1 : 0)
        }
        let today = Day.calendar.startOfDay(for: now)
        let days = [48, 61, 57, 70, 39, 66, 52].enumerated().map { index, chats in
            Day(date: today - TimeInterval(dayCount - 1 - index) * 86_400, chats: chats, failed: index == 3 ? 3 : 0)
        }
        // The sample is built to pass the checks it would meet from a server.
        return try! OpsSnapshot(
            generatedAt: now, running: 2, hours: hours, previous24h: Totals(chats: 66, watches: 31, failed: 2),
            days: days,
            people: People(total: 412, active24h: 17, signups24h: 3, signups7d: 11, paid: 9), activeWatches: 23,
            attention: [Attention(kind: .watchesFailing, count: 1)], spend: Spend(microEuros: 3_870_000),
            search: Search(
                week: SearchWeek(impressions: 1840, clicks: 96, position: 14.2),
                previousWeek: SearchWeek(impressions: 1510, clicks: 81, position: 15.0)))
    }
}
