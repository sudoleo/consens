import ConsensKit
import SwiftUI
import WebKit

/// The document keeps its full viewport while the native editor follows
/// the keyboard independently. Only the foreground surface accepts taps.
struct ShellView: View {
    /// Nil in the app's very first frame (ShellScene). What stands there
    /// already keeps its place and its views when the shell arrives.
    let shell: Shell?
    let chat: ChatSession
    let start: StartLook?
    let appearance: Appearance?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.scenePhase) private var scenePhase
    /// An iPhone with a home button has no safe area at the bottom, and
    /// field and bar would lie on the edge of the glass.
    @State private var lift: CGFloat = 0

    var body: some View {
        let phase = shell?.phase ?? .covered
        let leaving = shell?.showsChat == false
        ZStack {
            Color(.ground).ignoresSafeArea()
            if let shell {
                WebView(shell.page)
                    // The page's drawer follows a swipe from the left edge.
                    .webViewBackForwardNavigationGestures(.disabled)
                    // An app's surface does not zoom; the page's image viewer
                    // zooms by itself (image-zoom.js).
                    .webViewMagnificationGestures(.disabled)
                    .webViewLinkPreviews(.disabled)
                    .webViewContentBackground(.hidden)
                    .background(WebViewAnchor { shell.adopt($0) })
                    .allowsHitTesting(phase == .ready)
                    .accessibilityHidden(phase != .ready)
                    .ignoresSafeArea(.keyboard)
            }
            cover(phase) {
                if phase == .covered, let start {
                    StartProgress(language: start.navigation.language)
                        .transition(.asymmetric(insertion: .identity, removal: .opacity))
                }
            }
            StartGround(
                shown: shell?.opensElsewhere != true && (start?.controls ?? chat.presentation)?.surface == .start)
            ShellControls(shell: shell, chat: chat, start: start)
            cover(phase) {
                if phase != .ready, start == nil {
                    Cover(phase: phase, retrying: shell?.retrying == true, retry: { shell?.retry() })
                        // A disappearing cover may still be on screen when the
                        // first tap arrives. Only the offline button takes taps.
                        .allowsHitTesting(phase.failed)
                        .transition(.asymmetric(insertion: .identity, removal: .opacity))
                }
            }
            let elsewhere = shell?.opensElsewhere == true
            let launching = phase == .covered && !elsewhere
            let writable = launching || (phase == .ready && chat.presentation?.visible == true && !leaving)
            ChatComposer(chat: chat, launching: launching, start: start?.controls, leaving: leaving || elsewhere)
                .ignoresSafeArea(.keyboard)
                .accessibilityHidden(!writable)
                .opacity(phase.failed ? 0 : 1)
                .animation(fade, value: phase)
                .allowsHitTesting(writable)
            let voice = phase == .ready ? chat.presentation?.voice : nil
            ZStack {
                if let voice, let language = chat.presentation?.language {
                    DictationButtons(chat: chat, voice: voice)
                        .environment(\.locale, Locale(identifier: language.rawValue))
                        .transition(.opacity)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            .ignoresSafeArea(.keyboard)
            .animation(fade, value: voice?.phase)
        }
        .safeAreaPadding(.bottom, lift)
        .background {
            Color.clear
                .ignoresSafeArea(.keyboard)
                .onGeometryChange(for: Bool.self) {
                    $0.safeAreaInsets.bottom > 0
                } action: { inset in
                    lift = inset ? 0 : 8
                }
        }
        .preferredColorScheme(scheme)
        .onChange(of: phase == .ready && voiceOver, initial: true) { wasReading, reading in
            guard phase == .ready, wasReading || reading else { return }
            Task { await shell?.keepAnswersForReading(reading) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { shell?.cameToFront() } else { shell?.leftForeground() }
        }
    }

    private var fade: Animation? { reduceMotion ? nil : .easeOut(duration: 0.12) }

    private var scheme: ColorScheme? {
        switch appearance {
        case .light: .light
        case .dark: .dark
        case .system, nil: nil
        }
    }

    /// What hides the page fades by itself. The same animation around all
    /// of the view would also move controls that arrive with the page.
    private func cover(_ phase: Shell.Phase, @ViewBuilder _ content: () -> some View) -> some View {
        ZStack(content: content)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .animation(fade, value: phase)
            .animation(fade, value: shell?.retrying)
    }
}

/// The native controls around the page: the ones it names or, until it has
/// spoken, those of the last start. Without a last start they wait under the
/// cover, so that its fall only uncovers them and no glass has to be built
/// during its fade.
private struct ShellControls: View {
    let shell: Shell?
    let chat: ChatSession
    let start: StartLook?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let rising = AnyTransition.move(edge: .bottom).combined(with: .opacity)
    /// The field of an opening chat stands where the bar just was, and both
    /// are glass: the bar is gone before it has sunk.
    private let sinking = AnyTransition.move(edge: .bottom)
        .combined(with: .opacity.animation(.easeOut(duration: 0.09)))

    var body: some View {
        let ready = shell?.phase == .ready
        let navigation = start?.navigation ?? shell?.navigation
        ZStack {
            VStack {
                Spacer(minLength: 0)
                if let navigation, navigation.visible {
                    AppTabBar(shell: shell, navigation: navigation)
                        .transition(reduceMotion ? .identity : .asymmetric(insertion: rising, removal: sinking))
                }
            }
            .frame(maxWidth: .infinity)
            // Before the page is ready the bar takes its place at once. Its
            // entrance would otherwise still run when the cover falls. After
            // that it moves as the field does (ChatComposer): on New chat both
            // rise by the bar's height, and the gap between them holds.
            .animation(reduceMotion || !ready ? nil : .spring(duration: 0.26, bounce: 0), value: navigation?.visible)
            .ignoresSafeArea(.keyboard)
            // The shell keeps a tap on the remembered bar for the page.
            .allowsHitTesting(ready || (shell != nil && start != nil))
            .accessibilityHidden(!ready && start == nil)
            let controls = start?.controls ?? chat.presentation
            let headed = controls?.showsHeader == true && shell?.showsChat != false
            ZStack {
                if headed, let controls {
                    ChatHeader(chat: chat, controls: controls)
                        .transition(.asymmetric(insertion: .opacity, removal: .identity))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .ignoresSafeArea(.keyboard)
            .animation(reduceMotion || !ready ? nil : .easeOut(duration: 0.12), value: headed)
            // Their menus come from the page.
            .allowsHitTesting(ready && start == nil)
            .accessibilityHidden(!ready || start != nil)
        }
    }
}

/// Glass shows on what lies behind it. Towards the field the ground of the
/// start is a little darker, or lighter in the dark; a chat has its text.
private struct StartGround: View {
    let shown: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        LinearGradient(
            stops: [.init(color: .clear, location: 0.45), .init(color: tone, location: 1)],
            startPoint: .top, endPoint: .bottom
        )
        .ignoresSafeArea()
        .opacity(shown ? 1 : 0)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: shown)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var tone: Color { scheme == .dark ? .white.opacity(0.2) : .black.opacity(0.14) }
}

/// The ground under the remembered start. It says that the page is still
/// loading as late as the cover does, in the middle of the room above the
/// field.
private struct StartProgress: View {
    let language: AppNavigation.Language
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var waiting = false

    var body: some View {
        GeometryReader { screen in
            if waiting {
                ProgressView()
                    .accessibilityLabel(Text("Loading"))
                    .position(x: screen.size.width / 2, y: max(0, screen.size.height - 190) / 2)
            }
        }
        .background(Color(.ground).ignoresSafeArea())
        .environment(\.locale, Locale(identifier: language.rawValue))
        .task {
            try? await Task.sleep(for: .milliseconds(1300))
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { waiting = true }
        }
    }
}
