import ConsensKit
import SwiftUI
import WebKit

/// consens.io/app edge to edge: the page draws under the status bar and
/// the home indicator and keeps clear of them with its own safe-area insets,
/// and it meets the keyboard itself (composer-keyboard.js), as in Safari.
struct ShellView: View {
    let shell: Shell

    var body: some View {
        ZStack {
            Color(.ground).ignoresSafeArea()
            WebView(shell.page)
                // The page's drawer follows a swipe from the left edge.
                .webViewBackForwardNavigationGestures(.disabled)
                .webViewContentBackground(.hidden)
                .ignoresSafeArea(.keyboard)
                .opacity(shell.phase == .offline ? 0 : 1)
            if shell.phase == .offline {
                OfflineView(retry: shell.retry)
            }
        }
        .preferredColorScheme(shell.appearance.map { $0 == .dark ? .dark : .light })
        .task { shell.start() }
    }
}
