import Foundation

/// The app's side of `widget-access`: the admin page connects the widget,
/// asks whether it is connected, or ends it. The shell's origin is the one
/// the token was meant for, so it is stored with it. The widget's figures
/// are out of the app's reach; without the token the widget drops them
/// itself (`OpsLoader`).
public struct WidgetAccess: Sendable {
    let config: AppConfig
    let credentials: any OpsCredentialStore

    public init(config: AppConfig, credentials: any OpsCredentialStore) {
        self.config = config
        self.credentials = credentials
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
                try credentials.delete()
                return (.widgetAccess(tokenId: nil), true)
            }
        } catch {
            return (.refused(.failed), request != .status)
        }
    }
}
