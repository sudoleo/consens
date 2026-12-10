import ConsensKit
import Foundation
import Observation
import UIKit
import WebKit

/// The one page the app shows, and what the app does for it.
@Observable
final class Shell {
    enum Phase: Equatable {
        case loading
        case ready
        case offline
    }

    let config: AppConfig
    let google: GoogleSignIn
    let page: WebPage
    private(set) var phase: Phase = .loading
    /// The page's theme once it has said it; until then the system's.
    private(set) var appearance: Appearance?

    @ObservationIgnored private var loading: Task<Void, Never>?
    @ObservationIgnored private var watching: Task<Void, Never>?

    init(config: AppConfig, google: GoogleSignIn) throws {
        self.config = config
        self.google = google
        let relay = ShellRelay()
        let policy = HostPolicy(config: config)
        let content = WKUserContentController()
        content.addUserScript(
            WKUserScript(
                source: try BridgeManifest.current.injectionScript(), injectionTime: .atDocumentStart,
                forMainFrameOnly: true, in: .page))
        content.addScriptMessageHandler(
            BridgeHandler(relay: relay, policy: policy), contentWorld: .page, name: Bridge.handlerName)
        var configuration = WebPage.Configuration()
        configuration.userContentController = content
        // Server logs tell the app from Safari by this; nothing stores it.
        configuration.applicationNameForUserAgent = "ConsensApp/\(Bundle.main.marketingVersion)"
        page = WebPage(
            configuration: configuration, navigationDecider: Router(policy: policy, relay: relay),
            dialogPresenter: Dialogs())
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
        do {
            return try Shell(
                config: AppConfig.resolve(infoValue: info, override: override),
                google: GoogleSignIn(clientID: clientID))
        } catch {
            fatalError("Config/Info.plist: ConsensBaseURL or ConsensGoogleClientID is not usable: \(error)")
        }
    }

    func start() {
        guard watching == nil else { return }
        FilePicker.removeEarlierPicks()
        watching = Task { [weak self] in await self?.reloadAfterCrashes() }
        open(config.home)
    }

    func retry() {
        open(config.home)
    }

    private func open(_ url: URL) {
        loading?.cancel()
        if phase != .ready { phase = .loading }
        loading = Task { [weak self, page] in
            do {
                for try await event in page.load(url) where event == .committed {
                    self?.phase = .ready
                }
            } catch {
                // A page that is already there stays; only a first load that
                // never arrived shows the offline view.
                guard let self, !Task.isCancelled, self.phase != .ready else { return }
                self.phase = .offline
            }
        }
    }

    /// iOS ends a web content process under memory pressure, mostly while
    /// the app is in the background; the page is blank afterwards.
    private func reloadAfterCrashes() async {
        while !Task.isCancelled {
            do {
                for try await _ in page.navigations {}
                return
            } catch WebPage.NavigationError.webContentProcessTerminated {
                open(page.url ?? config.home)
            } catch {
                // A failed navigation keeps the page that was there.
            }
        }
    }

    func perform(_ command: BridgeCommand) async -> BridgeReply {
        switch command {
        case .appearance(let scheme):
            appearance = scheme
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
