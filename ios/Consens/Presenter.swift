import ConsensKit
import SafariServices
import UIKit

/// Shows UIKit's own sheets over the shell: the share sheet, Safari and
/// alerts. They are presented from the frontmost controller, so a sheet the
/// page opens while another is up lands on top of it.
enum Presenter {
    /// Writes the file to a folder of its own and offers it in the share
    /// sheet ("Save to Files", AirDrop, Mail, ...). True if the person
    /// went through with it. The folder is gone once the sheet closes.
    static func share(_ file: SharedFile) async throws -> Bool {
        let folder = FileManager.default.temporaryDirectory
            .appending(path: "share/\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appending(path: file.fileName, directoryHint: .notDirectory)
        try file.data.write(to: url, options: [.atomic, .completeFileProtection])
        guard let host = frontmost() else { throw PresenterError.noWindow }
        return await withCheckedContinuation { continuation in
            let once = Once(continuation)
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.completionWithItemsHandler = { _, completed, _, _ in once.resume(completed) }
            host.present(sheet, animated: true)
        }
    }

    static func browse(_ url: URL) {
        let safari = SFSafariViewController(url: url)
        safari.dismissButtonStyle = .close
        frontmost()?.present(safari, animated: true)
    }

    /// An alert with OK, and `cancel` if given; with `field`, a text field
    /// holding it. Returns the field's text (empty without one), or nil if
    /// the person cancelled.
    static func ask(_ message: String, cancel: String?, field: String? = nil) async -> String? {
        guard let host = frontmost() else { return nil }
        return await withCheckedContinuation { continuation in
            let once = Once(continuation)
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            if let field {
                alert.addTextField { $0.text = field }
            }
            if let cancel {
                alert.addAction(UIAlertAction(title: cancel, style: .cancel) { _ in once.resume(nil) })
            }
            alert.addAction(
                UIAlertAction(title: String(localized: "OK"), style: .default) { [weak alert] _ in
                    once.resume(alert?.textFields?.first?.text ?? "")
                })
            host.present(alert, animated: true)
        }
    }

    static func frontmost() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        var controller = scene?.keyWindow?.rootViewController
        while let presented = controller?.presentedViewController, !presented.isBeingDismissed {
            controller = presented
        }
        return controller
    }
}

enum PresenterError: Error {
    case noWindow
}

/// UIKit may report a sheet's end more than once; a continuation resumes once.
final class Once<Value: Sendable> {
    private var continuation: CheckedContinuation<Value, Never>?

    init(_ continuation: CheckedContinuation<Value, Never>) {
        self.continuation = continuation
    }

    func resume(_ value: Value) {
        continuation?.resume(returning: value)
        continuation = nil
    }
}
