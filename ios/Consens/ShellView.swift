import ConsensKit
import SwiftUI
import WebKit

/// consens.io/app edge to edge: the page draws under the status bar and
/// the home indicator and keeps clear of them with its own safe-area insets,
/// and it meets the keyboard itself (composer-keyboard.js, told by
/// `KeyboardRelay`). Until the page has painted, the cover stands over it.
struct ShellView: View {
    let shell: Shell
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            Color(.ground).ignoresSafeArea()
            WebView(shell.page)
                // The page's drawer follows a swipe from the left edge.
                .webViewBackForwardNavigationGestures(.disabled)
                // An app's surface does not zoom; the page's image viewer
                // zooms by itself (image-zoom.js).
                .webViewMagnificationGestures(.disabled)
                .webViewLinkPreviews(.disabled)
                .webViewContentBackground(.hidden)
                .background(WebViewAnchor { shell.adopt($0) })
                .allowsHitTesting(shell.phase == .ready)
                .accessibilityHidden(shell.phase != .ready)
                .overlay(alignment: .bottom) {
                    if shell.phase == .ready, let navigation = shell.navigation, navigation.visible {
                        AppTabBar(navigation: navigation, select: shell.select)
                            .transition(reduceMotion ? .identity : .move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: shell.navigation?.visible)
                .ignoresSafeArea(.keyboard)
            if shell.phase != .ready {
                Cover(phase: shell.phase, retrying: shell.retrying, retry: shell.retry)
                    // A disappearing cover may still be on screen when the
                    // first tap arrives. Only the offline button takes taps.
                    .allowsHitTesting(shell.phase.failed)
                    .transition(.asymmetric(insertion: .identity, removal: .opacity))
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: shell.phase)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: shell.retrying)
        .preferredColorScheme(shell.appearance.map { $0 == .dark ? .dark : .light })
    }
}
