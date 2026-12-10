import ConsensKit
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// What `<input type="file">` opens: the choice Safari offers, then the
/// photo library, the camera or Files. WebKit tells the app neither the
/// input's `accept` nor its `capture`, so any file may be picked here and
/// the page turns away what it cannot use (attachments.js). Photos come as
/// JPEG or PNG, which every page takes, never as HEIC.
enum FilePicker {
    /// The files picked, as copies the page may read; empty if the person
    /// cancelled.
    static func pick(multiple: Bool) async -> [URL] {
        switch await source() {
        case .library: await library(multiple: multiple)
        case .camera: await camera()
        case .files: await files(multiple: multiple)
        case nil: []
        }
    }

    /// Picked files stay until the next launch: the page may read one
    /// long after the picker closed, when the message is sent.
    static func removeEarlierPicks() {
        try? FileManager.default.removeItem(at: picks)
    }

    private enum Source {
        case library
        case camera
        case files
    }

    private static let picks = FileManager.default.temporaryDirectory.appending(
        path: "picks", directoryHint: .isDirectory)

    private static func source() async -> Source? {
        guard let host = Presenter.frontmost() else { return nil }
        return await withCheckedContinuation { continuation in
            let once = Once(continuation)
            let sheet = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
            @MainActor func offer(_ title: String, _ source: Source?, style: UIAlertAction.Style = .default) {
                sheet.addAction(UIAlertAction(title: title, style: style) { _ in once.resume(source) })
            }
            offer(String(localized: "Photo Library"), .library)
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                offer(String(localized: "Take Photo"), .camera)
            }
            offer(String(localized: "Choose File"), .files)
            offer(String(localized: "Cancel"), nil, style: .cancel)
            host.present(sheet, animated: true)
        }
    }

    // MARK: Photo library

    private static func library(multiple: Bool) async -> [URL] {
        guard let host = Presenter.frontmost() else { return [] }
        var configuration = PHPickerConfiguration()
        configuration.filter = .images
        configuration.selectionLimit = multiple ? 0 : 1
        configuration.preferredAssetRepresentationMode = .compatible
        let providers = await withCheckedContinuation { continuation in
            let picker = PHPickerViewController(configuration: configuration)
            let delegate = LibraryDelegate(Once(continuation))
            picker.delegate = delegate
            // The picker holds its delegate weakly.
            objc_setAssociatedObject(picker, &LibraryDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
            host.present(picker, animated: true)
        }
        let folder = newFolder()
        var urls: [URL] = []
        for (index, provider) in providers.enumerated() {
            if let url = await copy(provider, into: folder.appending(path: "\(index)", directoryHint: .isDirectory)) {
                urls.append(url)
            }
        }
        return urls
    }

    private final class LibraryDelegate: NSObject, PHPickerViewControllerDelegate {
        nonisolated(unsafe) static var key = 0
        private let once: Once<[ItemProvider]>

        init(_ once: Once<[ItemProvider]>) {
            self.once = once
        }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            picker.dismiss(animated: true)
            once.resume(results.map { ItemProvider($0.itemProvider) })
        }
    }

    /// NSItemProvider is safe to hand between threads but not marked so.
    private struct ItemProvider: @unchecked Sendable {
        let provider: NSItemProvider

        init(_ provider: NSItemProvider) {
            self.provider = provider
        }
    }

    private static func copy(_ item: ItemProvider, into folder: URL) async -> URL? {
        let provider = item.provider
        let type = [UTType.jpeg, .png].first { provider.hasItemConformingToTypeIdentifier($0.identifier) } ?? .jpeg
        let name = FileName.picked(suggested: provider.suggestedName, as: type)
        let target = folder.appending(path: name, directoryHint: .notDirectory)
        return await withCheckedContinuation { continuation in
            // The file WebKit hands over is deleted when the handler returns.
            _ = provider.loadFileRepresentation(for: type) { url, _, _ in
                guard let url else { return continuation.resume(returning: nil) }
                do {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try FileManager.default.copyItem(at: url, to: target)
                    continuation.resume(returning: target)
                } catch {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    // MARK: Camera

    private static func camera() async -> [URL] {
        guard let host = Presenter.frontmost() else { return [] }
        let image = await withCheckedContinuation { continuation in
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.mediaTypes = [UTType.image.identifier]
            let delegate = CameraDelegate(Once(continuation))
            picker.delegate = delegate
            objc_setAssociatedObject(picker, &CameraDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
            host.present(picker, animated: true)
        }
        guard let data = image?.jpegData(compressionQuality: 0.9) else { return [] }
        let url = newFolder().appending(path: "photo.jpg", directoryHint: .notDirectory)
        do {
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            return [url]
        } catch {
            return []
        }
    }

    private final class CameraDelegate: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        nonisolated(unsafe) static var key = 0
        private let once: Once<SendableImage?>

        init(_ once: Once<SendableImage?>) {
            self.once = once
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            picker.dismiss(animated: true)
            once.resume((info[.originalImage] as? UIImage).map(SendableImage.init))
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            picker.dismiss(animated: true)
            once.resume(nil)
        }
    }

    /// UIImage is immutable; it is only not marked Sendable.
    private struct SendableImage: @unchecked Sendable {
        let image: UIImage

        func jpegData(compressionQuality: CGFloat) -> Data? {
            image.jpegData(compressionQuality: compressionQuality)
        }
    }

    // MARK: Files

    private static func files(multiple: Bool) async -> [URL] {
        guard let host = Presenter.frontmost() else { return [] }
        return await withCheckedContinuation { continuation in
            // As copies: the page reads them later, outside any
            // security-scoped access to the original.
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.allowsMultipleSelection = multiple
            let delegate = FilesDelegate(Once(continuation))
            picker.delegate = delegate
            objc_setAssociatedObject(picker, &FilesDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
            host.present(picker, animated: true)
        }
    }

    private final class FilesDelegate: NSObject, UIDocumentPickerDelegate {
        nonisolated(unsafe) static var key = 0
        private let once: Once<[URL]>

        init(_ once: Once<[URL]>) {
            self.once = once
        }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            once.resume(urls)
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            once.resume([])
        }
    }

    private static func newFolder() -> URL {
        picks.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    }
}
