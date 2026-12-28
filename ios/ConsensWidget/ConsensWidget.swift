import SwiftUI
import WidgetKit

/// The app's widgets: the owner's overview of consens (docs/ios-app.md,
/// "Das Widget"). The figures come from the server's admin snapshot; what
/// they mean and how they are checked is in ConsensKit.
@main
struct ConsensWidgets: WidgetBundle {
    var body: some Widget {
        OverviewWidget()
        RunsWidget()
        RunWidget()
    }
}

struct OverviewWidget: Widget {
    static let kind = "io.consens.app.overview"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: OverviewProvider()) { entry in
            OverviewView(entry: entry)
        }
        .configurationDisplayName("Overview")
        .description("Answers, accounts, costs and what needs a look at consens, at a glance.")
        .supportedFamilies([
            .systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline,
        ])
    }
}
