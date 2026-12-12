import ConsensKit
import Foundation
import WebKit

/// Decides each navigation by `HostPolicy`: consens stays, the rest of the
/// web opens in a Safari sheet, mail and phone links go to their apps.
struct Router: WebPage.NavigationDeciding {
    let policy: HostPolicy
    let relay: ShellRelay

    func decidePolicy(for response: WebPage.NavigationResponse) async -> WKNavigationResponsePolicy {
        relay.shell?.rejectLaunchResponse(response.response) == true ? .cancel : .allow
    }

    func decidePolicy(
        for action: WebPage.NavigationAction, preferences: inout WebPage.NavigationPreferences
    ) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        // Files reach the person through the bridge (App.saveFile), never
        // as a download of the page.
        if action.shouldPerformDownload { return .cancel }
        let frame = action.target
        switch policy.target(for: url, mainFrame: frame?.isMainFrame ?? true, newWindow: frame == nil) {
        case .shell:
            return .allow
        case .browser:
            relay.shell?.browse(url)
            return .cancel
        case .system:
            await relay.shell?.handOff(url)
            return .cancel
        case .blocked:
            return .cancel
        }
    }
}
