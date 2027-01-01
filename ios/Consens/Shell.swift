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
    /// What other apps shared (nil without the App Group).
    private let inbox: ShareInbox?
    private let notices: Notices
    private let live: LiveRuns
    private let runs: RunsDisplay
    private(set) var phase: Phase = .covered
    private(set) var retrying = false
    private(set) var navigation: AppNavigation?
    /// The last start, shown in place of the cover until the page has said
    /// how it stands. Nil when the next page will not be that start.
    private(set) var start: StartLook?
    /// The tab a finger chose, marked before the page has followed.
    private(set) var landing: AppNavigation.Tab?
    /// Whether the chat's own controls belong on screen. They leave with the
    /// tap on another tab, and the page reports its tab before its controls,
    /// so they stay away in between. A refused tap brings them back. The
    /// remembered start stays: no page stands behind it yet.
    var showsChat: Bool { start != nil || (landing ?? navigation?.tab ?? .chat) == .chat }
    /// The page's theme. Until the page says it, the one it said last time;
    /// nil only before it ever did (the system's then).
    private(set) var appearance: Appearance?

    /// Without the page's word (an older web, a script that failed) the cover
    /// goes this long after the page arrived.
    static let coverLimit: Duration = .seconds(4)
    /// How long a chosen tab stays marked when the page does not take the
    /// tap, or is too old to say that it did.
    static let landingLimit: Duration = .milliseconds(350)
    /// How long the remembered start fills in for a page that said it is
    /// ready before it named its controls. An older web never names them.
    static let startLimit: Duration = .seconds(1)
    /// So often within `endWindow` a page whose process ended is loaded
    /// again. A chat that is too much for the phone ends it each time.
    static let endLimit = 3
    static let endWindow: Duration = .seconds(60)

    @ObservationIgnored private let memory: AppearanceMemory
    @ObservationIgnored private let starts: StartMemory
    @ObservationIgnored private let chats: ChatMemory
    @ObservationIgnored private let network = NetworkWatch()
    @ObservationIgnored private let pages: StartPages
    /// The page on its way is the kept one (StartPages), not the server's.
    @ObservationIgnored private var keptPage: StartPage?
    @ObservationIgnored private var opening: URL?
    /// What was asked for last, which "Try again" loads again: the chat a
    /// notification or an ended page process had to bring, not the start.
    private(set) var address: URL
    /// A chat or another page is on its way, not the start: the start's empty
    /// field would stand for a page that never comes.
    var opensElsewhere: Bool { phase == .covered && address != config.home }
    @ObservationIgnored private var loading: Task<Void, Never>?
    /// Counts the loads, so that only the latest one moves the cover.
    @ObservationIgnored private var visit = 0
    @ObservationIgnored private var watching: Task<Void, Never>?
    /// When iOS ended the page's process lately.
    @ObservationIgnored private var ends: [ContinuousClock.Instant] = []
    @ObservationIgnored private var uncovering: Task<Void, Never>?
    @ObservationIgnored private weak var webView: WKWebView?
    @ObservationIgnored private var glide: GlideStop?
    @ObservationIgnored private var chatScroll: ChatScroll?
    @ObservationIgnored private var selectionMenu: SelectionMenu?
    @ObservationIgnored private var keyboard: KeyboardRelay?
    @ObservationIgnored private var keyboardDelivery: Task<Void, Never>?
    @ObservationIgnored private var transparency: TransparencyRelay?
    @ObservationIgnored private var keyboardEdge: KeyboardMotion?
    /// Counts the taps on the bar. The page can still report the view of
    /// an earlier tap while the latest is on its way.
    @ObservationIgnored private var tap = 0
    @ObservationIgnored private var answeredTap = 0
    /// A way in from outside that waits for the page.
    @ObservationIgnored private var entrance: Entrance?

    init(
        config: AppConfig, google: GoogleSignIn, chat: ChatSession = ChatSession(),
        store: any PreferenceStore = Defaults(), widgetCredentials: any OpsCredentialStore, inbox: ShareInbox? = nil,
        pages: StartPageFile = StartPageFile(), notices: Notices = .shared, live: LiveRuns = .shared,
        runs: RunsDisplay = .shared
    ) throws {
        self.config = config
        self.google = google
        self.chat = chat
        memory = AppearanceMemory(store: store)
        starts = StartMemory(store: store)
        chats = ChatMemory(store: store)
        self.inbox = inbox
        self.pages = StartPages(config: config, file: pages)
        self.notices = notices
        self.live = live
        self.runs = runs
        address = config.home
        widgetAccess = WidgetAccess(config: config, credentials: widgetCredentials)
        appearance = memory.remembered
        start = starts.remembered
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
        content.addUserScript(
            WKUserScript(
                source: StartWatch.script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        content.add(StartWatch(relay: relay), contentWorld: .defaultClient, name: StartWatch.name)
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
        chat.attach(page, origin: config.origin)
        #if DEBUG
            page.isInspectable = true
        #endif
        relay.shell = self
    }

    /// The shell for this build. Release builds always show consens.io;
    /// a debug build may be pointed at a local server with
    /// `CONSENS_BASE_URL` (docs/ios-app.md).
    static func launch(chat: ChatSession) -> Shell {
        let clientID = Bundle.main.object(forInfoDictionaryKey: "ConsensGoogleClientID") as? String ?? ""
        let keychainGroup = Bundle.main.object(forInfoDictionaryKey: OpsKeychainGroup.infoKey)
        do {
            return try Shell(
                config: AppConfig.launched(),
                google: GoogleSignIn(clientID: clientID), chat: chat,
                widgetCredentials: KeychainCredentialStore(
                    accessGroup: OpsKeychainGroup.resolve(infoValue: keychainGroup)),
                inbox: ShareInbox(group: Bundle.main.object(forInfoDictionaryKey: ShareInbox.infoKey)))
        } catch {
            fatalError(
                "Config/Info.plist: ConsensBaseURL, ConsensGoogleClientID or ConsensKeychainGroup is not usable: \(error)"
            )
        }
    }

    /// Starts on the chat the app was left in a while ago, else on `/app`, or
    /// on the page a widget's link named when that link launched the app.
    func start(at link: URL? = nil) {
        guard watching == nil else { return }
        watching = Task { [weak self, page] in
            while !Task.isCancelled {
                do {
                    for try await event in page.navigations where event == .committed { self?.committed() }
                    return
                } catch WebPage.NavigationError.webContentProcessTerminated {
                    self?.pageEnded()
                } catch {
                    // A failed navigation keeps the page that was there.
                }
            }
        }
        let left = link == nil ? chats.remembered().flatMap { Entrance.chat($0).address(at: config) } : nil
        let entry = link.flatMap { AppLink.page(for: $0, at: config) } ?? left ?? config.home
        if entry != config.home { forgetStart() }
        open(entry, kept: true)
        network.start(
            onMissing: { [weak self] in self?.networkMissing() }, onReturn: { [weak self] in self?.networkReturned() })
        FilePicker.removeEarlierPicks()
        live.tidy()
        runs.tidy()
    }

    isolated deinit { watching?.cancel() }

    /// "Try again" in the offline view.
    func retry() {
        guard phase.failed, !retrying else { return }
        reconnect()
    }

    private func reconnect() {
        retrying = true
        open(address)
    }

    /// A widget's link while the app runs. Only the links `AppLink` knows
    /// open a page, and only of this origin: `HostPolicy` keeps it in the
    /// shell.
    func follow(_ link: URL) {
        guard let page = AppLink.page(for: link, at: config) else { return }
        forgetStart()
        open(page)
    }

    /// The share extension opened the app, or the app came to the front with
    /// something in the inbox (the extension could not open it, or the page
    /// went away before it had it).
    func lookForShared() {
        if inbox?.holdsSomething() == true { enter(.shared) }
    }

    func cameToFront() {
        // Hours may have passed since the server did not answer.
        if phase.failed, !retrying, !network.offline { reconnect() }
        lookForShared()
        chatSeen()
        live.tidy()
        runs.tidy()
        // After a deploy the page reloads itself once it is left
        // (app-update.js), and finds its new files here already.
        if phase == .ready { pages.refresh(behind: page, unlessRecent: true) }
    }

    private func chatSeen() {
        guard phase == .ready, UIApplication.shared.applicationState != .background,
            let chat = chat.controls?.chat, !chat.isEmpty
        else { return }
        notices.seen(chat)
    }

    /// Siri, Shortcuts, the icon's menu, a notification or a file opened with
    /// the app. What the app can show without the page stands there at once.
    func enter(_ next: Entrance) {
        launchDictation.invalidate()
        Presenter.closeBrowser()
        if phase.failed { retry() }
        switch next {
        case .ask(let question) where chat.ask(question): return
        case .newChat where phase == .covered && start != nil: chat.focusStart(launching: true)
        case .newChat where phase == .covered && address != config.home:
            entrance = next
            go(to: config.home, kept: true)
        case .chat where phase == .covered:
            // The page opens on the chat, instead of on the start first. A
            // page that does not know its account yet drops the address, so
            // it hears of the chat once more.
            entrance = next
            if let address = next.address(at: config) { go(to: address, kept: true) }
        case .tab(let tab) where start != nil || (phase == .ready && navigation?.visible == true):
            Task.immediate { await select(tab) }
        default:
            entrance = next.following(entrance)
            admit()
        }
    }

    private func admit() {
        guard let next = entrance, let detail = next.detail, phase == .ready else { return }
        // The admin page of a widget's link, say. The next page takes it.
        guard navigation != nil else {
            if opening == nil, page.url?.path.hasPrefix(config.home.path) != true { go(to: config.home) }
            return
        }
        entrance = nil
        Task { [weak self, page] in
            let taken =
                try? await page.callJavaScript(
                    "return !window.dispatchEvent(new CustomEvent(name, {cancelable: true, detail}))",
                    arguments: ["name": Entrance.eventName, "detail": detail]) as? Bool
            guard taken != true, let self, let address = next.address(at: config) else { return }
            go(to: address)
        }
    }

    private func go(to url: URL, kept: Bool = false) {
        forgetStart()
        open(url, kept: kept)
    }

    /// SwiftUI's web view, once it stands in the window (ShellView).
    func adopt(_ webView: WKWebView) {
        guard self.webView !== webView else { return }
        self.webView = webView
        let selection = SelectionMenu(shell: self)
        selectionMenu = WebViewTuning.apply(to: webView, selection: selection) ? selection : nil
        if phase == .ready { selectionMenu?.activate() }
        glide = GlideStop(webView.scrollView)
        chatScroll?.stop()
        chatScroll = ChatScroll(webView.scrollView)
        keyboard = KeyboardRelay(
            webView: webView, tell: { [weak self] motion in self?.tell(motion) },
            dismissed: { [weak self] in self?.blurField() })
        transparency = TransparencyRelay { [weak self] state in self?.tell(state) }
    }

    private func requestTimeout(for url: URL) -> TimeInterval {
        #if DEBUG
            // The loopback server deliberately withholds the first reply until
            // XCTest finishes interacting with the launch screen.
            if url.host() == "127.0.0.1", ProcessInfo.processInfo.environment["CONSENS_HELD_RESPONSE"] == "1" {
                return 90
            }
        #endif
        return 15
    }

    /// `kept`: from the page the app holds, if it holds one. Only for a new
    /// document; "Try again" and everything else asks the server.
    private func open(_ url: URL, kept: Bool = false) {
        // The newer load replaces the older one in WebKit. Cancelling the
        // older one's events would stop the page and the newer load with it
        // (a widget's link right after the start), so they are only ignored.
        visit += 1
        let visit = visit
        uncovering?.cancel()
        opening = url
        address = url
        let request = URLRequest(url: url, timeoutInterval: requestTimeout(for: url))
        let held = kept && !network.offline ? pages.page(for: url) : nil
        let answer = held?.response(for: url)
        keptPage = answer == nil ? nil : held
        guard let held, let answer else { return follow(page.load(request), visit: visit) }
        follow(page.load(simulatedRequest: request, response: answer, responseData: held.body), visit: visit)
    }

    private func follow(_ navigation: some AsyncSequence<WebPage.NavigationEvent, any Error>, visit: Int) {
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
        // The load ends with an error for this, which `follow` tells the app.
        // Not here: WebKit is still taking the load down, and would drop the
        // one of a "Try again" that came before that is done.
        return true
    }

    /// The kept page is no use: the server's instead, as without one.
    private func dropKeptPage() {
        guard keptPage != nil else { return }
        pages.forget()
        open(address)
    }

    /// A page that stands stays: something it loads later says so itself.
    func startFileMissing() {
        if phase == .covered { dropKeptPage() }
    }

    /// Without a network the app says so, whether or not it holds a page.
    private func networkMissing() {
        guard phase == .covered, keptPage != nil else { return }
        open(address)
    }

    private func failed(_ failure: Phase) {
        launchDictation.invalidate()
        opening = nil
        uncovering?.cancel()
        retrying = false
        // A working page stays usable even if a later request fails.
        if phase != .ready {
            chat.endEditing()
            forgetStart()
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
            guard !Task.isCancelled, let self else { return }
            // Its files would be here by now.
            if keptPage != nil { dropKeptPage() } else { uncover() }
        }
    }

    private func uncover() {
        uncovering?.cancel()
        guard phase == .covered || retrying else { return }
        retrying = false
        chat.handOffIfNeeded()
        phase = .ready
        keptPage = nil
        pageSpoke()
        guard start != nil else { return }
        Task { [weak self] in
            try? await Task.sleep(for: Self.startLimit)
            self?.leaveStart()
        }
    }

    /// The page's own controls take over from the remembered ones once they
    /// are complete, in one step, and are what the next start will show.
    private func pageSpoke() {
        guard phase == .ready, let navigation, let controls = chat.controls else { return }
        if controls.surface != .start || !controls.model.isEmpty { leaveStart() }
        starts.confirm(controls, navigation)
        admit()
    }

    /// The page gets the last tap that the remembered bar took for it.
    private func leaveStart() {
        guard start != nil else { return }
        start = nil
        guard let landing else { return }
        if landing == navigation?.tab {
            self.landing = nil
        } else {
            Task.immediate { await deliver(landing) }
        }
    }

    /// Another page than the start is coming, or none.
    private func forgetStart() {
        start = nil
        landing = nil
    }

    /// Back online while the offline view shows: it tries by itself.
    private func networkReturned() {
        guard phase.failed, !retrying else { return }
        reconnect()
    }

    private func committed() {
        chatScroll?.stop()
        // A reload may land on a page that doesn't use the tab bar.
        navigation = nil
        // The remembered bar takes taps for the page to come.
        if start == nil { landing = nil }
        launchDictation.documentCommitted()
        chat.committed()
        // Also after a sign-in that loaded the page anew.
        if entrance == nil, inbox?.holdsSomething() == true { entrance = .shared }
    }

    /// iOS ends a web content process under memory pressure, mostly while
    /// the app is in the background; the page is blank afterwards. The cover
    /// stands over it until the page has painted again.
    private func pageEnded() {
        chatScroll?.stop()
        guard !phase.failed || retrying else { return }
        let now = ContinuousClock.now
        ends = ends.filter { now - $0 < Self.endWindow } + [now]
        forgetStart()
        if phase == .ready { phase = .covered }
        // A second end may be the kept page's own doing.
        guard ends.count > Self.endLimit else { return open(returning, kept: ends.count == 1) }
        // "Try again" opens the start, not what ended the page each time.
        ends = []
        chats.leave(nil)
        visit += 1
        address = config.home
        if case .chat = entrance { entrance = nil }
        failed(.unavailable)
    }

    /// The page as it stood, with its chat: `/app` alone would open the start.
    /// The words in its field come back with it (composer-drafts.js). WebKit
    /// forgets the address with the process, and a page that ended before it
    /// said what it shows is the one the app opened.
    private var returning: URL {
        guard let controls = chat.controls else { return page.url ?? address }
        let url = page.url ?? config.home
        guard url.path == config.home.path, let chat = controls.chat, ChatID.isValid(chat) else { return url }
        return Entrance.chat(chat).address(at: config) ?? url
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

    /// For the page's own glass (native-bridge.js).
    private func tell(_ state: Transparency) {
        Task { [page] in
            _ = try? await page.callJavaScript(
                "window.dispatchEvent(new CustomEvent(name, { detail }))",
                arguments: ["name": Transparency.eventName, "detail": state.detail])
        }
    }

    /// For the places of the files in the field (native-bridge.js).
    private func tell(_ picked: PickedNames) {
        Task { [page] in
            _ = try? await page.callJavaScript(
                "window.dispatchEvent(new CustomEvent(name, { detail }))",
                arguments: ["name": PickedNames.eventName, "detail": picked.detail])
        }
    }

    /// VoiceOver can read ahead of the visible window. The page has to
    /// keep those answers in the accessibility tree while reading.
    func keepAnswersForReading(_ enabled: Bool) async {
        _ = try? await page.callJavaScript(
            "if (location.origin === new URL(origin).origin) window.App?.followup?.keepForReading?.(keep)",
            arguments: ["origin": config.origin.absoluteString, "keep": enabled])
    }

    /// The field lets go once the keyboard was pulled away, so the page
    /// looks as it does without one.
    private func blurField() {
        Task { [page] in _ = try? await page.callJavaScript("document.activeElement?.blur?.()") }
    }

    /// Everything up to the first wait happens within the tap: the mark,
    /// and the keyboard do not depend on how busy the page is, or on whether
    /// it is there yet.
    func select(_ tab: AppNavigation.Tab) async {
        launchDictation.invalidate()
        // The page can answer by itself now, even if it has not named its
        // controls. Before that `leaveStart` hands it the last tap.
        if phase == .ready, navigation != nil { leaveStart() }
        let launching = start != nil
        guard launching || phase == .ready, let shown = start?.navigation ?? navigation, shown.visible else { return }
        let marked = landing ?? shown.tab
        tap += 1
        if tab != marked {
            landing = tab
        } else if tab == .chat {
            if launching || chat.controls?.visible == true {
                chat.focusStart(launching: launching)
            } else {
                // A tap on the bar can be the first interaction after launch. A
                // focused HTML field alone then has no responder for its keyboard.
                webView?.becomeFirstResponder()
            }
        }
        if !launching { await deliver(tab) }
    }

    private func deliver(_ tab: AppNavigation.Tab) async {
        let tap = tap
        if tab != .chat, chat.controls?.visible == true { await chat.finishEditing() }
        // A tap back to Chat can overtake a draft waiting for WebKit.
        guard self.tap == tap else { return }
        guard phase == .ready, navigation?.visible == true else {
            landing = nil
            return
        }
        // A modal can open between touch-down and delivery. The page checks
        // again, and cancels the event when it takes the tap.
        let taken =
            try? await page.callJavaScript(
                "return !window.dispatchEvent(new CustomEvent(name, {cancelable: true, detail: {tab}}))",
                arguments: ["name": AppNavigation.eventName, "tab": tab.rawValue]) as? Bool
        guard self.tap == tap else { return }
        answeredTap = tap
        if landing == navigation?.tab { landing = nil }
        // A page that takes the tap says where it went, if need be only once
        // its scripts stand. The mark waits for that however long it takes.
        guard landing != nil, taken != true else { return }
        try? await Task.sleep(for: Self.landingLimit)
        if self.tap == tap { landing = nil }
    }

    private var canRecordAtLaunch: Bool {
        phase == .ready && page.url == config.home && !chat.interacted && chat.draft.isEmpty
            && UIApplication.shared.applicationState == .active
            && AVAudioApplication.shared.recordPermission == .granted
    }

    func leftForeground() {
        chatScroll?.stop()
        chat.forgetMicrophoneTap()
        launchDictation.invalidate()
        guard phase == .ready else { return }
        // Nothing said yet: the page is still on its way to the chat.
        if let controls = chat.controls {
            chats.leave(page.url?.path == config.home.path ? controls.chat : nil)
        }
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

    private func handle(_ request: SharedItemsRequest) async -> BridgeReply {
        guard let inbox else { return .shared(nil) }
        // Photos are decoded and files read as base64: not on the main thread.
        return await Task.detached {
            switch request {
            case .take: return .shared(inbox.next())
            case .done(let id): inbox.remove(id)
            case .clear: inbox.clear()
            }
            return .done()
        }.value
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
        case .signInWithApple:
            switch await AppleLogin.grant() {
            case .success(let grant): return .signedIn(grant)
            case .failure(let failure): return .refused(failure)
            }
        case .signInWithGoogle:
            switch await GoogleLogin.idToken(google) {
            case .success(let token): return .signedIn(idToken: token)
            case .failure(let failure): return .refused(failure)
            }
        case .webSignIn(let url):
            do throws(WebSignIn.Failure) {
                return .signedIn(callback: try await WebSignIn.callback(from: url, scheme: Bridge.signInScheme))
            } catch {
                if case .cancelled = error { return .refused(.cancelled) }
                return .refused(.failed)
            }
        // The app does not vibrate. Pages that still ask are answered.
        case .haptic:
            return .done()
        case .navigation(let state):
            navigation = state
            if state.tab != .chat {
                chatScroll?.stop()
                endFind()
            }
            if answeredTap == tap || state.tab == landing { landing = nil }
            pageSpoke()
            return .done()
        case .chatScroll(let request):
            guard let chatScroll, chat.controls?.channel == request.channel else { return .done(completed: false) }
            guard let top = request.top else {
                chatScroll.stop()
                return .done(completed: true)
            }
            guard phase == .ready, chat.controls?.surface == .thread, showsChat,
                UIApplication.shared.applicationState == .active
            else { return .done(completed: false) }
            return .done(completed: chatScroll.move(to: top, sending: request.action == .send))
        case .chatControls(let state):
            // The first keystroke can precede both WebKit and the page's
            // keyboard listener. Replay only the current edge, without motion.
            if chat.controls == nil, let edge = keyboardEdge, edge.height > 0 {
                tell(KeyboardMotion(height: edge.height, duration: 0, curve: edge.curve))
            }
            let another = chat.controls?.chat != state.chat
            if another || state.surface != .thread { endFind() }
            if state.surface != .thread || chat.controls?.channel != state.channel
                || (another && chat.controls?.chat != nil)
            {
                chatScroll?.stop()
            }
            chat.accept(state)
            if state.surface == .covered { glide?.stop() }
            if another { chatSeen() }
            pageSpoke()
            return .done(completed: true)
        case .share(let content):
            guard let completed = await Presenter.share(content) else { return .refused(.failed) }
            return .done(completed: completed)
        case .ready:
            transparency?.report()
            if let keptPage {
                let current = visit
                let usable = await StartPages.canShow(keptPage, in: page)
                guard current == visit else { return .done() }
                guard usable else {
                    dropKeptPage()
                    return .done()
                }
            }
            uncover()
            // Also after the page loaded itself anew, in another language say.
            pages.refresh(behind: page)
            selectionMenu?.activate()
            return .done()
        case .find:
            guard phase == .ready, let find = webView?.findInteraction else { return .refused(.failed) }
            chat.endEditing()
            find.presentFindNavigator(showingReplace: false)
            return .done()
        case .pickFiles(let request):
            return await FilePicker.pick(request) { [weak self] in self?.tell($0) }
        case .sharedItems(let request):
            return await handle(request)
        case .push(let request):
            return await notices.handle(request)
        case .liveActivity(let request):
            return await live.handle(request)
        case .liveRuns(let request):
            return await runs.handle(request)
        case .widgetAccess(let request):
            // BridgeHandler answers only consens' own top frame: no other
            // site can hand the widget a token or learn which one it holds.
            let (reply, changed) = widgetAccess.handle(request)
            if changed { WidgetCenter.shared.reloadAllTimelines() }
            return reply
        }
    }

    /// Its marks lie over the page and would stay on the next one.
    private func endFind() {
        guard let find = webView?.findInteraction, find.isFindNavigatorVisible else { return }
        find.dismissFindNavigator()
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

extension AppConfig {
    /// The server this launch talks to.
    static func launched() throws(Problem) -> AppConfig {
        let info = Bundle.main.object(forInfoDictionaryKey: "ConsensBaseURL") as? String
        #if DEBUG
            let override = ProcessInfo.processInfo.environment["CONSENS_BASE_URL"]
        #else
            let override: String? = nil
        #endif
        return try resolve(infoValue: info, override: override)
    }
}
