import ConsensKit
import SwiftUI
import UIKit

/// "consens" in the share sheet of another app. It keeps what was shared for
/// the app and opens it; there is nothing to fill in here and nothing is
/// sent (docs/ios-app.md, "Aus anderen Apps teilen").
final class ShareViewController: UIViewController {
    private let progress = ShareProgress()
    private var work: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        let card = UIHostingController(rootView: ShareCard(progress: progress) { [weak self] in self?.close() })
        addChild(card)
        card.view.frame = view.bounds
        card.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(card.view)
        card.didMove(toParent: self)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard work == nil else { return }
        work = Task { await handOver() }
    }

    private func handOver() async {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        guard let inbox = ShareInbox(group: Bundle.main.object(forInfoDictionaryKey: ShareInbox.infoKey)),
            (try? await ShareHandover.leave(items, in: inbox)) == true
        else {
            progress.state = .failed
            return
        }
        guard !Task.isCancelled else { return inbox.clear() }
        // iOS may refuse to open the app from here. It then finds the things
        // by itself the next time it comes to the front.
        if await openApp() { finish() } else { progress.state = .waiting }
    }

    /// An extension has no word for opening its app. The application that
    /// hosts it stands at the end of the responder chain.
    private func openApp() async -> Bool {
        guard let url = ShareLink.url(extensionBundle: Bundle.main.bundleIdentifier ?? "") else { return false }
        var responder: UIResponder? = self
        while let current = responder {
            if let application = current as? UIApplication { return await application.open(url) }
            responder = current.next
        }
        return false
    }

    private func close() {
        work?.cancel()
        finish()
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}

@Observable
final class ShareProgress {
    enum State { case copying, waiting, failed }
    var state = State.copying
}

/// Copying takes a moment for a link and a few seconds for large files: only
/// then does it say what it does.
struct ShareCard: View {
    let progress: ShareProgress
    let close: () -> Void
    @State private var late = false

    var body: some View {
        VStack(spacing: 20) {
            switch progress.state {
            case .copying:
                ProgressView().opacity(late ? 1 : 0)
                Text("Adding to consens …").opacity(late ? 1 : 0)
                Button("Cancel", action: close).opacity(late ? 1 : 0)
            case .waiting:
                Text("Open consens to go on. What you shared is waiting there.")
                Button("OK", action: close)
            case .failed:
                Text("This couldn’t be added to consens.")
                Button("OK", action: close)
            }
        }
        .font(.body)
        .multilineTextAlignment(.center)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task {
            try? await Task.sleep(for: .milliseconds(600))
            late = true
        }
    }
}
