import ConsensKit
import Foundation
import Observation
import UIKit
import WebKit

/// Typing and selection never wait on the web process. The page can replace
/// a draft on Send, recovery, sign-out or a starter, but an acknowledgement
/// of the previous letter must leave UIKit's caret and marked text alone.
@Observable
final class ChatSession {
    enum Action: String {
        case edit, height, paste, send, stop, demo, options, dictate, model, history, new, top, latest, temporary,
            login, signup, choice, reviewers, voiceCancel, voiceDraft, voiceSend, voiceRetry

        fileprivate var feedback: HapticKind? {
            switch self {
            case .send: .medium
            case .stop, .dictate: .light
            default: nil
            }
        }
    }

    private(set) var controls: ChatControls?
    private(set) var editing = false
    @ObservationIgnored private(set) var draft = ""
    @ObservationIgnored private(set) var caret: Int?
    @ObservationIgnored weak var field: UITextView?
    @ObservationIgnored weak var haptics: Haptics?
    @ObservationIgnored private var delivery: Task<Void, Never>?
    @ObservationIgnored private var outgoing: Task<Void, Never>?
    @ObservationIgnored private var hasDocument = false
    @ObservationIgnored private(set) var interacted = false
    @ObservationIgnored private var pendingFocus = false
    @ObservationIgnored private var height = 0
    @ObservationIgnored private var microphoneTap: ContinuousClock.Instant?
    @ObservationIgnored private var page: WebPage?
    @ObservationIgnored private var origin = ""

    /// The field stands in the app's first frame, before a WebPage may
    /// exist (ShellScene).
    func attach(_ page: WebPage, origin: URL) {
        self.page = page
        self.origin = origin.absoluteString
    }

    func committed() {
        // Keep only what was typed over the initial launch screen. Subsequent
        // documents must negotiate independently, including process restarts.
        microphoneTap = nil
        defer { hasDocument = true }
        guard hasDocument || controls != nil else { return }
        delivery?.cancel()
        delivery = nil
        pendingFocus = false
        controls = nil
        draft = ""
        caret = nil
        endEditing()
    }

    func accept(_ next: ChatControls) {
        let old = controls
        if old == nil, let page {
            Task { [origin] in await AnswerSymbols.install(in: page, origin: origin) }
        }
        let changedOwner = old?.channel != next.channel
        if changedOwner || old?.revision != next.revision || next.surface == .covered
            || old?.voice != nil && next.voice?.phase != .waiting
        {
            microphoneTap = nil
        }
        let opening = old == nil && !draft.isEmpty
        if changedOwner {
            pendingFocus = false
            if old != nil { endEditing() }
        }
        controls = next
        if changedOwner || old?.revision != next.revision {
            delivery?.cancel()
            delivery = nil
            if opening {
                // Both drafts stay editable. A restored question should never
                // silently replace the first words typed before the page arrived.
                if !next.text.isEmpty && draft != next.text {
                    caret = field?.selectedRange.location
                    draft += "\n\n" + next.text
                }
                deliver(.edit)
            } else {
                draft = next.text
                caret = next.caret
            }
        }
        if !next.visible || !next.editable { field?.resignFirstResponder() }
        if next.focus > 0 && (changedOwner || next.focus != old?.focus) {
            pendingFocus = true
        }
        if next.visible && (changedOwner || old?.visible != true) && height > 0 {
            deliver(.height)
        }
    }

    func focusIfRequested() {
        guard pendingFocus, controls?.visible == true, controls?.editable == true, let field, field.window != nil else {
            return
        }
        pendingFocus = false
        field.becomeFirstResponder()
    }

    /// The tap on the active chat tab. A page with a sheet or a menu open
    /// reports `covered`, so a free start is the one surface where the
    /// keyboard may come before the page has answered.
    /// While the app launches the field is open to anyone.
    func focusStart(launching: Bool) {
        guard launching || (controls?.surface == .start && controls?.editable == true) else { return }
        field?.becomeFirstResponder()
    }

    func endEditing() {
        pendingFocus = false
        field?.resignFirstResponder()
    }

    func finishEditing() async {
        endEditing()
        if delivery != nil { flush() }
        await outgoing?.value
    }

    func editingChanged(_ active: Bool) {
        if active { interacted = true }
        editing = active
        if !active && delivery != nil { flush() }
    }

    func edited(_ text: String) {
        interacted = true
        let wasEmpty = draft.isEmpty
        draft = text
        caret = nil
        guard controls?.visible == true else { return }
        // First letter and clearing change the available action. Coalesce
        // the middle of a burst, including marked text from an IME.
        if wasEmpty || text.isEmpty {
            flush()
        } else if delivery == nil {
            delivery = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(90))
                guard !Task.isCancelled else { return }
                self?.flush()
            }
        }
    }

    private func flush() {
        delivery?.cancel()
        delivery = nil
        deliver(.edit)
    }

    func measured(_ points: CGFloat) {
        let value = Int(ceil(points))
        guard value != height, value >= 44 else { return }
        height = value
        deliver(.height)
    }

    /// A finger landed on the control for `action`.
    func touched(_ action: Action) {
        if let feedback = action.feedback { haptics?.prepare(feedback) }
    }

    func perform(_ action: Action) {
        interacted = true
        microphoneTap = nil
        guard let controls, controls.showsHeader else { return }
        if controls.surface == .header && ![.new, .history, .login, .signup, .top, .model].contains(action) { return }
        if action == .dictate {
            guard controls.dictate else { return }
            microphoneTap = .now
        } else if action == .send || action == .stop {
            guard controls.submit.rawValue == action.rawValue else { return }
        }
        if let feedback = action.feedback { haptics?.play(feedback) }
        if delivery != nil {
            if [.send, .stop, .dictate].contains(action) {
                delivery?.cancel()
                delivery = nil
            } else {
                flush()
            }
        }
        deliver(action)
        if action != .top && action != .latest { endEditing() }
    }

    /// Only a physical press of the native mic can authorize the next
    /// capture. A bridge command or a synthetic click cannot create a tap.
    func takeMicrophoneTap(now: ContinuousClock.Instant = .now) -> Bool {
        defer { microphoneTap = nil }
        guard let microphoneTap else { return false }
        return now >= microphoneTap && now < microphoneTap + .seconds(2)
    }

    func forgetMicrophoneTap() {
        microphoneTap = nil
    }

    func voiceAction(_ action: Action, for voice: ChatControls.Voice) {
        guard controls?.voice == voice else { return }
        microphoneTap = nil
        switch action {
        case .voiceCancel: break
        case .voiceSend, .voiceDraft: guard voice.canFinish else { return }
        case .voiceRetry: guard voice.phase == .retry else { return }
        default: return
        }
        haptics?.play(.light)
        deliver(action)
    }

    func paste(_ text: String) {
        deliver(.paste, pastedText: text)
    }

    func paste(_ images: [UIImage]) {
        deliver(.paste, images: images)
    }

    func menu(_ kind: Action) async -> [UIMenuElement] {
        guard let page, let state = controls, state.menus == true, state.visible else { return [] }
        interacted = true
        await finishEditing()
        guard belongs(to: state) else { return [] }
        let reply = try? await page.callJavaScript(
            """
            if (location.origin === new URL(origin).origin && location.pathname === "/app")
                return await window.App?.nativeChat?.menu?.({kind, channel, revision})
            """,
            arguments: ["origin": origin, "kind": kind.rawValue, "channel": state.channel, "revision": state.revision])
        guard belongs(to: state) else { return [] }
        guard let response = reply as? [String: String], let key = response["key"], UUID(uuidString: key) != nil,
            let json = response["json"], let entries = ChatMenuEntry.decode(json), !entries.isEmpty
        else {
            // A partial web deployment must still leave the original controls reachable.
            perform(kind)
            return []
        }
        var result = entries.map { entry in
            entry.element { [weak self] index in
                guard let self, self.belongs(to: state) else { return }
                self.deliver(.choice, choice: (key, index))
            }
        }
        if kind == .model && !state.title.isEmpty {
            let label = String(localized: "Top of chat", locale: Locale(identifier: state.language.rawValue))
            let top = UIAction(title: label, image: UIImage(systemName: "arrow.up.to.line")) { [weak self] _ in
                if self?.belongs(to: state) == true { self?.perform(.top) }
            }
            result.append(UIMenu(options: .displayInline, children: [top]))
        }
        return result
    }

    private func belongs(to state: ChatControls) -> Bool {
        controls?.channel == state.channel && controls?.revision == state.revision && controls?.surface == state.surface
    }

    private func deliver(
        _ action: Action, pastedText: String? = nil, images: [UIImage] = [], choice: (String, Int)? = nil
    ) {
        guard let page, let controls else { return }
        var message: [String: Any] = [
            "channel": controls.channel, "revision": controls.revision, "action": action.rawValue,
        ]
        if let (key, index) = choice {
            message["key"] = key
            message["index"] = index
        } else if let voice = controls.voice, [.voiceCancel, .voiceDraft, .voiceSend, .voiceRetry].contains(action) {
            message["key"] = voice.key.uuidString.lowercased()
        } else if action == .height {
            message["height"] = height
        } else if [.edit, .send, .stop, .dictate].contains(action) || pastedText != nil {
            let selection = field?.selectedRange ?? NSRange(location: draft.utf16.count, length: 0)
            message["text"] = draft
            message["start"] = selection.location
            message["end"] = NSMaxRange(selection)
            message["pastedText"] = pastedText
        }
        // WebKit can be busy parsing a large answer. Preserve the order
        // of a final edit, the tap and the next keystroke across that wait.
        // Start the handoff on touch-up, before UIKit begins resigning the
        // keyboard. An ordinary tap has no attachment work to wait for.
        outgoing = Task.immediate { [weak self, outgoing, origin] in
            await outgoing?.value
            if !images.isEmpty {
                var files: [[String: Any]] = []
                for (index, image) in images.enumerated() {
                    // Bound the bytes crossing WebKit. The page still enforces
                    // its own slots, compression and attachment permissions.
                    let size = CGSize(width: 1568, height: 1568)
                    let photo = await image.byPreparingThumbnail(ofSize: size) ?? image
                    let data = await Task.detached { photo.pngData()?.base64EncodedString() }.value
                    if let data { files.append(["name": "Image-\(index + 1).png", "mime": "image/png", "data": data]) }
                }
                message["files"] = files
            }
            guard self?.controls?.channel == controls.channel else { return }
            let result = try? await page.callJavaScript(
                "if (location.origin === new URL(origin).origin) return window.App?.nativeChat?.receive(message)",
                arguments: ["origin": origin, "message": message])
            // A full attachment tray or a short normalized string leaves the
            // paste in the field, with UIKit's own undo and selection.
            if let pastedText, result as? Bool != true, let self,
                self.controls?.channel == controls.channel, self.controls?.revision == controls.revision,
                self.controls?.visible == true, self.field?.isEditable == true
            {
                self.field?.insertText(pastedText)
            }
        }
    }

    /// A web deploy and a store update can arrive in either order. The
    /// previous page has no channel. Only its own empty question field may
    /// receive an early draft, and it must never be submitted automatically.
    func handOffIfNeeded() {
        guard let page, controls == nil, !draft.isEmpty else { return }
        let text = draft
        Task { [origin] in
            _ = try? await page.callJavaScript(
                """
                if (location.origin !== new URL(origin).origin || location.pathname !== "/app" || !window.App?.native) return;
                const input = document.getElementById("questionInput");
                if (!input || input.disabled || window.App.nativeChat?.available()) return;
                input.value = !input.value || input.value === text ? text : text + "\\n\\n" + input.value;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                input.focus({preventScroll: true});
                """,
                arguments: ["origin": origin, "text": text])
        }
    }
}
