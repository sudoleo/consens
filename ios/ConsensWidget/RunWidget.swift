import ActivityKit
import ConsensKit
import SwiftUI
import WidgetKit

/// A running answer on the Lock Screen and in the Dynamic Island, for a page
/// that does not ask for the one display of all (`RunsWidget`): the mark, one
/// word and the time. A tap opens its chat. The colours are iOS's own: the
/// Lock Screen draws a background and a text of ours in different schemes.
struct RunWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RunActivity.self) { context in
            RunRow(run: context.attributes, state: context.state.state, stale: context.isStale)
                .padding(.horizontal, 20)
                .padding(.vertical, 16)
                .widgetURL(AppLink.chat(context.attributes.chat))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    RunRow(run: context.attributes, state: context.state.state, stale: context.isStale)
                        .environment(\.colorScheme, .dark)
                        .padding(.horizontal, Space.medium)
                }
            } compactLeading: {
                RunMark(height: 14).foregroundStyle(.white)
            } compactTrailing: {
                if !context.isStale {
                    RunsClock(clock: context.attributes.clock).frame(maxWidth: 44)
                }
            } minimal: {
                RunMark(height: 14).foregroundStyle(.white)
            }
            .widgetURL(AppLink.chat(context.attributes.chat))
        }
    }
}

struct RunRow: View {
    let run: RunActivity
    let state: RunActivity.State
    /// Nobody has confirmed the state for a while: only the chat itself knows.
    let stale: Bool

    var body: some View {
        HStack(spacing: Space.large) {
            RunMark(height: 20)
            word.font(.headline)
            Spacer(minLength: Space.medium)
            if !stale {
                RunsClock(clock: run.clock).foregroundStyle(.secondary).frame(maxWidth: 80, alignment: .trailing)
            }
        }
        .foregroundStyle(.primary)
        .accessibilityElement(children: .combine)
    }

    private var word: Text {
        if stale { return Text("Open chat") }
        return switch state {
        case .working: Text("Working")
        case .waiting: Text("Waiting")
        }
    }
}

/// Counts by itself, without a message for every second.
struct RunsClock: View {
    let clock: ClosedRange<Date>
    var alignment = TextAlignment.trailing

    var body: some View {
        Text(timerInterval: clock, countsDown: false)
            .monospacedDigit()
            .multilineTextAlignment(alignment)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }
}

struct RunMark: View {
    let height: CGFloat

    var body: some View {
        Image(.mark).resizable().scaledToFit().frame(height: height)
            .accessibilityLabel(Text(verbatim: "consens"))
    }
}
