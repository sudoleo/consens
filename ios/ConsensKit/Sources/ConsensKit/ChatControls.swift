import Foundation

/// A snapshot of the controls, never the conversation, account or model configuration.
/// An edit belongs to one document and draft. A delayed keystroke must not restore a
/// sent message, replace a starter or follow the user into a different account.
public struct ChatControls: Decodable, Equatable, Sendable {
    public enum Surface: String, Decodable, Sendable {
        case start, thread, header, covered, web
    }

    public enum Submit: String, Decodable, Sendable {
        case disabled, send, stop, demo
    }

    public struct Voice: Decodable, Equatable, Sendable {
        public enum Phase: String, Decodable, Sendable {
            case waiting, recording, finishing, paused, sending, retry
        }

        public let key: UUID
        public let phase: Phase
        public var canFinish: Bool { phase == .recording || phase == .paused }
    }

    public let channel: String
    public let revision: Int
    public let focus: Int
    public let surface: Surface
    public let language: AppNavigation.Language
    public private(set) var text: String
    public let placeholder: String
    /// What the user may write next, while the field is empty.
    public let suggestion: String?
    public let title: String
    /// The saved chat on screen, to open again after iOS ended the page's process.
    public let chat: String?
    public let model: String
    public let demoPreview: Bool?
    public let menus: Bool?
    /// The page has a menu for the chat on screen.
    public let actions: Bool?
    public let voice: Voice?
    public let mark: Bool?
    /// "3 AIs cross-check", and the same with their names while those are few.
    public let reviewers: String?
    public let named: String?
    public let providers: String?
    public private(set) var caret: Int?
    public private(set) var latestInset: Int?
    public private(set) var trayHeight: Int?
    public private(set) var helpers: Helpers?
    public private(set) var plan: Plan?

    public struct Plan: Decodable, Equatable, Sendable {
        public struct Step: Decodable, Equatable, Sendable {
            public enum Status: String, Decodable, Sendable {
                case pending
                case active = "in_progress"
                case completed
            }
            public let text, label: String
            public let status: Status
        }

        public let key, summary, count, label: String
        public let rows: [Step]
        public let open: Bool
        public let height, gap: Int

        var valid: Bool {
            !key.isEmpty && key.utf8.count <= 256
                && (38...400).contains(height) && (0...1200).contains(gap)
                && (open ? (1...20).contains(rows.count) : rows.isEmpty)
                && [summary, count, label].allSatisfy { $0.utf8.count <= 2048 }
                && rows.allSatisfy { $0.text.utf8.count <= 2048 && $0.label.utf8.count <= 2048 }
        }
    }

    public struct Helpers: Decodable, Equatable, Sendable {
        public struct Row: Decodable, Equatable, Sendable, Identifiable {
            public let id, title, detail, time, state, status, provider: String
        }
        public let rows: [Row]
        public let summary, detail, time, state: String
        public let dismiss: String?
        public let open: Bool
        public let height, gap: Int

        var valid: Bool {
            (38...400).contains(height) && (0...1200).contains(gap)
                && (dismiss?.utf8.count ?? 0) <= 256
                && (1...64).contains(rows.count) && Set(rows.map(\.id)).count == rows.count
                && rows.allSatisfy { row in
                    row.id.utf8.count == 32 && row.provider.utf8.count <= 160
                        && [row.title, row.detail, row.time, row.state, row.status].allSatisfy { $0.utf8.count <= 2048 }
                }
                && [summary, detail, time, state].allSatisfy { $0.utf8.count <= 2048 }
        }
    }
    public let pasteLimit: Int?
    public let newChat: Bool
    public let project: Bool?
    public let editable: Bool
    public let attach: Bool
    public let dictate: Bool
    public let temporary: Bool?
    public let guest: Bool
    public let submit: Submit
    /// What the button does with an empty field and with words in it. Older pages say neither.
    public let blank: Submit?
    public let written: Submit?

    /// Scrolling only moves the button over the editor. UIKit already has
    /// the echoed text and caret; a replacement from the page changes revision.
    public var presentation: Self {
        var result = self
        result.latestInset = nil
        result.trayHeight = nil
        result.helpers = nil
        result.plan = nil
        result.text = ""
        result.caret = nil
        return result
    }

    public func submit(for draft: String) -> Submit {
        (draft.contains { !$0.isWhitespace } ? written : blank) ?? submit
    }

    public var visible: Bool { surface == .start || surface == .thread }
    public var showsHeader: Bool { visible || surface == .header }

    var valid: Bool {
        !channel.isEmpty && channel.utf8.count <= 100 && revision >= 0 && focus >= 0
            && (0...text.utf16.count).contains(caret ?? 0) && (0...1200).contains(latestInset ?? 0)
            && (0...1200).contains(trayHeight ?? 0)
            && (plan == nil || (surface == .thread && plan?.valid == true))
            && (helpers == nil || (surface == .thread && helpers?.valid == true))
            && (1...1_048_576).contains(pasteLimit ?? 1)
            && (voice == nil || surface == .web)
            && (surface != .header || (!editable && !attach && !dictate && submit == .disabled))
            && (providers?.utf8.count ?? 0) <= 256 && (reviewers?.utf8.count ?? 0) <= 512
            && (suggestion?.utf8.count ?? 0) <= 2048
            && (named?.utf8.count ?? 0) <= 512 && (chat?.utf8.count ?? 0) <= 100
            && text.utf8.count <= 1_048_576 && [placeholder, title, model].allSatisfy { $0.utf8.count <= 2048 }
    }
}
