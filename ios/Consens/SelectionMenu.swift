import UIKit
import WebKit

/// A selection stays in the document. UIKit only needs localized titles
/// and a one-use key, even when the selection is in the full-screen reader.
final class SelectionMenu {
    private weak var shell: Shell?

    init(shell: Shell) {
        self.shell = shell
    }

    /// UIKit can leave just the handles on screen until the next tap.
    /// Claim the document before the web toolbar's selection timer fires,
    /// even if the answer scripts are still loading.
    func activate() {
        guard let shell, shell.page.url?.path == "/app" else { return }
        Task { [page = shell.page, origin = shell.config.origin.absoluteString] in
            _ = try? await page.callJavaScript(
                """
                if (location.origin === new URL(origin).origin && location.pathname === "/app")
                    document.documentElement.classList.add("native-selection-menu")
                """,
                arguments: ["origin": origin], contentWorld: .defaultClient)
        }
    }

    func group() -> UIMenu {
        let actions = UIDeferredMenuElement.uncached { [weak self] complete in
            Task { @MainActor in
                complete(await self?.items() ?? [])
            }
        }
        return UIMenu(options: .displayInline, children: [actions])
    }

    private func items() async -> [UIMenuElement] {
        guard let shell, shell.phase == .ready, shell.page.url?.path == "/app" else { return [] }
        let key = UUID().uuidString
        let result = try? await shell.page.callJavaScript(
            """
            if (location.origin === new URL(origin).origin && location.pathname === "/app")
                return window.App?.selectionMenu?.open?.(key, {list: true})
            """,
            arguments: ["origin": shell.config.origin.absoluteString, "key": key])
        guard let rows = result as? [[String: String]], rows.count <= 8, shell.phase == .ready else { return [] }
        return rows.compactMap { row -> UIAction? in
            guard let action = row["action"], let title = row["title"], !title.isEmpty, title.utf8.count <= 100 else {
                return nil
            }
            return UIAction(title: title, image: row["symbol"].flatMap { UIImage(systemName: $0) }) { [weak self] _ in
                Task { @MainActor in
                    await self?.choose(action, key: key)
                }
            }
        }
    }

    private func choose(_ action: String, key: String) async {
        guard let shell, shell.phase == .ready else { return }
        _ = try? await shell.page.callJavaScript(
            """
            if (location.origin === new URL(origin).origin && location.pathname === "/app")
                window.App?.selectionMenu?.choose?.(key, action)
            """,
            arguments: ["origin": shell.config.origin.absoluteString, "key": key, "action": action])
    }
}
