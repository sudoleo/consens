import ConsensKit
import Foundation
import WebKit

/// Receives what static/js/native-bridge.js posts, checks it with
/// ConsensKit and answers with a `BridgeReply` as a plain object.
final class BridgeHandler: NSObject, WKScriptMessageHandlerWithReply {
    private let relay: ShellRelay
    private let policy: HostPolicy

    init(relay: ShellRelay, policy: HostPolicy) {
        self.relay = relay
        self.policy = policy
    }

    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        let request = decode(message)
        // Haptics and the first ready frame are time-sensitive. Start in
        // this callback and yield only for commands that actually wait.
        Task.immediate {
            let reply: BridgeReply
            switch request {
            case .success(let command):
                reply = await relay.shell?.perform(command) ?? .refused(.failed)
            case .failure(let failure):
                reply = .refused(failure)
            }
            replyHandler(reply.webObject, nil)
        }
    }

    private func decode(_ message: WKScriptMessage) -> Result<BridgeCommand, BridgeFailure> {
        let origin = message.frameInfo.securityOrigin
        // Only consens' own top frame may ask; a page it frames may not.
        guard message.frameInfo.isMainFrame,
            policy.isOwnOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
        else { return .failure(.forbidden) }
        guard JSONSerialization.isValidJSONObject(message.body),
            let json = try? JSONSerialization.data(withJSONObject: message.body)
        else { return .failure(.invalid) }
        return BridgeRequest.decode(json)
    }
}
