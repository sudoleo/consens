import ActivityKit
import ConsensKit
import SwiftUI
import WidgetKit

/// All running answers in one display on the Lock Screen and in the Dynamic
/// Island: a line for each chat, its name and how it stands, those that need
/// the person first. The names have the whole width: the mark stands in the
/// last line, and in the island beside the camera, where nothing else fits.
/// The colours of text and ground are iOS's own, as in `RunWidget`; only the
/// sign before a word has one, and the word says the same.
struct RunsWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RunsActivity.self) { context in
            RunsList(state: context.state, stale: context.isStale)
                .padding(.horizontal, 20)
                .padding(.vertical, 16)
                // iOS cuts off what is higher.
                .frame(maxHeight: 160)
                .widgetURL(context.state.chat.flatMap(AppLink.chat))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    RunMark(height: 14).foregroundStyle(.white).padding(.leading, Space.medium)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    RunsList(state: context.state, stale: context.isStale, island: true)
                        .environment(\.colorScheme, .dark)
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                        .padding(.horizontal, Space.medium)
                }
            } compactLeading: {
                RunMark(height: 14).foregroundStyle(.white)
            } compactTrailing: {
                RunsGlance(state: context.state, stale: context.isStale)
            } minimal: {
                if let kind = context.state.kinds.first, kind != .working, !(context.isStale && context.state.active) {
                    RunSign(kind: kind).font(.footnote.weight(.semibold))
                } else {
                    RunMark(height: 14).foregroundStyle(.white)
                }
            }
            .widgetURL(context.state.chat.flatMap(AppLink.chat))
        }
    }
}

/// As many lines as there is room for, which with large text is fewer. iOS
/// gives both places 160 points at most.
struct RunsList: View {
    let state: RunsActivity.ContentState
    let stale: Bool
    var island = false
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        if state.chats.isEmpty {
            RunsRow(state: state, stale: stale, marked: !island)
        } else if state.chats.count == 1, state.more(than: 1) == 0 {
            RunsOnly(chat: state.chats[0], clock: state.clock, stale: stale, marked: !island)
        } else if island {
            // Below the camera. Asked what fits, iOS names the room from before it opened.
            lines(size > .xLarge ? 2 : 3, marked: false)
        } else {
            ViewThatFits(in: .vertical) {
                lines(4)
                // A chat is worth more than the mark.
                if state.more(than: 4) == 0 { lines(4, marked: false) }
                lines(3)
                lines(2)
                lines(1)
            }
        }
    }

    private func lines(_ most: Int, marked: Bool = true) -> some View {
        RunsLines(chats: Array(state.chats.prefix(most)), more: state.more(than: most), stale: stale, marked: marked)
    }
}

/// The last line: what is left to say, and at its end the mark, small and
/// quiet. Without either there is none.
private struct RunsFoot<Said: View>: View {
    let marked: Bool
    @ViewBuilder let said: Said

    var body: some View {
        HStack(spacing: Space.medium) {
            said
            if marked {
                Spacer(minLength: 0)
                RunMark(height: 12).foregroundStyle(.secondary)
            }
        }
    }
}

/// There is room for its whole name, and for how long it has been working.
private struct RunsOnly: View {
    let chat: RunsActivity.Chat
    let clock: ClosedRange<Date>?
    let stale: Bool
    let marked: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Space.small) {
            RunName(chat: chat).font(.headline)
            RunsFoot(marked: marked) {
                RunStanding(kind: chat.state, stale: stale)
                if let clock, !stale { RunsSince(clock: clock) }
            }
            .font(.subheadline)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Beside the word it belongs to.
private struct RunsSince: View {
    let clock: ClosedRange<Date>

    var body: some View {
        RunsClock(clock: clock, alignment: .leading)
            .foregroundStyle(.secondary)
            .frame(maxWidth: 80, alignment: .leading)
    }
}

private struct RunsLines: View {
    let chats: [RunsActivity.Chat]
    let more: Int
    let stale: Bool
    let marked: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Space.medium) {
            ForEach(chats) { chat in
                line(chat)
            }
            if more > 0 {
                RunsFoot(marked: marked) {
                    (more == 1 ? Text("1 more") : Text("\(more) more")).font(.footnote).foregroundStyle(.secondary)
                }
            } else if marked {
                // Alone it is no line of its own, but stands half in the margin.
                RunsFoot(marked: true) {}.padding(.top, -Space.tight).padding(.bottom, -6)
            }
        }
        .font(.subheadline)
    }

    @ViewBuilder private func line(_ chat: RunsActivity.Chat) -> some View {
        let words = HStack(spacing: Space.medium) {
            RunName(chat: chat)
            Spacer(minLength: 0)
            RunStanding(kind: chat.state, stale: stale)
        }
        .accessibilityElement(children: .combine)
        if let url = AppLink.chat(chat.id) { Link(destination: url) { words } } else { words }
    }
}

/// The beginning of a chat's name. What is cut is always this, never how it stands.
private struct RunName: View {
    let chat: RunsActivity.Chat

    var body: some View {
        (chat.name.isEmpty ? Text("New chat") : Text(verbatim: chat.name))
            .lineLimit(1)
            .truncationMode(.tail)
            .foregroundStyle(.primary)
            // Lets iOS hide it wherever it redacts private content on a locked iPhone.
            .privacySensitive()
    }
}

private struct RunStanding: View {
    let kind: RunsActivity.Kind
    /// Nobody has confirmed for a while how it stands. How one ended stays true.
    let stale: Bool

    var body: some View {
        HStack(spacing: Space.small) {
            if stale && kind.active {
                Text("Open").foregroundStyle(.secondary)
            } else {
                RunSign(kind: kind)
                word.fontWeight(kind == .waiting ? .semibold : nil)
                    .foregroundStyle(kind == .waiting ? .primary : .secondary)
            }
        }
        .lineLimit(1)
        .fixedSize()
    }

    private var word: Text {
        switch kind {
        case .waiting: Text("Needs you")
        case .working: Text("Working")
        case .failed: Text("Failed")
        case .done: Text("Done")
        }
    }
}

/// By numbers, while the server has not yet said which chats these are.
private struct RunsRow: View {
    let state: RunsActivity.ContentState
    /// Nobody has confirmed for a while how the runs stand. How one ended
    /// stays true.
    let stale: Bool
    let marked: Bool

    private var unknown: Bool { state.kinds.isEmpty || (stale && state.active) }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.small) {
            if !unknown, state.kinds.count > 1 {
                first.font(.headline)
                RunsFoot(marked: marked) { rest.font(.subheadline).foregroundStyle(.secondary) }
            } else {
                RunsFoot(marked: marked) {
                    first.font(.headline)
                    if let clock = state.clock, !unknown { RunsSince(clock: clock) }
                }
            }
        }
        .lineLimit(1)
        .foregroundStyle(.primary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var first: some View {
        if unknown {
            state.chat == nil ? Text("Open consens") : Text("Open chat")
        } else if let kind = state.kinds.first {
            HStack(spacing: Space.medium) {
                if kind != .working { RunSign(kind: kind) }
                large(kind)
            }
        }
    }

    private func large(_ kind: RunsActivity.Kind) -> Text {
        let count = state.count(kind)
        if count > 1 { return small(kind) }
        return switch kind {
        case .waiting: Text("Needs you")
        case .working: Text("Working")
        case .failed: Text("Failed")
        case .done: Text("Done")
        }
    }

    private func small(_ kind: RunsActivity.Kind) -> Text {
        let count = state.count(kind)
        return switch kind {
        case .waiting: Text("\(count) need you")
        case .working: count == 1 ? Text("1 working") : Text("\(count) working")
        case .failed: count == 1 ? Text("1 failed") : Text("\(count) failed")
        case .done: Text("\(count) done")
        }
    }

    private var rest: Text {
        state.kinds.dropFirst(2).reduce(small(state.kinds[1])) { line, kind in
            Text("\(line) · \(small(kind))")
        }
    }
}

/// Beside the camera there is room for one thing: that somebody is waited
/// for, how long or how many work, or that all is done.
private struct RunsGlance: View {
    let state: RunsActivity.ContentState
    let stale: Bool

    var body: some View {
        if let kind = state.kinds.first, !(stale && state.active) {
            if kind != .working {
                HStack(spacing: Space.small) {
                    RunSign(kind: kind)
                    if state.count(kind) > 1 { number(state.count(kind)) }
                }
            } else if let clock = state.clock {
                RunsClock(clock: clock).frame(maxWidth: 44)
            } else {
                number(state.working)
            }
        }
    }

    private func number(_ count: Int) -> some View {
        Text(verbatim: "\(count)").monospacedDigit()
    }
}

private struct RunSign: View {
    let kind: RunsActivity.Kind

    var body: some View {
        switch kind {
        case .waiting:
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange).accessibilityHidden(true)
        case .failed: Image(systemName: "xmark.circle.fill").foregroundStyle(.red).accessibilityHidden(true)
        case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityHidden(true)
        case .working: EmptyView()
        }
    }
}
