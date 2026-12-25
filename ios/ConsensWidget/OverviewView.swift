import ConsensKit
import SwiftUI
import WidgetKit

/// The widget in each of its sizes. Every tap opens the admin page in the
/// app; the refresh button is the one control.
struct OverviewView: View {
    let entry: OverviewEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        content
            .widgetURL(AppLink.admin)
            .containerBackground(for: .widget) { Color(.ground) }
    }

    @ViewBuilder private var content: some View {
        if case .report(let report) = entry.state {
            let figures = Figures(report: report, date: entry.date)
            switch family {
            case .systemMedium: MediumOverview(figures: figures)
            case .systemLarge: LargeOverview(figures: figures)
            case .accessoryRectangular: RectangularOverview(figures: figures)
            case .accessoryCircular: CircularOverview(figures: figures)
            case .accessoryInline: InlineOverview(figures: figures)
            default: SmallOverview(figures: figures)
            }
        } else {
            let notice = Notice(entry.state)
            switch family {
            case .accessoryRectangular, .accessoryCircular, .accessoryInline: AccessoryNotice(notice: notice)
            default: NoticeView(notice: notice)
            }
        }
    }
}

/// What a report shows at the moment of its entry.
struct Figures {
    let report: OpsReport
    let date: Date

    var snapshot: OpsSnapshot { report.snapshot }
    var isStale: Bool { report.isStale(at: date) }
}

// MARK: - Home screen

/// The mark, the figure, its hours and how things stand, on one left edge.
struct SmallOverview: View {
    let figures: Figures

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            BrandMark()
            Spacer(minLength: Space.small)
            Hero(figures: figures, points: 40)
            Spacer(minLength: Space.medium)
            HourBars(snapshot: figures.snapshot)
                .frame(height: 32)
            Spacer(minLength: Space.small)
            StatusLine(figures: figures)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

/// The small widget on the left; on the right the day's other figures,
/// topped by what they cover and footed by when they were loaded, so both
/// halves share their first and last line.
struct MediumOverview: View {
    let figures: Figures
    @Environment(\.locale) private var locale

    var body: some View {
        let snapshot = figures.snapshot
        HStack(alignment: .top, spacing: Space.large + Space.small) {
            SmallOverview(figures: figures)
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: Space.small) {
                    SectionHeading(text: Text("Last 24 hours"))
                    Spacer(minLength: Space.small)
                    RefreshButton()
                }
                .frame(height: 15)
                Spacer(minLength: Space.small)
                VStack(alignment: .leading, spacing: Space.small) {
                    FigureRow(
                        label: Text("Active accounts"),
                        value: OpsFormat.count(snapshot.people.active24h, locale: locale)
                    )
                    FigureRow(
                        label: Text("Sign-ups"), value: OpsFormat.count(snapshot.people.signups24h, locale: locale))
                    FigureRow(label: Text("Watch runs"), value: OpsFormat.count(snapshot.watchRuns24h, locale: locale))
                    if let spend = snapshot.spend {
                        FigureRow(label: Text("Model costs"), value: OpsFormat.euros(spend, locale: locale))
                    }
                }
                Spacer(minLength: Space.small)
                Freshness(figures: figures, compact: true)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }
}

/// Everything at once, read top to bottom: the figure and its week, the
/// other figures, then what needs a look. The height the blocks leave is
/// shared out between them, so a quiet day spaces out evenly instead of
/// ending in a gap.
struct LargeOverview: View {
    let figures: Figures

    var body: some View {
        let snapshot = figures.snapshot
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: Space.medium) {
                BrandMark()
                Freshness(figures: figures, compact: false)
                Spacer(minLength: Space.small)
                RefreshButton()
            }
            .frame(height: 15)
            HStack(alignment: .lastTextBaseline, spacing: Space.medium) {
                Hero(figures: figures, points: 44)
                Spacer(minLength: Space.medium)
                HourNotes(snapshot: snapshot)
            }
            // The figure keeps its size; only the gaps give way.
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, Space.medium)
            Spacer(minLength: Space.medium)
            if let days = snapshot.days {
                DayBars(days: days)
            } else {
                VStack(spacing: Space.small) {
                    HourBars(snapshot: snapshot)
                        .frame(height: 40)
                    HourAxis(snapshot: snapshot)
                }
            }
            Spacer(minLength: Space.medium)
            FigureColumns(figures: figures)
            if let search = snapshot.search {
                Spacer(minLength: Space.medium)
                SearchBlock(search: search)
            }
            Spacer(minLength: Space.large)
            // First in line for the height: as many points as fit, and only
            // what is left goes to the space between the blocks.
            AttentionList(snapshot: snapshot)
                .layoutPriority(1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// Beside the large figure: the answers of the week the chart draws (of a
/// server without one, when the day peaked), what runs, what failed and how
/// often someone met the daily limit. Three lines are as high as the figure;
/// the first, which the chart shows too, makes room for the others.
struct HourNotes: View {
    let snapshot: OpsSnapshot
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.locale) private var locale

    var body: some View {
        VStack(alignment: .trailing, spacing: Space.tight) {
            let others = [snapshot.running, snapshot.failed24h, snapshot.limited24h].filter { $0 > 0 }.count
            if others < 3 {
                if let week = snapshot.answers7d {
                    Text("\(OpsFormat.count(week, locale: locale)) in 7 days").privacySensitive()
                } else if let peak = snapshot.peakHour {
                    let hour = Text(peak.start, format: .dateTime.hour())
                    Text("Busiest hour: \(hour)")
                }
            }
            if snapshot.running > 0 {
                Running(count: snapshot.running)
            }
            if snapshot.failed24h > 0 {
                HStack(spacing: Space.small) {
                    Circle().fill(Tone.bad.style(mode)).frame(width: 6, height: 6)
                    if snapshot.failed24h == 1 { Text("1 failed") } else { Text("\(snapshot.failed24h) failed") }
                }
            }
            if snapshot.limited24h > 0 {
                if snapshot.limited24h == 1 {
                    Text("Daily limit hit once")
                } else {
                    Text("Daily limit hit \(snapshot.limited24h) times")
                }
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }
}

// MARK: - Lock screen

struct RectangularOverview: View {
    let figures: Figures
    @Environment(\.locale) private var locale

    var body: some View {
        let snapshot = figures.snapshot
        let status = Status(figures)
        VStack(alignment: .leading, spacing: Space.tight) {
            // The span goes first when the line is short, as the chart under
            // it says as much; then a long count steps down in size, so
            // neither it nor its word is cut.
            ViewThatFits(in: .horizontal) {
                headline(.title2, span: true)
                headline(.title2, span: false)
                headline(.title3, span: false)
                headline(.headline, span: false)
            }
            HourBars(snapshot: snapshot, marksNow: false)
                .frame(height: 12)
            HStack(alignment: .center, spacing: Space.small) {
                StatusSign(status: status, size: 6)
                StatusText(status: status).lineLimit(1).minimumScaleFactor(0.85)
            }
            .font(.subheadline.weight(.medium))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func headline(_ font: Font, span: Bool) -> some View {
        let answers = figures.snapshot.answers24h
        return HStack(alignment: .firstTextBaseline, spacing: Space.small) {
            Text(OpsFormat.count(answers, locale: locale))
                .font(font.weight(.semibold))
                .monospacedDigit()
                .widgetAccentable()
                .privacySensitive()
            Group {
                switch (answers == 1, span) {
                case (true, true): Text("answer · 24 h")
                case (false, true): Text("answers · 24 h")
                case (true, false): Text("answer")
                case (false, false): Text("answers")
                }
            }
            .font(.subheadline.weight(.medium))
            // Only the last step ever needs it, for a count in millions.
            .minimumScaleFactor(0.7)
        }
        .lineLimit(1)
    }
}

struct CircularOverview: View {
    let figures: Figures
    @Environment(\.locale) private var locale

    var body: some View {
        let snapshot = figures.snapshot
        let answers = OpsFormat.count(snapshot.answers24h, locale: locale)
        ZStack {
            AccessoryWidgetBackground()
            GeometryReader { proxy in
                let side = min(proxy.size.width, proxy.size.height) - 2 * Self.inset
                ZStack {
                    HourRing(snapshot: snapshot)
                        .frame(width: side, height: side)
                    RingFigure(
                        text: OpsFormat.tightCount(snapshot.answers24h, locale: locale),
                        radius: HourRing.freeRadius(side: side) - 1,
                        attention: snapshot.attentionCount > 0)
                }
                .frame(width: proxy.size.width, height: proxy.size.height)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            snapshot.answers24h == 1
                ? Text("1 answer in the last 24 hours") : Text("\(answers) answers in the last 24 hours"))
    }

    private static let inset: CGFloat = 3
}

/// The count inside the ring, as large as the free circle allows: one or
/// two digits at the size two digits fill it, longer counts as large as
/// still fits, in narrow type when regular type would have to shrink much.
/// Under it, at the foot of the circle, a dot when something needs a look.
struct RingFigure: View {
    let text: String
    let radius: CGFloat
    let attention: Bool
    @Environment(\.widgetRenderingMode) private var mode

    /// Half the height of a digit, of the type size.
    private static let halfDigit: CGFloat = 0.36
    private static let dot: CGFloat = 5
    /// Room kept between the digits and the ring on either side.
    private static let air: CGFloat = 1

    var body: some View {
        // Two digits fill the circle at about this size; one is not larger.
        let largest = radius / 0.72
        let highest = attention ? (radius - Self.dot - 3) / Self.halfDigit : largest
        let top = min(largest, highest).rounded(.down)
        let sizes = Array(stride(from: top, through: 8, by: -1))
        // Regular type while it gives up at most a sixth of its size, then
        // narrow type as large as it fits.
        let styles =
            sizes.filter { $0 >= top * 5 / 6 }.map { Style(size: $0, width: .standard) }
            + sizes.map { Style(size: $0, width: .condensed) }
        ZStack {
            ViewThatFits(in: .horizontal) {
                ForEach(styles, id: \.self) { style in
                    Text(text)
                        .font(.system(size: style.size, weight: .semibold).width(style.width))
                        .monospacedDigit()
                        .fixedSize()
                        // Fits when it is no wider than the circle at the
                        // height of its digits.
                        .padding(.horizontal, radius - chord(at: style.size * Self.halfDigit) / 2 + Self.air)
                }
            }
            .frame(width: 2 * radius)
            .widgetAccentable()
            .privacySensitive()
            if attention {
                Circle().fill(Tone.bad.style(mode))
                    .frame(width: Self.dot, height: Self.dot)
                    .offset(y: radius - Self.dot / 2 - 1)
            }
        }
    }

    private struct Style: Hashable {
        let size: CGFloat
        let width: Font.Width
    }

    private func chord(at height: CGFloat) -> CGFloat {
        2 * (max(0, radius * radius - height * height)).squareRoot()
    }
}

struct InlineOverview: View {
    let figures: Figures
    @Environment(\.locale) private var locale

    var body: some View {
        let snapshot = figures.snapshot
        let answers = OpsFormat.count(snapshot.answers24h, locale: locale)
        let one = snapshot.answers24h == 1
        switch Status(figures) {
        case .stale:
            Text("Out of date")
        case .attention(let count):
            if one { Text("1 answer · \(count) to check") } else { Text("\(answers) answers · \(count) to check") }
        case .running, .quiet:
            if one { Text("1 answer · 24 h") } else { Text("\(answers) answers · 24 h") }
        }
    }
}

// MARK: - Without figures

/// Why there are no figures, and what the owner can do about it.
struct Notice {
    let symbol: String
    let sentence: Text
    let cue: Text
    /// The state in a few words, and below it the cue in a few more, for the
    /// lock screen, which has room for neither sentence.
    let title: Text
    let shortCue: Text?
    /// Whether the cue is the tap into the admin page.
    let opensAdmin: Bool
    /// Set inside the cue's text behind a no-break space, so it wraps with
    /// the cue's last word instead of standing alone on a line.
    static let onward = Image(systemName: "chevron.forward")

    init(_ state: OpsWidgetState) {
        switch state {
        case .notConnected:
            symbol = "link"
            sentence = Text("Not connected yet.")
            cue = Text("Connect in Admin\u{00A0}\(Notice.onward)")
            title = Text("Not connected")
            shortCue = Text("Open Admin\u{00A0}\(Notice.onward)")
            opensAdmin = true
        case .accessEnded:
            symbol = "lock"
            sentence = Text("Access has ended.")
            cue = Text("Connect again in Admin\u{00A0}\(Notice.onward)")
            title = Text("Access ended")
            shortCue = Text("Open Admin\u{00A0}\(Notice.onward)")
            opensAdmin = true
        case .tooOld:
            symbol = "arrow.down.app"
            sentence = Text("This widget needs a newer app.")
            cue = Text("Update consens")
            title = Text("Newer app needed")
            shortCue = Text("Update consens")
            opensAdmin = false
        case .waiting, .report:
            symbol = "hourglass"
            sentence = Text("No figures yet.")
            cue = Text("They come with the next refresh.")
            title = Text("No figures yet")
            shortCue = nil
            opensAdmin = false
        }
    }
}

/// Why there are no figures, in each home screen size. The medium and the
/// large keep the overview's frame, its figure and chart as empty places,
/// so the card still reads as the overview it will be.
struct NoticeView: View {
    let notice: Notice
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .systemMedium:
            HStack(alignment: .top, spacing: Space.large + Space.small) {
                VStack(alignment: .leading, spacing: 0) {
                    BrandMark()
                    Spacer(minLength: Space.small)
                    GhostFigure(points: 40)
                    Spacer(minLength: Space.medium)
                    GhostChart()
                        .frame(height: 32)
                    Spacer(minLength: Space.small)
                    // Where the small widget says how things stand.
                    GhostLine(width: 64, height: 7)
                        .frame(height: 15)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                NoticeMessage(notice: notice, size: .medium)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            }
        case .systemLarge:
            VStack(alignment: .leading, spacing: 0) {
                BrandMark()
                    .frame(height: 15)
                HStack(alignment: .bottom, spacing: Space.medium) {
                    GhostFigure(points: 44)
                    Spacer(minLength: Space.medium)
                    GhostNotes()
                }
                .padding(.top, Space.medium)
                Spacer(minLength: Space.medium)
                GhostDays()
                Spacer(minLength: Space.medium)
                GhostColumns()
                Spacer(minLength: Space.large)
                // Where the large widget lists what needs a look.
                NoticeMessage(notice: notice, size: .large)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        default:
            VStack(alignment: .leading, spacing: 0) {
                BrandMark()
                Spacer(minLength: Space.medium)
                NoticeMessage(notice: notice, size: .small)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }
}

/// The hero's place: a bar the height of its digits, and a thinner one for
/// its label.
struct GhostFigure: View {
    @ScaledMetric private var points: CGFloat

    init(points: CGFloat) {
        _points = ScaledMetric(wrappedValue: points, relativeTo: .largeTitle)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: points * 0.22) {
            GhostLine(width: points * 1.3, height: points * 0.72)
            GhostLine(width: points * 2.1, height: points * 0.17)
        }
        // As high as the hero and its label, so the chart starts where it
        // will once there are figures.
        .padding(.vertical, points * 0.1)
    }
}

/// The places of the notes beside the large hero.
struct GhostNotes: View {
    var body: some View {
        VStack(alignment: .trailing, spacing: Space.medium + Space.tight) {
            GhostLine(width: 96, height: 7)
            GhostLine(width: 70, height: 7)
            GhostLine(width: 82, height: 7)
        }
        .padding(.bottom, Space.tight)
    }
}

/// The places of the large widget's two columns of figures.
struct GhostColumns: View {
    private static let labels: [[CGFloat]] = [[76, 58, 66, 62], [60, 44, 72, 68]]

    var body: some View {
        HStack(alignment: .top, spacing: Space.large + Space.medium) {
            ForEach(Self.labels.indices, id: \.self) { column in
                VStack(alignment: .leading, spacing: Space.medium + Space.tight) {
                    GhostLine(width: 84, height: 7)
                    ForEach(Self.labels[column].indices, id: \.self) { row in
                        HStack(spacing: Space.small) {
                            GhostLine(width: Self.labels[column][row], height: 6)
                            Spacer(minLength: Space.small)
                            GhostLine(width: row == 3 && column == 0 ? 30 : 18, height: 7)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}

/// The sentence and the cue, under the state's symbol where there is room
/// for it.
struct NoticeMessage: View {
    enum Size { case small, medium, large }

    let notice: Notice
    let size: Size
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if size != .small {
                Image(systemName: notice.symbol)
                    .font(size == .large ? .title2.weight(.medium) : .title3.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.bottom, size == .large ? Space.medium : Space.small)
            }
            notice.sentence
                .font(size == .large ? .title3.weight(.semibold) : .headline)
                .foregroundStyle(Ink.style(mode))
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
            NoticeCue(notice: notice)
                .font(.footnote.weight(.semibold))
                .padding(.top, Space.small)
        }
    }
}

struct NoticeCue: View {
    let notice: Notice
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        notice.cue
            .lineLimit(2)
            .foregroundStyle(notice.opensAdmin ? Ink.style(mode) : AnyShapeStyle(.secondary))
            .widgetAccentable(notice.opensAdmin)
    }
}

struct AccessoryNotice: View {
    let notice: Notice
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 3) {
                    BrandMark(height: 12)
                    Image(systemName: notice.symbol).font(.body.weight(.semibold))
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(notice.sentence)
        case .accessoryInline:
            Label {
                notice.sentence
            } icon: {
                Image(systemName: notice.symbol)
            }
        default:
            VStack(alignment: .leading, spacing: Space.tight) {
                HStack(alignment: .firstTextBaseline, spacing: Space.small) {
                    BrandMark(height: 11)
                    notice.title.widgetAccentable()
                }
                .font(.headline)
                notice.shortCue?.font(.subheadline)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.85)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(notice.sentence)
        }
    }
}
