import Foundation

/// Where a navigation goes: consens stays in the shell, the rest of the web
/// opens in a browser, and mail or phone links go to their apps.
public enum NavigationTarget: Equatable, Sendable {
    /// Load it in the shell.
    case shell
    /// Show it in a Safari sheet over the shell.
    case browser
    /// Hand it to iOS (Mail, Phone, Messages).
    case system
    /// Neither: a download address or a scheme nothing here handles.
    case blocked
}

public struct HostPolicy: Equatable, Sendable {
    public let config: AppConfig

    public init(config: AppConfig) {
        self.config = config
    }

    /// The target of a navigation. Frames inside the page (a page the agent
    /// shared, a preview) stay where the page's own rules put them: only the
    /// top frame decides between shell and browser. The shell has one
    /// window, so what asks for a new one (`target="_blank"`,
    /// `window.open`) opens in a browser, consens' own pages included.
    public func target(for url: URL, mainFrame: Bool, newWindow: Bool = false) -> NavigationTarget {
        let scheme = url.scheme?.lowercased() ?? ""
        switch scheme {
        case "http", "https":
            if newWindow { return .browser }
            if !mainFrame || sameOrigin(url) { return .shell }
            return .browser
        case "about":
            if newWindow { return .blocked }
            return mainFrame && url.absoluteString != "about:blank" ? .blocked : .shell
        case "blob", "data":
            // A file reaches the person through the bridge's save-file,
            // never as a page in the shell.
            return mainFrame || newWindow ? .blocked : .shell
        case "mailto", "tel", "sms", "facetime":
            return mainFrame || newWindow ? .system : .blocked
        default:
            return .blocked
        }
    }

    /// Whether a frame's security origin is consens itself. WebKit reports
    /// a scheme's default port as 0.
    public func isOwnOrigin(scheme: String, host: String, port: Int) -> Bool {
        let origin = config.origin
        guard scheme.lowercased() == origin.scheme, host.lowercased() == origin.host else { return false }
        let expected = self.port(of: origin)
        return port == expected || (port == 0 && expected == defaultPort(of: origin))
    }

    func sameOrigin(_ url: URL) -> Bool {
        let origin = config.origin
        return url.scheme?.lowercased() == origin.scheme && url.host?.lowercased() == origin.host
            && port(of: url) == port(of: origin)
    }

    private func port(of url: URL) -> Int? {
        url.port ?? defaultPort(of: url)
    }

    private func defaultPort(of url: URL) -> Int? {
        switch url.scheme?.lowercased() {
        case "https": 443
        case "http": 80
        default: nil
        }
    }
}
