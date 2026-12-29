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
        case edit, height, paste, send, stop, demo, options, dictate, model, history, project, new, top, latest,
            temporary, login, signup, choice, reviewers, suggestion, voiceCancel, voiceDraft, voiceSend, voiceRetry,
            helper, plan

        fileprivate var feedback: HapticKind? {
            switch self {
            case .send: .medium
            case .stop, .dictate: .light
            default: nil
            }
        }
    }

    private(set) var controls: ChatControls?
    /// The shell, including WebView, must not redraw for a scroll indicator.
    private(set) var presentation: ChatControls?
    private(set) var editing = false
    @ObservationIgnored private(set) var draft = ""
    @ObservationIgnored private(set) var caret: Int?
    @ObservationIgnored weak var field: UITextView?
    @ObservationIgnored weak var haptics: Haptics?
    @ObservationIgnored private var delivery: Task<Void, Never>?
    @ObservationIgnored private var outgoing: Task<Void, Never>?
    @ObservationIgnored private var photos: Task<Void, Never>?
    @ObservationIgnored private var menus: [Action: ReadyMenu] = [:]
    @ObservationIgnored private var preparing: Task<Void, Never>?
    @ObservationIgnored private var hasDocument = false
    @ObservationIgnored private(set) var interacted = false
    @ObservationIgnored private var pendingFocus = false
    @ObservationIgnored private var height = 0
    @ObservationIgnored private var measuredSurface: ChatControls.Surface = .start
    /// The channel of a height that has not gone out yet.
    @ObservationIgnored private var heightQueued: String?
    /// The height the page holds. Nil once it may have dropped it.
    @ObservationIgnored private var heightTold: Int?
    /// The last edit in line, as long as it has not gone out and nothing
    /// that depends on its words stands behind it.
    @ObservationIgnored private var waitingEdit: Edit?
    @ObservationIgnored private var draftMotion = false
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
        preparing?.cancel()
        menus = [:]
        pendingFocus = false
        controls = nil
        presentation = nil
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
        if changedOwner || old?.revision != next.revision || old?.surface != next.surface {
            draftMotion = false
        }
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
        // The web editor takes the native height off the page. A History that
        // was only pulled over the chat leaves it there.
        if changedOwner || next.surface == .web { heightTold = nil }
        // The large start editor may have been the last one measured before
        // visiting a project. Its height would move the chat twice on return.
        if next.visible && next.surface == measuredSurface && (changedOwner || old?.visible != true) && height > 0
            && heightTold != height
        {
            deliver(.height)
        }
        let display = next.presentation
        if presentation != display {
            presentation = display
            prepareMenus()
        }
    }

    /// The button's action for the words on screen. The page confirms it on Send.
    var submit: ChatControls.Submit { controls?.submit(for: draft) ?? .disabled }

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

    /// A question given while the app launches stands in the field at once,
    /// like words typed over the launch screen. False once a page is there:
    /// it knows the chats and their drafts.
    func ask(_ question: String) -> Bool {
        guard !hasDocument, controls == nil else { return false }
        let words = draft.isEmpty ? question : "\n\n" + question
        if let field {
            field.selectedRange = NSRange(location: field.text.utf16.count, length: 0)
            field.insertText(words)
        } else {
            interacted = true
            draft += words
        }
        return true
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

    func measured(_ points: CGFloat, draftMotion: Bool = false) {
        let value = Int(ceil(points))
        let surface = controls?.surface ?? .start
        guard value != height || surface != measuredSurface, value >= 44 else { return }
        measuredSurface = surface
        height = value
        self.draftMotion = draftMotion
        deliver(.height)
    }

    /// A finger landed on the control for `action`.
    func touched(_ action: Action) {
        if let feedback = action.feedback { haptics?.prepare(feedback) }
    }

    func togglePlan(_ key: String, open: Bool) {
        guard let plan = controls?.plan, plan.key == key, plan.open == open else { return }
        haptics?.play(.light)
        deliver(.plan, choice: (key, open ? 1 : 0))
    }

    func helper(_ id: String, index: Int) {
        guard let helpers = controls?.helpers else { return }
        if index == -2 {
            guard helpers.dismiss != nil, helpers.rows.last?.id == id else { return }
        } else {
            guard index >= -1, index < helpers.rows.count, helpers.rows[max(index, 0)].id == id else { return }
        }
        haptics?.play(.light)
        deliver(.helper, choice: (id, index))
    }

    func perform(_ action: Action) {
        interacted = true
        microphoneTap = nil
        guard let controls, controls.showsHeader else { return }
        if action == .project && (controls.surface != .thread || controls.project != true) { return }
        if controls.surface == .header && ![.new, .history, .login, .signup, .top, .model].contains(action) { return }
        if action == .dictate {
            guard controls.dictate else { return }
            microphoneTap = .now
        } else if action == .send || action == .stop {
            guard submit.rawValue == action.rawValue else { return }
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
        if ![.top, .latest, .suggestion].contains(action) { endEditing() }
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

    /// Encoding a few photos takes a moment. Only Send waits for them, so
    /// that they go out with the question; Stop and the rest never do.
    func paste(_ images: [UIImage]) {
        guard let page, let controls else { return }
        photos = Task { [weak self, photos, origin] in
            await photos?.value
            var files: [[String: Any]] = []
            for (index, image) in images.enumerated() {
                // Bound the bytes crossing WebKit. The page still enforces
                // its own slots, compression and attachment permissions.
                let size = CGSize(width: 1568, height: 1568)
                let photo = await image.byPreparingThumbnail(ofSize: size) ?? image
                let data = await Task.detached { photo.pngData()?.base64EncodedString() }.value
                if let data { files.append(["name": "Image-\(index + 1).png", "mime": "image/png", "data": data]) }
            }
            guard self?.controls?.channel == controls.channel else { return }
            _ = try? await page.callJavaScript(
                Self.receive,
                arguments: [
                    "origin": origin,
                    "message": [
                        "channel": controls.channel, "revision": controls.revision, "action": Action.paste.rawValue,
                        "files": files,
                    ],
                ])
        }
    }

    struct ReadyMenu {
        let state: ChatControls
        let key: String
        let json: String
        let elements: [UIMenuElement]
    }

    func readyMenu(_ kind: Action) -> ReadyMenu? {
        guard let menu = menus[kind], controls?.menus == true, controls?.visible == true, belongs(to: menu.state) else {
            return nil
        }
        interacted = true
        if delivery != nil { flush() }
        return menu
    }

    /// Asks once the page has come to rest. An older page has no such answer
    /// and describes each menu as it opens.
    private func prepareMenus() {
        preparing?.cancel()
        guard let page, let state = controls, state.menus == true, state.visible else { return }
        preparing = Task { [weak self, origin] in
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            let reply = try? await page.callJavaScript(
                "if (location.origin === new URL(origin).origin) return window.App?.nativeChat?.menusAhead?.({channel, revision})",
                arguments: ["origin": origin, "channel": state.channel, "revision": state.revision])
            guard !Task.isCancelled, let self, belongs(to: state), let reply = reply as? [String: Any] else { return }
            for kind in [Action.model, .options, .reviewers] {
                menus[kind] = read(reply[kind.rawValue], for: kind, state: state)
            }
        }
    }

    private func read(_ reply: Any?, for kind: Action, state: ChatControls) -> ReadyMenu? {
        guard let reply = reply as? [String: String], let key = reply["key"], UUID(uuidString: key) != nil,
            let json = reply["json"]
        else { return nil }
        // Opening revalidates the menu during UIKit's entrance. Its actions
        // capture a single-use key, even when two sets of rows look alike.
        if let menu = menus[kind], menu.key == key, menu.json == json, belongs(to: menu.state),
            menu.state.language == state.language, menu.state.title.isEmpty == state.title.isEmpty
        {
            return menu
        }
        guard let entries = ChatMenuEntry.decode(json), !entries.isEmpty else { return nil }
        var elements = entries.map { entry in
            entry.element { [weak self] index in
                guard let self, belongs(to: state) else { return }
                menus[kind] = nil
                deliver(.choice, choice: (key, index))
                prepareMenus()
            }
        }
        if kind == .model && !state.title.isEmpty {
            let label = String(localized: "Top of chat", locale: Locale(identifier: state.language.rawValue))
            let top = UIAction(title: label, image: UIImage(systemName: "arrow.up.to.line")) { [weak self] _ in
                if self?.belongs(to: state) == true { self?.perform(.top) }
            }
            elements.append(UIMenu(options: .displayInline, children: [top]))
        }
        return ReadyMenu(state: state, key: key, json: json, elements: elements)
    }

    func menu(_ kind: Action) async -> ReadyMenu? {
        guard let page, let state = controls, state.menus == true, state.visible else { return nil }
        interacted = true
        if delivery != nil { flush() }
        await outgoing?.value
        guard belongs(to: state) else { return nil }
        let reply = try? await page.callJavaScript(
            """
            if (location.origin === new URL(origin).origin && location.pathname === "/app")
                return await window.App?.nativeChat?.menu?.({kind, channel, revision})
            """,
            arguments: ["origin": origin, "kind": kind.rawValue, "channel": state.channel, "revision": state.revision])
        guard belongs(to: state) else { return nil }
        menus[kind] = read(reply, for: kind, state: state)
        // A partial web deployment must still leave the original controls reachable.
        if menus[kind] == nil { perform(kind) }
        return menus[kind]
    }

    private func belongs(to state: ChatControls) -> Bool {
        controls?.channel == state.channel && controls?.revision == state.revision && controls?.surface == state.surface
    }

    private static let receive =
        "if (location.origin === new URL(origin).origin) return window.App?.nativeChat?.receive(message)"

    private final class Edit {
        let channel: String
        let revision: Int
        var message: [String: Any]

        init(channel: String, revision: Int, message: [String: Any]) {
            self.channel = channel
            self.revision = revision
            self.message = message
        }
    }

    private func deliver(_ action: Action, pastedText: String? = nil, choice: (String, Int)? = nil) {
        guard let page, let controls else { return }
        if action == .height {
            // It takes the height of the moment it goes out. A field that
            // follows the keyboard would otherwise queue one per frame.
            guard heightQueued != controls.channel else { return }
            heightQueued = controls.channel
        }
        var message: [String: Any] = [
            "channel": controls.channel, "revision": controls.revision, "action": action.rawValue,
        ]
        if let (key, index) = choice {
            message["key"] = key
            message["index"] = index
        } else if let voice = controls.voice, [.voiceCancel, .voiceDraft, .voiceSend, .voiceRetry].contains(action) {
            message["key"] = voice.key.uuidString.lowercased()
        } else if [.edit, .send, .stop, .dictate].contains(action) || pastedText != nil {
            let selection = field?.selectedRange ?? NSRange(location: draft.utf16.count, length: 0)
            message["text"] = draft
            message["start"] = selection.location
            message["end"] = NSMaxRange(selection)
            message["pastedText"] = pastedText
        }
        // Each edit holds the whole draft. While the page is busy the latest
        // takes the place of the one in line, or the page would work through
        // every state in between before it gets to Send or another tab.
        var edit: Edit?
        if action == .edit {
            if let waitingEdit, waitingEdit.channel == controls.channel, waitingEdit.revision == controls.revision {
                waitingEdit.message = message
                return
            }
            edit = Edit(channel: controls.channel, revision: controls.revision, message: message)
        }
        if action != .height { waitingEdit = edit }
        // WebKit can be busy parsing a large answer. Preserve the order
        // of a final edit, the tap and the next keystroke across that wait.
        // Start the handoff on touch-up, before UIKit begins resigning the
        // keyboard.
        let attached = action == .send ? photos : nil
        outgoing = Task.immediate { [weak self, outgoing, origin] in
            await outgoing?.value
            await attached?.value
            if let edit {
                message = edit.message
                if self?.waitingEdit === edit { self?.waitingEdit = nil }
            }
            if action == .height, let self {
                if heightQueued == controls.channel { heightQueued = nil }
                guard self.controls?.surface == measuredSurface else { return }
                message["height"] = height
                if draftMotion && self.controls?.revision == controls.revision {
                    message["draftMotion"] = true
                }
                draftMotion = false
            }
            guard self?.controls?.channel == controls.channel else { return }
            // Before the wait: a web editor that takes over in it clears this.
            if action == .height { self?.heightTold = message["height"] as? Int }
            let result = try? await page.callJavaScript(
                Self.receive, arguments: ["origin": origin, "message": message])
            if action == .height, result as? Bool != true { self?.heightTold = nil }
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
