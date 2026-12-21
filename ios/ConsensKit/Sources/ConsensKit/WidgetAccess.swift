import Foundation

/// The app's side of `widget-access`: the admin page connects the widget,
/// asks whether it is connected, or ends it. The shell's origin is the one
/// the token was meant for, so it is stored with it.
public struct WidgetAccess: Sendable {
    let config: AppConfig
    let credentials: any OpsCredentialStore
    let cache: (any OpsSnapshotCache)?

    public init(config: AppConfig, credentials: any OpsCredentialStore, cache: (any OpsSnapshotCache)?) {
        self.config = config
        self.credentials = credentials
        self.cache = cache
    }

    /// The reply for the page, and whether the widget has to load again.
    public func handle(_ request: WidgetAccessRequest) -> (reply: BridgeReply, changed: Bool) {
        do {
            switch request {
            case .status:
                // A token for another server (a debug run against a local
                // one) is no connection to this page's.
                let stored = try credentials.load()
                return (.widgetAccess(tokenId: stored?.config == config ? stored?.token.id : nil), false)
            case .connect(let token):
                try credentials.save(OpsCredential(config: config, token: token))
                return (.widgetAccess(tokenId: token.id), true)
            case .disconnect:
                // Whatever is cleared stays cleared, even when one half fails.
                let removed = Result { try credentials.delete() }
                let forgotten = Result { try cache?.delete() }
                try removed.get()
                try forgotten.get()
                return (.widgetAccess(tokenId: nil), true)
            }
        } catch {
            return (.refused(.failed), request != .status)
        }
    }
}
