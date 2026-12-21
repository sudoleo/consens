import ConsensKit
import SwiftUI

/// A preview must not switch pages or change the reader's scroll position.
struct TabSlide: Equatable {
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
    let navigation: AppNavigation
    let select: (AppNavigation.Tab, Bool) async -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    @GestureState private var sliding = false
    @State private var slide: TabSlide?
    @State private var landing: AppNavigation.Tab?

    private var preview: AppNavigation.Tab? {
        slide?.origin == navigation.tab ? slide?.target : nil
    }

    var body: some View {
        GeometryReader { area in
            let tabs = AppNavigation.Tab.allCases
            let width = area.size.width / CGFloat(tabs.count)
            let active = preview ?? landing ?? navigation.tab
            let following = preview != nil && !reduceMotion
            let stop = TabSlide.center(of: active, width: width)
            ZStack {
                Capsule()
                    .fill(Color(.ink).opacity(contrast == .increased ? 0.16 : 0.09))
                    .frame(width: width)
                    .scaleEffect(x: following ? 1.04 : 1, y: following ? 1.1 : 1)
                    .position(x: following ? slide?.center ?? stop : stop, y: area.size.height / 2)
                    .animation(
                        reduceMotion ? nil : (following ? .interactiveSpring(duration: 0.12) : .snappy(duration: 0.24)),
                        value: following ? slide?.center : stop
                    )
                    .allowsHitTesting(false)
                HStack(spacing: 0) {
                    ForEach(tabs, id: \.self) { tab in
                        item(tab, selected: tab == active)
                    }
                }
            }
            .contentShape(.rect)
            .highPriorityGesture(drag(in: area.size))
        }
        .padding(4)
        .frame(height: CGFloat(BridgeManifest.current.tabBarHeight))
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 16)
        .sensoryFeedback(.selection, trigger: preview) { old, new in
            new != nil && (old ?? navigation.tab) != new
        }
        // A system gesture can cancel the drag without calling onEnded.
        .onChange(of: sliding) { if !sliding { slide = nil } }
        .onChange(of: navigation.tab) { landing = nil }
        // A dialog may have opened since touch-down. Don't leave a
        // provisional choice selected if the web view refused the switch.
        .task(id: landing) {
            guard landing != nil else { return }
            try? await Task.sleep(for: .milliseconds(350))
            if !Task.isCancelled { landing = nil }
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        .environment(\.locale, Locale(identifier: navigation.language.rawValue))
    }

    private func drag(in size: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 9)
            .updating($sliding) { _, state, _ in state = true }
            .onChanged { value in
                guard slide != nil || abs(value.translation.width) > abs(value.translation.height) else { return }
                let origin = slide?.origin ?? navigation.tab
                slide = TabSlide(origin: origin, at: value.location, in: size, previous: slide)
            }
            .onEnded { value in
                defer { self.slide = nil }
                guard let slide, slide.origin == navigation.tab,
                    let tab = TabSlide(origin: slide.origin, at: value.location, in: size, previous: slide).target,
                    tab != navigation.tab
                else { return }
                landing = tab
                Task { await select(tab, true) }
            }
    }

    private func item(_ tab: AppNavigation.Tab, selected: Bool) -> some View {
        let secondary = contrast == .increased ? 0.82 : 0.64
        return Button {
            landing = nil
            Task { await select(tab, false) }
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
        .buttonStyle(TabPress(reduceMotion: reduceMotion))
        .accessibilityIdentifier("navigation.\(tab.rawValue)")
        .accessibilityAddTraits(navigation.tab == tab ? .isSelected : [])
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

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.93 : 1)
            .animation(
                reduceMotion || configuration.isPressed ? nil : .easeOut(duration: 0.14), value: configuration.isPressed
            )
    }
}

extension AppNavigation.Tab {
    fileprivate var symbol: String {
        switch self {
        case .chat: "bubble.left.and.bubble.right"
        case .history: "clock"
        case .watches: "eye"
        case .profile: "person.crop.circle"
        }
    }

    fileprivate var title: Text {
        switch self {
        case .chat: Text("Chat")
        case .history: Text("History")
        case .watches: Text("Watches")
        case .profile: Text("Profile")
        }
    }
}
