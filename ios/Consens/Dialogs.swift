import Foundation
import WebKit

/// `alert`, `confirm` and `prompt` of the page as iOS alerts (the admin
/// pages use `confirm`), and the picker of `<input type="file">`. Without
/// this WebKit answers them unseen: a WebPage shows no picker of its own.
struct Dialogs: WebPage.DialogPresenting {
    func handleJavaScriptAlert(message: String, initiatedBy frame: WebPage.FrameInfo) async {
        _ = await Presenter.ask(message, cancel: nil)
    }

    func handleJavaScriptConfirm(
        message: String, initiatedBy frame: WebPage.FrameInfo
    ) async -> WebPage.JavaScriptConfirmResult {
        await Presenter.ask(message, cancel: String(localized: "Cancel")) == nil ? .cancel : .ok
    }

    func handleJavaScriptPrompt(
        message: String, defaultText: String?, initiatedBy frame: WebPage.FrameInfo
    ) async -> WebPage.JavaScriptPromptResult {
        guard let text = await Presenter.ask(message, cancel: String(localized: "Cancel"), field: defaultText ?? "")
        else { return .cancel }
        return .ok(text)
    }

    func handleFileInputPrompt(
        parameters: WKOpenPanelParameters, initiatedBy frame: WebPage.FrameInfo
    ) async -> WebPage.FileInputPromptResult {
        let files = await FilePicker.pick(multiple: parameters.allowsMultipleSelection)
        return files.isEmpty ? .cancel : .selected(files)
    }
}
