import ConsensKit
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// The photo library, the camera and Files. An `<input type="file">` opens
/// the choice Safari offers first: WebKit tells the app neither the input's
/// `accept` nor its `capture`. The (+) menu names its picker instead
/// (`pick-files`) and gets that one at once. Any file may be picked either
/// way; the page turns away what it cannot use (attachments.js). Photos come
/// as JPEG or PNG, which every page takes, never as HEIC.
enum FilePicker {
    /// The files picked, as copies the page may read; empty if the person
    /// cancelled.
    static func pick(multiple: Bool) async -> [URL] {
        guard let source = await source() else { return [] }
        return await pick(from: source, limit: multiple ? nil : 1) ?? []
    }

    /// The picker the page named, its files read for the page, which hears in
    /// `picked` what they are before that. The simulator has no camera: that
    /// is refused, not an empty pick.
    static func pick(_ request: FilePick, picked: @escaping (PickedNames) -> Void) async -> BridgeReply {
        if request.source == .camera, !UIImagePickerController.isSourceTypeAvailable(.camera) {
            return .refused(.unsupported)
        }
        guard let urls = await pick(from: request.source, limit: request.count, picked: picked) else {
            return .refused(.failed)
        }
        return await readSelection(urls, maxBytes: request.maxBytes)
    }

    // Never present a partial selection as complete. A missing photo can change
    // the meaning of the pages that follow it.
    @concurrent static func readSelection(_ urls: [URL], maxBytes: Int) async -> BridgeReply {
        guard urls.count <= Bridge.maxPickCount else { return .refused(.failed) }
        do {
            let files = try urls.map { try PickedFile.read($0, maxBytes: maxBytes) }
            return .picked(files)
        } catch {
            return .refused(.failed)
        }
    }

    /// WebKit can still be reading a file long after the picker closed.
    /// Each launch has its own directory so that even a large cleanup can
    /// overlap the first frame and a new pick without deleting that pick.
    private static let picks = FileManager.default.temporaryDirectory.appending(
        path: "picks/\(UUID().uuidString)", directoryHint: .isDirectory)

    static func removeEarlierPicks() {
        Task.detached(priority: .utility) { [picks] in
            clearEarlierPicks(keeping: picks)
        }
    }

    nonisolated static func clearEarlierPicks(keeping active: URL) {
        let manager = FileManager.default
        let folders = try? manager.contentsOfDirectory(
            at: active.deletingLastPathComponent(), includingPropertiesForKeys: nil)
        for folder in folders ?? [] where folder.lastPathComponent != active.lastPathComponent {
            try? manager.removeItem(at: folder)
        }
    }

    private static func pick(
        from source: FileSource, limit: Int?, picked: @escaping (PickedNames) -> Void = { _ in }
    ) async -> [URL]? {
        switch source {
        case .photos: await library(limit: limit, picked: picked)
        case .camera: await camera(picked: picked)
        case .files: await files(multiple: limit != 1, picked: picked)
        }
    }

    private static func source() async -> FileSource? {
        guard let host = Presenter.frontmost() else { return nil }
        return await withCheckedContinuation { continuation in
            let once = Once(continuation)
            let sheet = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
            @MainActor func offer(_ title: String, _ source: FileSource?, style: UIAlertAction.Style = .default) {
                sheet.addAction(UIAlertAction(title: title, style: style) { _ in once.resume(source) })
            }
            offer(String(localized: "Photo Library"), .photos)
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                offer(String(localized: "Take Photo"), .camera)
            }
            offer(String(localized: "Choose File"), .files)
            offer(String(localized: "Cancel"), nil, style: .cancel)
            host.present(sheet, animated: true)
        }
    }

    // MARK: Photo library

    static func photoConfiguration(limit: Int?) -> PHPickerConfiguration {
        var configuration = PHPickerConfiguration()
        configuration.filter = .images
        configuration.selectionLimit = limit ?? 0
        if limit != 1 { configuration.selection = .ordered }
        configuration.preferredAssetRepresentationMode = .compatible
        return configuration
    }

    private static func library(limit: Int?, picked: (PickedNames) -> Void) async -> [URL]? {
        guard let host = Presenter.frontmost() else { return [] }
        let configuration = photoConfiguration(limit: limit)
        let providers = await withCheckedContinuation { continuation in
            let picker = PHPickerViewController(configuration: configuration)
            let delegate = LibraryDelegate(Once(continuation))
            picker.delegate = delegate
            // The picker holds its delegate weakly.
            objc_setAssociatedObject(picker, &LibraryDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
            host.present(picker, animated: true)
        }
        if !providers.isEmpty { picked(PickedNames(providers.map(\.name))) }
        let folder = newFolder()
        var urls: [URL] = []
        for (index, provider) in providers.enumerated() {
            let directory = folder.appending(path: "\(index)", directoryHint: .isDirectory)
            guard let url = await copy(provider, into: directory) else { return nil }
            urls.append(url)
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

        var type: UTType {
            [UTType.jpeg, .png].first { provider.hasItemConformingToTypeIdentifier($0.identifier) } ?? .jpeg
        }
        var name: String { FileName.picked(suggested: provider.suggestedName, as: type) }
    }

    private static func copy(_ item: ItemProvider, into folder: URL) async -> URL? {
        let target = folder.appending(path: item.name, directoryHint: .notDirectory)
        return await withCheckedContinuation { continuation in
            // The file WebKit hands over is deleted when the handler returns.
            _ = item.provider.loadFileRepresentation(for: item.type) { url, _, _ in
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

    private static func camera(picked: (PickedNames) -> Void) async -> [URL]? {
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
        guard let image else { return [] }
        let url = newFolder().appending(path: "photo.jpg", directoryHint: .notDirectory)
        picked(PickedNames([url.lastPathComponent]))
        return await savePhoto(image, at: url)
    }

    // Camera images can take longer to encode than the sheet takes to close.
    @concurrent private static func savePhoto(_ image: SendableImage, at url: URL) async -> [URL]? {
        guard let data = image.jpegData(compressionQuality: 0.9) else { return nil }
        do {
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            return [url]
        } catch {
            return nil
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

        nonisolated func jpegData(compressionQuality: CGFloat) -> Data? {
            image.jpegData(compressionQuality: compressionQuality)
        }
    }

    // MARK: Files

    private static func files(multiple: Bool, picked: (PickedNames) -> Void) async -> [URL] {
        guard let host = Presenter.frontmost() else { return [] }
        let urls = await withCheckedContinuation { continuation in
            // As copies: the page reads them later, outside any
            // security-scoped access to the original.
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.allowsMultipleSelection = multiple
            let delegate = FilesDelegate(Once(continuation))
            picker.delegate = delegate
            objc_setAssociatedObject(picker, &FilesDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
            host.present(picker, animated: true)
        }
        if !urls.isEmpty { picked(PickedNames(urls.map(\.lastPathComponent))) }
        return urls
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
