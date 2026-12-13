import ConsensKit
import SwiftUI

/// A single WebPage holds the draft, live answer and scroll position across
/// all four destinations. Only the controls are native.
struct AppTabBar: View {
    let navigation: AppNavigation
    let select: (AppNavigation.Tab) async -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        HStack(spacing: 0) {
            ForEach(AppNavigation.Tab.allCases, id: \.self) { tab in
                item(tab)
            }
        }
        .padding(.horizontal, 8)
        .frame(height: CGFloat(BridgeManifest.current.tabBarHeight))
        .background(Color(.ground).ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
        .environment(\.locale, Locale(identifier: navigation.language.rawValue))
    }

    private func item(_ tab: AppNavigation.Tab) -> some View {
        let selected = navigation.tab == tab
        let secondary = contrast == .increased ? 0.82 : 0.64
        return Button {
            Task { await select(tab) }
        } label: {
            VStack(spacing: 4) {
                Image(systemName: tab.symbol)
                    .symbolVariant(selected ? .fill : .none)
                    .font(.system(size: 21, weight: selected ? .medium : .regular))
                    .frame(height: 24)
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
        .accessibilityAddTraits(selected ? .isSelected : [])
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
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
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
