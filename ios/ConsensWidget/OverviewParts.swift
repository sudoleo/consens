import ConsensKit
import SwiftUI
import WidgetKit

/// The traffic light of the site (static/css/variables.css), for the few
/// things that are good or need a look. On a tinted home screen and the
/// lock screen the system draws everything in one colour, so a tone never
/// carries the meaning alone: a word says it too, and a lighter level of
/// the one colour keeps it apart where it marks part of a bar.
enum Tone {
    case good, warning, bad

    func style(_ mode: WidgetRenderingMode) -> AnyShapeStyle {
        guard mode == .fullColor else { return AnyShapeStyle(.secondary) }
        return switch self {
        case .good: AnyShapeStyle(Color(.agree))
        case .warning: AnyShapeStyle(Color(.partial))
        case .bad: AnyShapeStyle(Color(.dispute))
        }
    }
}

/// The ink of the brand in colour, the system's primary level elsewhere.
enum Ink {
    static func style(_ mode: WidgetRenderingMode) -> AnyShapeStyle {
        mode == .fullColor ? AnyShapeStyle(Color(.ink)) : AnyShapeStyle(.primary)
    }
}

/// The one spacing scale of every size.
enum Space {
    static let tight: CGFloat = 2
    static let small: CGFloat = 4
    static let medium: CGFloat = 8
    static let large: CGFloat = 12
}

struct BrandMark: View {
    var height: CGFloat = 15
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        Image(.mark)
            .resizable()
            .scaledToFit()
            .frame(height: height)
            .foregroundStyle(Ink.style(mode))
            .accessibilityHidden(true)
    }
}

/// Answers to people in the last 24 hours: the figure the widget is for,
/// and beside it how it compares with the 24 hours before, labelled where
/// the width allows and left out where even the change would not fit.
struct Hero: View {
    let figures: Figures
    @ScaledMetric private var points: CGFloat
    @Environment(\.locale) private var locale
    @Environment(\.widgetRenderingMode) private var mode

    init(figures: Figures, points: CGFloat) {
        self.figures = figures
        _points = ScaledMetric(wrappedValue: points, relativeTo: .largeTitle)
    }

    var body: some View {
        let snapshot = figures.snapshot
        let answers = snapshot.answers24h
        VStack(alignment: .leading, spacing: 0) {
            if let change = snapshot.answersChange {
                ViewThatFits(in: .horizontal) {
                    figure(beside: ChangeNote(change: change, labelled: true))
                    figure(beside: ChangeNote(change: change, labelled: false))
                    number
                }
            } else {
                number
            }
            Group {
                if answers == 1 { Text("Answer · 24 h") } else { Text("Answers · 24 h") }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }

    /// The note ends on the figure's baseline and stays within its height.
    private func figure(beside note: ChangeNote) -> some View {
        HStack(alignment: .lastTextBaseline, spacing: Space.medium) {
            number
            note
        }
    }

    private var number: some View {
        Text(OpsFormat.count(figures.snapshot.answers24h, locale: locale))
            .font(.system(size: points, weight: .semibold))
            .tracking(-points * 0.02)
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .foregroundStyle(Ink.style(mode))
            .widgetAccentable()
            .privacySensitive()
            .invalidatableContent()
            // Digits sit on the baseline with nothing below it; the label
            // belongs right under them, not a descender's depth away.
            .padding(.top, -points * 0.08)
            .padding(.bottom, -points * 0.12)
            // A figure's first digit starts a little in from its frame;
            // this puts its stem on the line of the mark and the chart.
            .padding(.leading, -points * 0.03)
    }
}

/// The hero against the 24 hours before, as a signed percentage. In ink,
/// not in a tone: more answers is not agreement, fewer is not a dispute.
struct ChangeNote: View {
    let change: OpsSnapshot.Change
    let labelled: Bool
    @Environment(\.locale) private var locale
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(OpsFormat.change(change, locale: locale))
                .font(.footnote.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Ink.style(mode))
            if labelled {
                Text("vs. day before")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .lineLimit(1)
        .fixedSize()
        .privacySensitive()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private var spoken: Text {
        let amount = Text(Double(abs(change.percent)) / 100, format: .percent.precision(.fractionLength(0)))
        return switch change.percent {
        case 1...: Text("\(amount) more than the day before")
        case ..<0: Text("\(amount) fewer than the day before")
        default: Text("As many as the day before")
        }
    }
}

/// The last 24 hours, one slim bar each: answers to people in ink, failed
/// turns as a cap in the dispute tone, an hour without either as a faint
/// tick on the baseline. A dot under the last bar marks the current hour,
/// which is still under way. Every hour with something in it is at least
/// a few points tall, so one busy hour never flattens the rest.
struct HourBars: View {
    let snapshot: OpsSnapshot
    var marksNow = true
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        GeometryReader { proxy in
            let hours = snapshot.hours
            let size = proxy.size
            let dot = marksNow ? Self.dot(width: size.width) : 0
            let below = marksNow ? dot + 3 : 0
            let lane = Lane(width: size.width, count: hours.count, scale: displayScale)
            let peak = snapshot.hourScale
            ZStack(alignment: .topLeading) {
                ForEach(Array(hours.enumerated()), id: \.offset) { index, hour in
                    CountBar(
                        chats: hour.chats, failed: hour.failed, peak: peak, width: lane.bar,
                        height: size.height - below, scale: displayScale, mode: mode
                    )
                    .frame(width: lane.bar, height: size.height - below, alignment: .bottom)
                    .offset(x: lane.x(index))
                }
                if marksNow {
                    Circle()
                        .fill(Ink.style(mode))
                        .frame(width: dot, height: dot)
                        .offset(x: lane.x(hours.count - 1) + (lane.bar - dot) / 2, y: size.height - dot)
                        .widgetAccentable()
                }
            }
        }
        .accessibilityHidden(true)
    }

    /// The mark under the current hour, as wide as a bar or a little more.
    static func dot(width: CGFloat) -> CGFloat {
        min(4, max(3, width / CGFloat(OpsSnapshot.hourCount) * 0.55))
    }

    /// An hour without anything in it: a tick on the baseline.
    static func tick(bar: CGFloat) -> CGFloat {
        min(2, max(1.5, bar / 2))
    }

    /// Where each bar stands: the first flush left, the last flush right,
    /// every edge on a pixel.
    struct Lane {
        let bar: CGFloat
        private let step: CGFloat
        private let scale: CGFloat

        init(width: CGFloat, count: Int, scale: CGFloat) {
            let slot = width / CGFloat(max(1, count))
            self.scale = max(1, scale)
            bar = max(1 / self.scale, (slot * 0.58 * self.scale).rounded() / self.scale)
            step = count > 1 ? (width - bar) / CGFloat(count - 1) : 0
        }

        func x(_ index: Int) -> CGFloat {
            (CGFloat(index) * step * scale).rounded() / scale
        }
    }
}

/// One bar of a chart: answers in ink, failed turns as a cap, a tick on the
/// baseline for neither. Any count is at least a few points tall.
struct CountBar: View {
    let chats: Int
    let failed: Int
    let peak: Int
    let width: CGFloat
    let height: CGFloat
    let scale: CGFloat
    let mode: WidgetRenderingMode

    var body: some View {
        let total = chats + failed
        if total == 0 {
            Capsule().fill(.tertiary).frame(width: width, height: pixels(HourBars.tick(bar: width)))
        } else {
            let floor = max(3, height * 0.1)
            let tall = pixels(floor + (height - floor) * CGFloat(total) / CGFloat(peak))
            let cap = failed == 0 ? 0 : pixels(min(tall, max(2, tall * CGFloat(failed) / CGFloat(total))))
            VStack(spacing: 0) {
                Rectangle().fill(Tone.bad.style(mode)).frame(height: cap)
                Rectangle().fill(Ink.style(mode)).frame(height: tall - cap).widgetAccentable()
            }
            .frame(width: width, height: tall)
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: radius, topTrailingRadius: radius))
        }
    }

    private var radius: CGFloat { min(width * 0.45, 3) }

    private func pixels(_ value: CGFloat) -> CGFloat {
        (value * scale).rounded() / scale
    }
}

/// The last seven days of the large widget, one bar each, with its answers
/// on top and its weekday below: answers to people in ink, failed turns as a
/// cap in the dispute tone, a day without either as a faint tick. The number
/// counts the answers alone, as the hero does. Today, still under way, stands
/// out by its ink.
struct DayBars: View {
    let days: [OpsSnapshot.Day]
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.displayScale) private var displayScale
    @Environment(\.locale) private var locale

    static let bar: CGFloat = 16
    static let height: CGFloat = 34

    var body: some View {
        let peak = max(1, days.map { $0.chats + $0.failed }.max() ?? 0)
        HStack(alignment: .bottom, spacing: 0) {
            ForEach(Array(days.enumerated()), id: \.offset) { index, day in
                if index > 0 { Spacer(minLength: 0) }
                let today = index == days.count - 1
                let edge: Alignment = today ? .trailing : index == 0 ? .leading : .center
                VStack(spacing: Space.small) {
                    VStack(spacing: Space.tight) {
                        if day.chats > 0 {
                            Text(OpsFormat.count(day.chats, locale: locale))
                                .monospacedDigit()
                                .privacySensitive()
                                .modifier(OverBar(edge: edge))
                        }
                        CountBar(
                            chats: day.chats, failed: day.failed, peak: peak, width: Self.bar, height: Self.height,
                            scale: displayScale, mode: mode)
                    }
                    Group {
                        if today { Text("today") } else { Text(day.date, format: Self.weekday(locale)) }
                    }
                    .modifier(OverBar(edge: edge))
                }
                .frame(width: Self.bar)
                .foregroundStyle(today ? Ink.style(mode) : AnyShapeStyle(.secondary))
                .accessibilityElement(children: .combine)
            }
        }
        .font(.caption2)
        .lineLimit(1)
    }

    /// A text centred on its bar; one wider than the bar runs over on both
    /// sides, in the outer columns only inwards, so it keeps the margin.
    private struct OverBar: ViewModifier {
        let edge: Alignment

        func body(content: Content) -> some View {
            // Its own size first: offered the bar's width, the inner frame
            // would centre a wider text and leave the edge nothing to align.
            content.frame(minWidth: DayBars.bar).fixedSize().frame(width: DayBars.bar, alignment: edge)
        }
    }

    /// The day's date is a date in UTC (`OpsSnapshot.Day`).
    private static func weekday(_ locale: Locale) -> Date.FormatStyle {
        Date.FormatStyle(locale: locale, calendar: OpsSnapshot.Day.calendar, timeZone: .gmt).weekday(.abbreviated)
    }
}

/// Under the hourly chart, so its bars read as a day: the hour it begins
/// with, the one in the middle and now, in the phone's time and clock.
struct HourAxis: View {
    let snapshot: OpsSnapshot
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let hours = snapshot.hours
        let middle = hours.count / 2
        ZStack {
            Text(hours[0].start, format: .dateTime.hour())
                .frame(maxWidth: .infinity, alignment: .leading)
            Text("now")
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .overlay {
            GeometryReader { proxy in
                let lane = HourBars.Lane(width: proxy.size.width, count: hours.count, scale: displayScale)
                Text(hours[middle].start, format: .dateTime.hour())
                    .fixedSize()
                    .position(x: lane.x(middle) + lane.bar / 2, y: proxy.size.height / 2)
            }
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .accessibilityHidden(true)
    }
}

/// The chart's 24 places before there are figures: fainter than the ticks
/// of a quiet day, and never with a bar or the mark of the current hour.
struct GhostChart: View {
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        GeometryReader { proxy in
            let count = OpsSnapshot.hourCount
            let lane = HourBars.Lane(width: proxy.size.width, count: count, scale: displayScale)
            ZStack(alignment: .bottomLeading) {
                ForEach(0..<count, id: \.self) { index in
                    Capsule().fill(.quaternary)
                        .frame(width: lane.bar, height: HourBars.tick(bar: lane.bar))
                        .offset(x: lane.x(index))
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .bottomLeading)
        }
        .accessibilityHidden(true)
    }
}

/// The large chart's seven places before there are figures.
struct GhostDays: View {
    var body: some View {
        HStack(spacing: 0) {
            ForEach(0..<OpsSnapshot.dayCount, id: \.self) { index in
                if index > 0 { Spacer(minLength: 0) }
                Capsule().fill(.quaternary)
                    .frame(width: DayBars.bar, height: HourBars.tick(bar: DayBars.bar))
            }
        }
        .frame(height: 48, alignment: .bottom)
        .accessibilityHidden(true)
    }
}

/// The place of a figure or its label before there is one: a bar of the
/// faintest level, which no one reads as a value.
struct GhostLine: View {
    let width: CGFloat
    let height: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: min(height / 2, 5), style: .continuous)
            .fill(.quinary)
            .frame(width: width, height: height)
            .accessibilityHidden(true)
    }
}

/// The last 24 hours around a dial for the round lock screen place: the
/// current hour at the top, the hours before it clockwise from its right,
/// each tick as long as its answers, a dot for an hour without any.
struct HourRing: View {
    let snapshot: OpsSnapshot
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let peak = snapshot.hourScale
        let lengths = snapshot.hours.map { hour -> CGFloat? in
            let total = hour.chats + hour.failed
            return total == 0 ? nil : 0.2 + 0.8 * CGFloat(total) / CGFloat(peak)
        }
        ZStack {
            Ticks(lengths: lengths.map { $0 == nil ? 0 : nil }).fill(.tertiary)
            Ticks(lengths: lengths).fill(Ink.style(mode)).widgetAccentable()
        }
        .accessibilityHidden(true)
    }

    /// Inside this circle the ring leaves the middle free for the figure.
    static func freeRadius(side: CGFloat) -> CGFloat {
        let line = side * Ticks.line
        return (side / 2 - line / 2) * Ticks.inner - line / 2
    }

    /// One tick per hour that has a length; the rest leave their place free.
    struct Ticks: Shape {
        let lengths: [CGFloat?]
        /// Short ticks, so the figure inside can be large.
        static let inner: CGFloat = 0.76
        static let line: CGFloat = 0.045

        func path(in rect: CGRect) -> Path {
            let line = min(rect.width, rect.height) * Self.line
            let outer = min(rect.width, rect.height) / 2 - line / 2
            let inner = outer * Self.inner
            let center = CGPoint(x: rect.midX, y: rect.midY)
            var path = Path()
            for (index, length) in lengths.enumerated() {
                guard let length else { continue }
                let angle = 2 * Double.pi * Double(index + 1) / Double(lengths.count) - Double.pi / 2
                let direction = CGPoint(x: cos(angle), y: sin(angle))
                let end = inner + (outer - inner) * length
                path.move(to: CGPoint(x: center.x + direction.x * inner, y: center.y + direction.y * inner))
                path.addLine(to: CGPoint(x: center.x + direction.x * end, y: center.y + direction.y * end))
            }
            return path.strokedPath(StrokeStyle(lineWidth: line, lineCap: .round))
        }
    }
}

/// How things stand, one condition before the next: out of date, what needs
/// a look, what runs, or that all is quiet.
enum Status {
    case stale
    case attention(Int)
    case running(Int)
    case quiet

    init(_ figures: Figures) {
        let snapshot = figures.snapshot
        if figures.isStale {
            self = .stale
        } else if snapshot.attentionCount > 0 {
            self = .attention(snapshot.attentionCount)
        } else if snapshot.running > 0 {
            self = .running(snapshot.running)
        } else {
            self = .quiet
        }
    }
}

/// The small sign before a status: a dot in the dispute tone for what needs
/// a look, a dot in ink for what runs, a tick for all quiet, a clock for
/// figures past their time.
struct StatusSign: View {
    let status: Status
    var size: CGFloat = 7
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        Group {
            switch status {
            case .stale:
                Image(systemName: "clock").font(.system(size: size * 1.5, weight: .semibold))
                    .foregroundStyle(Tone.warning.style(mode))
            case .attention:
                Circle().fill(Tone.bad.style(mode)).frame(width: size, height: size)
            case .running:
                Circle().fill(Ink.style(mode)).frame(width: size, height: size)
            case .quiet:
                Image(systemName: "checkmark").font(.system(size: size * 1.4, weight: .bold))
                    .foregroundStyle(Tone.good.style(mode))
            }
        }
        // The sign's own left edge on the line of the chart above it; tick
        // and clock are wider than a dot and take the room they need.
        .frame(minWidth: size * 1.25, alignment: .leading)
        .accessibilityHidden(true)
    }
}

struct StatusText: View {
    let status: Status

    var body: some View {
        switch status {
        case .stale: Text("Out of date")
        case .attention(let count): if count == 1 { Text("1 item to check") } else { Text("\(count) items to check") }
        case .running(let count): Running(count: count)
        case .quiet: Text("All quiet")
        }
    }
}

/// The status as one line under the chart.
struct StatusLine: View {
    let figures: Figures

    var body: some View {
        let status = Status(figures)
        HStack(alignment: .center, spacing: Space.small) {
            StatusSign(status: status)
            StatusText(status: status)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
        }
        .font(.caption.weight(.medium))
    }
}

struct Running: View {
    let count: Int

    var body: some View {
        if count == 1 { Text("1 running now") } else { Text("\(count) running now") }
    }
}

/// A figure by name: the name quiet on the left, the value on the same
/// baseline on the right.
struct FigureRow: View {
    let label: Text
    let value: String
    var compact = false
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.small) {
            label.font(.caption).foregroundStyle(.secondary).lineLimit(1)
            Spacer(minLength: Space.small)
            Text(value)
                .font(compact ? .footnote.weight(.semibold) : .subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Ink.style(mode))
                .lineLimit(1)
                .privacySensitive()
        }
        .accessibilityElement(children: .combine)
    }
}

/// The name of a group of figures.
struct SectionHeading: View {
    let text: Text

    var body: some View {
        text.font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
    }
}

/// How old the figures are, kept current by the system between loads. Past
/// two hours it says so plainly.
struct Freshness: View {
    let figures: Figures
    /// The clock time of the last load instead of its age: it never grows
    /// while the widget sits there, so it fits the medium's narrow column.
    let compact: Bool
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let fetched = figures.report.fetchedAt
        let ago = Text(
            .currentDate, format: .reference(to: fetched, allowedFields: [.day, .hour, .minute], maxFieldCount: 1))
        let time = Text(fetched, format: .dateTime.hour().minute())
        Group {
            if figures.isStale {
                Label {
                    if compact { Text("Out of date") } else { Text("Out of date · updated \(ago)") }
                } icon: {
                    Image(systemName: "clock").foregroundStyle(Tone.warning.style(mode))
                }
            } else if figures.report.refreshFailed {
                Label {
                    if compact { Text("As of \(time)") } else { Text("Couldn’t refresh · updated \(ago)") }
                } icon: {
                    Image(systemName: "exclamationmark.arrow.circlepath").foregroundStyle(Tone.warning.style(mode))
                }
                .accessibilityLabel(Text("Couldn’t refresh · updated \(ago)"))
            } else if compact {
                Text("As of \(time)")
            } else {
                Text("Updated \(ago)")
            }
        }
        .labelStyle(Tight())
        .font(.caption)
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .invalidatableContent()
    }

    private struct Tight: LabelStyle {
        func makeBody(configuration: Configuration) -> some View {
            HStack(spacing: 3) {
                configuration.icon
                configuration.title
            }
        }
    }
}

struct RefreshButton: View {
    var body: some View {
        Button(intent: RefreshIntent()) {
            Label("Refresh", systemImage: "arrow.clockwise")
                .labelStyle(.iconOnly)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(minWidth: 22, minHeight: 22, alignment: .trailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// The large widget's figures as the medium shows its own, on two columns
/// of one width: the last 24 hours on the left, the accounts and watches as
/// they stand on the right.
struct FigureColumns: View {
    let figures: Figures
    @Environment(\.locale) private var locale

    var body: some View {
        let snapshot = figures.snapshot
        let people = snapshot.people
        // Both columns take half the width, so their rows meet on one
        // baseline and the right one starts at the same place in every row.
        HStack(alignment: .firstTextBaseline, spacing: Space.large + Space.medium) {
            VStack(alignment: .leading, spacing: Space.tight) {
                SectionHeading(text: Text("Last 24 hours"))
                FigureRow(label: Text("Active accounts"), value: count(people.active24h), compact: true)
                FigureRow(label: Text("Sign-ups"), value: count(people.signups24h), compact: true)
                FigureRow(label: Text("Watch runs"), value: count(snapshot.watchRuns24h), compact: true)
                FigureRow(
                    label: Text("Model costs"),
                    value: snapshot.spend.map { OpsFormat.euros($0, locale: locale) } ?? "–", compact: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .leading, spacing: Space.tight) {
                SectionHeading(text: Text("Accounts and watches"))
                FigureRow(label: Text("All accounts"), value: count(people.total), compact: true)
                FigureRow(label: Text("On Plus or Pro"), value: count(people.paid), compact: true)
                FigureRow(label: Text("New in 7 days"), value: count(people.signups7d), compact: true)
                FigureRow(label: Text("Active watches"), value: count(snapshot.activeWatches), compact: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func count(_ value: Int) -> String {
        OpsFormat.count(value, locale: locale)
    }
}

/// Google's search figures of the last week under their heading.
struct SearchBlock: View {
    let search: OpsSnapshot.Search

    var body: some View {
        VStack(alignment: .leading, spacing: Space.tight) {
            SectionHeading(text: Text("Search, last week"))
            SearchLine(search: search)
        }
    }
}

/// Google's search figures of the last week on one line: impressions with
/// their change against the week before, clicks, the average position.
struct SearchLine: View {
    let search: OpsSnapshot.Search
    @Environment(\.locale) private var locale
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let week = search.week
        let change = search.impressionsChange
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Pair(label: Text("Impressions"), value: OpsFormat.count(week.impressions, locale: locale))
            if let change {
                Text(OpsFormat.change(change, locale: locale))
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(
                        change.percent > 0
                            ? Tone.good.style(mode)
                            : change.percent < 0 ? Tone.warning.style(mode) : AnyShapeStyle(.secondary)
                    )
                    .padding(.leading, Space.small)
            }
            Spacer(minLength: Space.medium)
            Pair(label: Text("Clicks"), value: OpsFormat.count(week.clicks, locale: locale))
            if let position = week.position {
                Spacer(minLength: Space.medium)
                Pair(label: Text("Position"), value: OpsFormat.position(position, locale: locale))
            }
        }
        .lineLimit(1)
        .privacySensitive()
    }

    private struct Pair: View {
        let label: Text
        let value: String
        @Environment(\.widgetRenderingMode) private var mode

        var body: some View {
            HStack(alignment: .firstTextBaseline, spacing: Space.small) {
                label.font(.caption).foregroundStyle(.secondary)
                Text(value).font(.footnote.weight(.semibold)).monospacedDigit().foregroundStyle(Ink.style(mode))
            }
            .accessibilityElement(children: .combine)
        }
    }
}

/// What needs the owner, in the server's order, as whole sentences; as
/// many as there is room for, then how many more. All quiet says so.
struct AttentionList: View {
    let snapshot: OpsSnapshot

    var body: some View {
        if snapshot.attention.isEmpty {
            Line(status: .quiet) { Text("All quiet. Nothing needs a look.") }
        } else {
            ViewThatFits(in: .vertical) {
                ForEach((1...snapshot.attention.count).reversed(), id: \.self) { shown in
                    VStack(alignment: .leading, spacing: Space.tight) {
                        ForEach(snapshot.attention.prefix(shown), id: \.kind) { item in
                            Line(status: .attention(item.count)) { Sentence(item: item) }
                        }
                        let more = snapshot.attention.dropFirst(shown).reduce(0) { $0 + $1.count }
                        Group {
                            if more == 1 {
                                Text("And 1 more item to check.")
                            } else if more > 1 {
                                Text("And \(more) more items to check.")
                            }
                        }
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.leading, 7 * 1.25 + Space.small)
                    }
                }
            }
        }
    }

    private struct Line<Content: View>: View {
        let status: Status
        @ViewBuilder let content: Content

        var body: some View {
            HStack(alignment: .center, spacing: Space.small) {
                StatusSign(status: status)
                content.lineLimit(1).minimumScaleFactor(0.85)
            }
            .font(.caption)
        }
    }

    private struct Sentence: View {
        let item: OpsSnapshot.Attention

        var body: some View {
            let one = item.count == 1
            let count = item.count
            switch item.kind {
            case .tasksUnhealthy:
                if one {
                    Text("1 background task needs a look.")
                } else {
                    Text("\(count) background tasks need a look.")
                }
            case .answersFailed:
                if one { Text("1 answer failed.") } else { Text("\(count) answers failed.") }
            case .watchesFailing:
                if one {
                    Text("The last look of 1 Watch failed.")
                } else {
                    Text("The last look of \(count) Watches failed.")
                }
            case .watchesOverdue:
                if one { Text("1 Watch is overdue.") } else { Text("\(count) Watches are overdue.") }
            case .reportedPages:
                if one {
                    Text("1 reported page waits for review.")
                } else {
                    Text("\(count) reported pages wait for review.")
                }
            case .topicsFailing:
                if one {
                    Text("The last run of 1 Topic failed.")
                } else {
                    Text("The last run of \(count) Topics failed.")
                }
            case .seoPulseFailed:
                Text("The last SEO pulse failed.")
            }
        }
    }
}
