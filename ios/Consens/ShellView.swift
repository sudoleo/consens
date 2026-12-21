import ConsensKit
import SwiftUI
import WebKit

/// The document keeps its full viewport while the native editor follows
/// the keyboard independently. Only the foreground surface accepts taps.
struct ShellView: View {
    let shell: Shell
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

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
            if shell.phase == .ready, let controls = shell.chat.controls, controls.showsHeader {
                if controls.surface == .start && controls.mark == true && !shell.chat.editing {
                    StartMark(chat: shell.chat, controls: controls)
                        .ignoresSafeArea()
                        .transition(.opacity)
                }
                VStack {
                    ChatHeader(chat: shell.chat, controls: controls)
                    Spacer(minLength: 0)
                }
                .ignoresSafeArea(.keyboard)
            }
            if shell.phase != .ready {
                Cover(phase: shell.phase, retrying: shell.retrying, retry: shell.retry)
                    // A disappearing cover may still be on screen when the
                    // first tap arrives. Only the offline button takes taps.
                    .allowsHitTesting(shell.phase.failed)
                    .transition(.asymmetric(insertion: .identity, removal: .opacity))
            }
            ChatComposer(chat: shell.chat, launching: shell.phase == .covered)
                .ignoresSafeArea(.keyboard)
                .accessibilityHidden(
                    shell.phase != .covered && (shell.phase != .ready || shell.chat.controls?.visible != true)
                )
                .opacity(shell.phase.failed ? 0 : 1)
                .allowsHitTesting(
                    shell.phase == .covered || (shell.phase == .ready && shell.chat.controls?.visible == true))
            if shell.phase == .ready, let controls = shell.chat.controls, let voice = controls.voice {
                DictationButtons(chat: shell.chat, voice: voice)
                    .environment(\.locale, Locale(identifier: controls.language.rawValue))
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .ignoresSafeArea(.keyboard)
                    .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: shell.phase)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: shell.retrying)
        .preferredColorScheme(shell.appearance.map { $0 == .dark ? .dark : .light })
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { shell.leftForeground() }
        }
    }
}
