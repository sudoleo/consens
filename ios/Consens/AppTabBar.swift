import ConsensKit
import SwiftUI

/// A preview must not switch pages or change the reader's scroll position.
struct TabSlide: Equatable {
    // At the exact center of a tab only the size changes on release.
    struct Marker: Equatable {
        let center: CGFloat
        let following: Bool

        init(finger: CGFloat?, stop: CGFloat) {
            center = finger ?? stop
            following = finger != nil
        }
    }

    private static let tabs = AppNavigation.Tab.allCases
    let origin: AppNavigation.Tab
    let target: AppNavigation.Tab?
    let center: CGFloat

    init(origin: AppNavigation.Tab, at point: CGPoint, in size: CGSize, previous: Self?) {
        self.origin = origin
        let width = max(1, size.width / CGFloat(Self.tabs.count))
        guard CGRect(origin: .zero, size: size).insetBy(dx: -16, dy: -18).contains(point) else {
            target = nil
            center = 0
            return
        }
        // A little hysteresis keeps a thumb resting on a boundary from
        // alternating between choices (and firing two selection ticks).
        let index = min(Self.tabs.count - 1, max(0, Int(point.x / width)))
        if let last = previous?.target, abs(point.x - Self.center(of: last, width: width)) < width / 2 + 5 {
            target = last
        } else {
            target = Self.tabs[index]
        }
        let left = width / 2
        let right = size.width - left
        let x = min(right, max(left, point.x))
        // Pull slightly towards the closest stop, continuously across
        // boundaries. Give at the ends instead of hitting a hard wall.
        center = x + sin(x / width * 2 * .pi) * width * 0.065 + (point.x - x) * 0.1
    }

    static func center(of tab: AppNavigation.Tab, width: CGFloat) -> CGFloat {
        (CGFloat(tabs.firstIndex(of: tab) ?? 0) + 0.5) * width
    }
}

struct AppTabBar: View {
    /// Nil in the app's very first frame.
    let shell: Shell?
    let navigation: AppNavigation

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    @GestureState private var sliding = false
    @State private var slide: TabSlide?

    private var marked: AppNavigation.Tab { shell?.landing ?? navigation.tab }
    private var preview: AppNavigation.Tab? { slide?.origin == marked ? slide?.target : nil }

    var body: some View {
        GeometryReader { area in
            let tabs = AppNavigation.Tab.allCases
            let width = area.size.width / CGFloat(tabs.count)
            let active = preview ?? marked
            let marker = TabSlide.Marker(
                finger: preview != nil && !reduceMotion ? slide?.center : nil,
                stop: TabSlide.center(of: active, width: width))
            ZStack {
                Capsule()
                    .fill(Color(.ink).opacity(contrast == .increased ? 0.16 : 0.09))
                    .frame(width: width)
                    .scaleEffect(x: marker.following ? 1.04 : 1, y: marker.following ? 1.1 : 1)
                    .position(x: marker.center, y: area.size.height / 2)
                    .animation(
                        reduceMotion
                            ? nil : (marker.following ? .interactiveSpring(duration: 0.12) : .snappy(duration: 0.24)),
                        value: marker
                    )
                    .allowsHitTesting(false)
                TabButtons(shell: shell, current: navigation.tab, active: active, preview: preview)
            }
            .contentShape(.rect)
            .highPriorityGesture(drag(in: area.size))
        }
        .padding(4)
        .frame(height: CGFloat(BridgeManifest.current.tabBarHeight))
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 16)
        .sensoryFeedback(.selection, trigger: preview) { old, new in
            new != nil && (old ?? marked) != new
        }
        // A system gesture can cancel the drag without calling onEnded.
        .onChange(of: sliding) { if !sliding { slide = nil } }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        .environment(\.locale, Locale(identifier: navigation.language.rawValue))
    }

    private func drag(in size: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 9)
            .updating($sliding) { _, state, _ in state = true }
            .onChanged { value in
                guard slide != nil || abs(value.translation.width) > abs(value.translation.height) else { return }
                let origin = slide?.origin ?? marked
                slide = TabSlide(origin: origin, at: value.location, in: size, previous: slide)
            }
            .onEnded { value in
                defer { self.slide = nil }
                guard let slide, slide.origin == marked,
                    let tab = TabSlide(origin: slide.origin, at: value.location, in: size, previous: slide).target,
                    tab != marked
                else { return }
                // Mark the choice in this event, before the preview goes away.
                Task.immediate { await shell?.select(tab, previewed: true) }
            }
    }
}

/// Keep the four labels and symbols independent of each pixel of a slide.
private struct TabButtons: View {
    let shell: Shell?
    let current: AppNavigation.Tab
    let active: AppNavigation.Tab
    let preview: AppNavigation.Tab?

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        HStack(spacing: 0) {
            ForEach(AppNavigation.Tab.allCases, id: \.self) { tab in
                item(tab, selected: tab == active)
            }
        }
    }

    private func item(_ tab: AppNavigation.Tab, selected: Bool) -> some View {
        let secondary = contrast == .increased ? 0.82 : 0.64
        return Button {
            Task.immediate { await shell?.select(tab) }
        } label: {
            VStack(spacing: 1) {
                Image(systemName: tab.symbol)
                    .symbolVariant(selected ? .fill : .none)
                    .font(.system(size: 20, weight: selected ? .medium : .regular))
                    .frame(height: 23)
                    .scaleEffect(preview == tab && !reduceMotion ? 1.12 : 1)
                    .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: preview == tab)
                    .accessibilityHidden(true)
                tab.title
                    .font(.caption2.weight(selected ? .semibold : .medium))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
            .foregroundStyle(Color(.ink).opacity(selected ? 1 : secondary))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(TabPress(reduceMotion: reduceMotion, touched: { shell?.touchedTab() }))
        .accessibilityIdentifier("navigation.\(tab.rawValue)")
        .accessibilityAddTraits(current == tab ? .isSelected : [])
        .accessibilityShowsLargeContentViewer {
            Label {
                tab.title
            } icon: {
                Image(systemName: tab.symbol)
            }
        }
    }
}

private struct TabPress: ButtonStyle {
    let reduceMotion: Bool
    let touched: () -> Void

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.93 : 1)
            .animation(
                reduceMotion || configuration.isPressed ? nil : .easeOut(duration: 0.14), value: configuration.isPressed
            )
            .onChange(of: configuration.isPressed) { if configuration.isPressed { touched() } }
    }
}

extension AppNavigation.Tab {
    fileprivate var symbol: String {
        switch self {
        case .chat: "bubble.left.and.bubble.right"
        case .history: "clock"
        case .watches: "calendar"
        case .profile: "person.crop.circle"
        }
    }

    fileprivate var title: Text {
        switch self {
        case .chat: Text("Chat")
        case .history: Text("History")
        case .watches: Text("Scheduled")
        case .profile: Text("Profile")
        }
    }
}
