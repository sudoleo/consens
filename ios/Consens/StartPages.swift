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
            let kept = self?.file.load()
            if let kept, kept.language != shown["language"] { self?.file.remove() }
            let next = await Self.next(config: config, page: page, shown: shown, kept: kept)
            guard !Task.isCancelled, let self else { return }
            refreshing = nil
            if let next { file.save(next) }
        }
    }

    private static func next(
        config: AppConfig, page: WebPage, shown: [String: String], kept: StartPage?
    ) async -> StartPage? {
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
        if kept?.home == next.home, kept?.build == next.build, kept?.bundles == next.bundles { return next }
        // Even the first visit may end before later.js warms the groups.
        let files = next.build == shown["build"] ? next.bundles : next.assets + next.bundles
        return await holds(files, page: page) ? next : nil
    }

    private static func holds(_ assets: [String], page: WebPage) async -> Bool {
        (try? await page.callJavaScript(fetchScript, arguments: ["assets": assets], contentWorld: .defaultClient)
            as? Bool) == true
    }

    /// WebKit may have evicted just one group. Never ask the server for
    /// yesterday's files on the way to the first tap.
    static func canShow(_ kept: StartPage, in page: WebPage) async -> Bool {
        let script = """
            const choice = document.getElementById("languageSelect")?.value;
            const cookie = document.cookie.match(/(?:^|; )consens_lang=([a-z]{2})(?:;|$)/)?.[1] || "auto";
            if (choice && choice !== cookie) return false;
            const options = {mode: "same-origin", cache: "only-if-cached"};
            return (await Promise.all(files.map(async url => (await fetch(url, options)).ok))).every(Boolean);
            """
        return
            (try? await page.callJavaScript(script, arguments: ["files": kept.bundles], contentWorld: .defaultClient)
            as? Bool) == true
    }

    private static let shownScript = """
        return {
            build: document.getElementById("appBootstrapConfig")?.dataset.appBuild || "",
            language: document.documentElement.lang,
            cookie: document.cookie.match(/(?:^|; )consens_lang=([a-z]{2})(?:;|$)/)?.[1] || "",
        };
        """

    /// Bound the number in flight even on a first visit with an empty cache.
    private static let fetchScript = """
        const pending = [...new Set(assets)];
        async function warm() {
            while (pending.length) {
                const response = await fetch(pending.shift(), {priority: "low"});
                if (!response.ok) { pending.length = 0; return false; }
                await response.blob();
            }
            return true;
        }
        return (await Promise.all(Array.from({length: 4}, warm))).every(Boolean);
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
