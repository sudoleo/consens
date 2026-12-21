import AVFAudio
import ConsensKit
import Foundation
import Observation
import UIKit
import WebKit
import WidgetKit

/// The one page the app shows, and what the app does for it.
@Observable
final class Shell {
    enum Phase: Equatable {
        /// The page is on its way, or has not painted its first finished
        /// frame: the cover (the launch screen's picture) stands over it.
        case covered
        case ready
        case offline
        case unavailable

        var failed: Bool { self == .offline || self == .unavailable }
    }

    let config: AppConfig
    let google: GoogleSignIn
    let page: WebPage
    let chat: ChatSession
    private let launchDictation: LaunchDictation
    private let widgetAccess: WidgetAccess
    private(set) var phase: Phase = .covered
    private(set) var retrying = false
    private(set) var navigation: AppNavigation?
    /// The page's theme. Until the page says it, the one it said last time;
    /// nil only before it ever did (the system's then).
    private(set) var appearance: Appearance?

    /// Without the page's word (an older web, a script that failed) the cover
    /// goes this long after the page arrived.
    static let coverLimit: Duration = .seconds(4)

    @ObservationIgnored private let memory: AppearanceMemory
    @ObservationIgnored private let network = NetworkWatch()
    @ObservationIgnored private var opening: URL?
    /// The page the shell started on, or the one a widget opened: "Try
    /// again" loads it again.
    @ObservationIgnored private var entry: URL
    @ObservationIgnored private var loading: Task<Void, Never>?
    /// Counts the loads, so that only the latest one moves the cover.
    @ObservationIgnored private var visit = 0
    @ObservationIgnored private var watching: Task<Void, Never>?
    @ObservationIgnored private var uncovering: Task<Void, Never>?
    @ObservationIgnored private weak var webView: WKWebView?
    @ObservationIgnored private var selectionMenu: SelectionMenu?
    @ObservationIgnored private var haptics: Haptics?
    @ObservationIgnored private var keyboard: KeyboardRelay?
    @ObservationIgnored private var keyboardDelivery: Task<Void, Never>?
    @ObservationIgnored private var keyboardEdge: KeyboardMotion?

    init(
        config: AppConfig, google: GoogleSignIn,
        memory: AppearanceMemory = AppearanceMemory(store: Defaults()),
        widgetCredentials: any OpsCredentialStore
    ) throws {
        self.config = config
        self.google = google
        self.memory = memory
        entry = config.home
        widgetAccess = WidgetAccess(config: config, credentials: widgetCredentials)
        appearance = memory.remembered
        let relay = ShellRelay()
        let policy = HostPolicy(config: config)
        launchDictation = LaunchDictation(origin: config.origin)
        let content = WKUserContentController()
        content.addUserScript(
            WKUserScript(
                source: try BridgeManifest.current.injectionScript(), injectionTime: .atDocumentStart,
                forMainFrameOnly: true, in: .page))
        content.addScriptMessageHandler(
            BridgeHandler(relay: relay, policy: policy), contentWorld: .page, name: Bridge.handlerName)
        var configuration = WebPage.Configuration()
        configuration.userContentController = content
        configuration.deviceSensorAuthorization = .init { permission, frame, origin in
            guard permission == .mediaCapture(.microphone), frame.isMainFrame,
                policy.isOwnOrigin(scheme: origin.protocol, host: origin.host, port: origin.port),
                let shell = relay.shell, shell.phase == .ready, shell.page.url?.path == "/app",
                UIApplication.shared.applicationState == .active,
                AVAudioApplication.shared.recordPermission == .granted
            else { return .prompt }
            if shell.chat.takeMicrophoneTap() { return .grant }
            return shell.canRecordAtLaunch && shell.launchDictation.takeGrant() ? .grant : .prompt
        }
        // Server logs tell the app from Safari by this; nothing stores it.
        configuration.applicationNameForUserAgent = "ConsensApp/\(Bundle.main.marketingVersion)"
        page = WebPage(
            configuration: configuration, navigationDecider: Router(policy: policy, relay: relay),
            dialogPresenter: Dialogs())
        chat = ChatSession(page: page, origin: config.origin)
        #if DEBUG
            page.isInspectable = true
        #endif
        relay.shell = self
    }

    /// The shell for this build. Release builds always show consens.io;
    /// a debug build may be pointed at a local server with
    /// `CONSENS_BASE_URL` (docs/ios-app.md).
    static func launch() -> Shell {
        let info = Bundle.main.object(forInfoDictionaryKey: "ConsensBaseURL") as? String
        #if DEBUG
            let override = ProcessInfo.processInfo.environment["CONSENS_BASE_URL"]
        #else
            let override: String? = nil
        #endif
        let clientID = Bundle.main.object(forInfoDictionaryKey: "ConsensGoogleClientID") as? String ?? ""
        let keychainGroup = Bundle.main.object(forInfoDictionaryKey: OpsKeychainGroup.infoKey)
        do {
            return try Shell(
                config: AppConfig.resolve(infoValue: info, override: override),
                google: GoogleSignIn(clientID: clientID),
                widgetCredentials: KeychainCredentialStore(
                    accessGroup: OpsKeychainGroup.resolve(infoValue: keychainGroup)))
        } catch {
            fatalError(
                "Config/Info.plist: ConsensBaseURL, ConsensGoogleClientID or ConsensKeychainGroup is not usable: \(error)"
            )
        }
    }

    /// Starts on `/app`, or on the page a widget's link named when that
    /// link launched the app.
    func start(at link: URL? = nil) {
        guard watching == nil else { return }
        watching = Task { [weak self] in await self?.reloadAfterCrashes() }
        entry = link.flatMap { AppLink.page(for: $0, at: config) } ?? config.home
        open(entry)
        network.start { [weak self] in self?.networkReturned() }
        FilePicker.removeEarlierPicks()
    }

    /// "Try again" in the offline view.
    func retry() {
        guard phase.failed, !retrying else { return }
        haptics?.play(.light)
        reconnect()
    }

    private func reconnect() {
        retrying = true
        open(entry)
    }

    /// A widget's link while the app runs. Only the links `AppLink` knows
    /// open a page, and only of this origin: `HostPolicy` keeps it in the
    /// shell.
    func follow(_ link: URL) {
        guard let page = AppLink.page(for: link, at: config) else { return }
        entry = page
        open(page)
    }

    /// SwiftUI's web view, once it stands in the window (ShellView).
    func adopt(_ webView: WKWebView) {
        guard self.webView !== webView else { return }
        self.webView = webView
        let selection = SelectionMenu(shell: self)
        selectionMenu = WebViewTuning.apply(to: webView, selection: selection) ? selection : nil
        if phase == .ready { selectionMenu?.activate() }
        haptics = Haptics(view: webView)
        chat.haptics = haptics
        keyboard = KeyboardRelay(
            webView: webView, tell: { [weak self] motion in self?.tell(motion) },
            dismissed: { [weak self] in self?.blurField() })
    }

    private func open(_ url: URL) {
        // The newer load replaces the older one in WebKit. Cancelling the
        // older one's events would stop the page and the newer load with it
        // (a widget's link right after the start), so they are only ignored.
        visit += 1
        let visit = visit
        opening = url
        let navigation = page.load(URLRequest(url: url, timeoutInterval: 15))
        loading = Task { [weak self] in
            do {
                for try await event in navigation where event == .committed {
                    guard !Task.isCancelled, self?.visit == visit else { return }
                    self?.arrived()
                }
            } catch {
                guard let self, !Task.isCancelled, self.visit == visit else { return }
                // A server that times out does not mean the phone is offline.
                self.failed(self.network.offline ? .offline : .unavailable)
            }
        }
    }

    // A server error is a successful navigation to WebKit. Reject it
    // before it replaces the cover with the server's error document.
    // Once the first document commits, previews and frames are the
    // page's responsibility, even if they request this same URL.
    func rejectLaunchResponse(_ response: URLResponse) -> Bool {
        guard let opening, response.url == opening, let http = response as? HTTPURLResponse,
            http.statusCode >= 400 || http.statusCode == 204 || http.statusCode == 205
        else { return false }
        loading?.cancel()
        failed(.unavailable)
        return true
    }

    private func failed(_ failure: Phase) {
        launchDictation.invalidate()
        opening = nil
        uncovering?.cancel()
        retrying = false
        // A working page stays usable even if a later request fails.
        if phase != .ready {
            chat.endEditing()
            phase = failure
        }
    }

    /// The page is coming. The cover waits for it to say it has painted,
    /// but not for ever.
    private func arrived() {
        opening = nil
        guard phase != .ready else { return }
        uncovering?.cancel()
        uncovering = Task { [weak self] in
            try? await Task.sleep(for: Self.coverLimit)
            guard !Task.isCancelled else { return }
            self?.uncover()
        }
    }

    private func uncover() {
        uncovering?.cancel()
        guard phase == .covered || retrying else { return }
        retrying = false
        chat.handOffIfNeeded()
        phase = .ready
    }

    /// Back online while the offline view shows: it tries by itself.
    private func networkReturned() {
        guard phase.failed, !retrying else { return }
        reconnect()
    }

    /// iOS ends a web content process under memory pressure, mostly while
    /// the app is in the background; the page is blank afterwards. The cover
    /// stands over it until the page has painted again.
    private func reloadAfterCrashes() async {
        while !Task.isCancelled {
            do {
                for try await event in page.navigations where event == .committed {
                    // A reload may land on a page that doesn't use the tab bar.
                    navigation = nil
                    launchDictation.documentCommitted()
                    chat.committed()
                }
                return
            } catch WebPage.NavigationError.webContentProcessTerminated {
                guard !phase.failed || retrying else { continue }
                if phase == .ready { phase = .covered }
                open(page.url ?? config.home)
            } catch {
                // A failed navigation keeps the page that was there.
            }
        }
    }

    /// The keyboard's next move, for composer-keyboard.js. Dispatched as an
    /// event: a page that does not listen (an older web) is not bothered.
    private func tell(_ motion: KeyboardMotion) {
        keyboardEdge = motion
        // Leave UIKit's event dispatch before entering WebKit. When several
        // corrections arrive in the same turn only the last edge matters.
        keyboardDelivery?.cancel()
        keyboardDelivery = Task { [page] in
            guard !Task.isCancelled else { return }
            _ = try? await page.callJavaScript(
                "window.dispatchEvent(new CustomEvent(name, { detail }))",
                arguments: ["name": KeyboardMotion.eventName, "detail": motion.detail])
        }
    }

    /// The field lets go once the keyboard was pulled away, so the page
    /// looks as it does without one.
    private func blurField() {
        Task { [page] in _ = try? await page.callJavaScript("document.activeElement?.blur?.()") }
    }

    func select(_ tab: AppNavigation.Tab, previewed: Bool = false) async {
        launchDictation.invalidate()
        guard phase == .ready, navigation?.visible == true else { return }
        if tab != .chat, chat.controls?.visible == true {
            await chat.finishEditing()
            guard phase == .ready, navigation?.visible == true else { return }
        }
        // A tap on the bar can be the first interaction after launch. A
        // focused HTML field alone then has no responder for its keyboard.
        if tab == .chat, navigation?.tab == .chat, chat.controls?.visible != true {
            webView?.becomeFirstResponder()
        }
        // A modal can open between touch-down and delivery. The page checks again.
        _ = try? await page.callJavaScript(
            "window.dispatchEvent(new CustomEvent(name, {detail: {tab, previewed}}))",
            arguments: ["name": AppNavigation.eventName, "tab": tab.rawValue, "previewed": previewed])
    }

    private var canRecordAtLaunch: Bool {
        phase == .ready && page.url == config.home && !chat.interacted && chat.draft.isEmpty
            && UIApplication.shared.applicationState == .active
            && AVAudioApplication.shared.recordPermission == .granted
    }

    func leftForeground() {
        chat.forgetMicrophoneTap()
        launchDictation.invalidate()
        guard phase == .ready else { return }
        Task { [page] in
            _ = try? await page.callJavaScript("window.App?.dictation?.interruptLaunch?.()")
        }
    }

    private func handle(_ request: LaunchDictationRequest) async -> BridgeReply {
        guard page.url?.path == "/app" else { return .refused(.forbidden) }
        let account = request.account
        switch request.action {
        case .status:
            if AVAudioApplication.shared.recordPermission != .granted, launchDictation.enabled(for: account) {
                launchDictation.set(false, for: account)
            }
            return .done(completed: launchDictation.enabled(for: account))
        case .disable:
            launchDictation.set(false, for: account)
            return .done(completed: true)
        case .enable:
            guard phase == .ready, navigation?.tab == .profile, let channel = chat.controls?.channel,
                UIApplication.shared.applicationState == .active
            else { return .refused(.failed) }
            return await launchDictation.enable(for: account) { [weak self] in
                self?.chat.controls?.channel == channel && self?.navigation?.tab == .profile
            }
        case .begin:
            let ready = canRecordAtLaunch && chat.controls?.surface == .start && navigation?.tab == .chat
            return .done(completed: launchDictation.begin(for: account, ready: ready))
        }
    }

    func perform(_ command: BridgeCommand) async -> BridgeReply {
        switch command {
        case .launchDictation(let request):
            return await handle(request)
        case .appearance(let scheme):
            guard appearance != scheme else { return .done() }
            appearance = scheme
            memory.remember(scheme)
            return .done()
        case .openExternal(let url):
            return await UIApplication.shared.open(url) ? .done() : .refused(.failed)
        case .saveFile(let file):
            do {
                return .done(completed: try await Presenter.share(file))
            } catch {
                return .refused(.failed)
            }
        case .signInWithGoogle:
            switch await GoogleLogin.idToken(google) {
            case .success(let token): return .signedIn(idToken: token)
            case .failure(let failure): return .refused(failure)
            }
        case .haptic(let kind):
            haptics?.play(kind)
            return .done()
        case .navigation(let state):
            navigation = state
            return .done()
        case .chatControls(let state):
            // The first keystroke can precede both WebKit and the page's
            // keyboard listener. Replay only the current edge, without motion.
            if chat.controls == nil, let edge = keyboardEdge, edge.height > 0 {
                tell(KeyboardMotion(height: edge.height, duration: 0, curve: edge.curve))
            }
            chat.accept(state)
            return .done(completed: true)
        case .share(let content):
            guard let completed = await Presenter.share(content) else { return .refused(.failed) }
            return .done(completed: completed)
        case .ready:
            uncover()
            selectionMenu?.activate()
            return .done()
        case .pickFiles(let request):
            return await FilePicker.pick(request)
        case .widgetAccess(let request):
            // BridgeHandler answers only consens' own top frame: no other
            // site can hand the widget a token or learn which one it holds.
            let (reply, changed) = widgetAccess.handle(request)
            if changed { WidgetCenter.shared.reloadAllTimelines() }
            return reply
        }
    }

    func browse(_ url: URL) {
        Presenter.browse(url)
    }

    func handOff(_ url: URL) async {
        _ = await UIApplication.shared.open(url)
    }
}

extension Bundle {
    var marketingVersion: String {
        object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }
}

/// The app's remembered values in UserDefaults. In the app and not in
/// ConsensKit: the widget links ConsensKit as well, and its privacy
/// manifest names no UserDefaults use, because it has none.
nonisolated final class Defaults: PreferenceStore {
    private let defaults: UserDefaults

    init(_ defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func string(forKey key: String) -> String? { defaults.string(forKey: key) }
    func set(_ value: Any?, forKey key: String) { defaults.set(value, forKey: key) }
}
