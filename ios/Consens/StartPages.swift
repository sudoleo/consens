import ConsensKit
import Foundation
import WebKit

/// The page the next start begins with, kept fresh behind the one on screen.
/// The new document takes the place of the old one only once WebKit holds
/// all its files: after a deploy the old page starts at once instead.
final class StartPages {
    private let config: AppConfig
    private let file: StartPageFile
    private var refreshing: Task<Void, Never>?
    private var askedAt: ContinuousClock.Instant?

    /// Coming back to the app asks no more often than this.
    static let gap: Duration = .seconds(10 * 60)

    init(config: AppConfig, file: StartPageFile) {
        self.config = config
        self.file = file
    }

    /// The document for an address of the start, or nil: then the server
    /// is asked.
    func page(for url: URL) -> StartPage? {
        guard url.path == config.home.path, url.query() == nil, let page = file.load(),
            page.stands(at: config.home, languages: Locale.preferredLanguages)
        else { return nil }
        return page
    }

    func forget() {
        refreshing?.cancel()
        refreshing = nil
        askedAt = nil
        file.remove()
    }

    func refresh(behind page: WebPage, unlessRecent: Bool = false) {
        if unlessRecent, let askedAt, ContinuousClock.now - askedAt < Self.gap { return }
        guard refreshing == nil, page.url?.path == config.home.path else { return }
        askedAt = .now
        refreshing = Task { [weak self, config] in
            // A page from before says no build: nothing here is for it.
            guard let shown = try? await page.callJavaScript(Self.shownScript) as? [String: String],
                shown["build"]?.isEmpty == false, !Task.isCancelled
            else {
                self?.refreshing = nil
                return
            }
            if let self, let kept = file.load(), kept.language != shown["language"] { file.remove() }
            let next = await Self.next(config: config, page: page, shown: shown)
            guard !Task.isCancelled, let self else { return }
            refreshing = nil
            if let next { file.save(next) }
        }
    }

    private static func next(config: AppConfig, page: WebPage, shown: [String: String]) async -> StartPage? {
        var request = URLRequest(url: config.home, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.setValue("text/html", forHTTPHeaderField: "Accept")
        request.setValue("ConsensApp/\(Bundle.main.marketingVersion)", forHTTPHeaderField: "User-Agent")
        if let language = shown["cookie"], !language.isEmpty {
            request.setValue("consens_lang=\(language)", forHTTPHeaderField: "Cookie")
        }
        let languages = Locale.preferredLanguages
        let session = URLSession(
            configuration: {
                let configuration = URLSessionConfiguration.ephemeral
                configuration.httpShouldSetCookies = false
                return configuration
            }())
        defer { session.finishTasksAndInvalidate() }
        guard let (body, response) = try? await session.data(for: request),
            let next = StartPage(body: body, response: response, home: config.home, languages: languages),
            next.language == shown["language"],
            // Whoever changed the language meanwhile gets that one.
            let after = try? await page.callJavaScript(shownScript) as? [String: String], after == shown
        else { return nil }
        if next.build == shown["build"] { return next }
        return await holds(next.assets, page: page) ? next : nil
    }

    private static func holds(_ assets: [String], page: WebPage) async -> Bool {
        (try? await page.callJavaScript(fetchScript, arguments: ["assets": assets], contentWorld: .defaultClient)
            as? Bool) == true
    }

    private static let shownScript = """
        return {
            build: document.getElementById("appBootstrapConfig")?.dataset.appBuild || "",
            language: document.documentElement.lang,
            cookie: document.cookie.match(/(?:^|; )consens_lang=([a-z]{2})(?:;|$)/)?.[1] || "",
        };
        """

    /// One after the other, behind whatever the page itself asks for.
    private static let fetchScript = """
        for (const url of assets) {
            const response = await fetch(url, {priority: "low"});
            if (!response.ok) return false;
            await response.blob();
        }
        return true;
        """
}

/// Tells when a file the page starts with did not come: a kept page may be
/// older than what WebKit still holds and the server still has.
final class StartWatch: NSObject, WKScriptMessageHandler {
    static let name = "startFile"
    /// A kept page asks the server for nothing until its scripts run. The way
    /// there is opened meanwhile, as WebKit does by itself for a loaded page.
    static let script = """
        const way = document.createElement("link");
        way.rel = "preconnect";
        way.href = location.origin;
        document.documentElement?.append(way);
        addEventListener("error", event => {
            const node = event.target;
            const url = node instanceof HTMLScriptElement ? node.src
                : node instanceof HTMLLinkElement && node.rel === "stylesheet" ? node.href : "";
            if (url.startsWith(location.origin + "/")) webkit.messageHandlers.startFile.postMessage(url);
        }, true);
        """
    private let relay: ShellRelay

    init(relay: ShellRelay) {
        self.relay = relay
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        relay.shell?.startFileMissing()
    }
}
