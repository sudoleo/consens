import AppIntents
import ConsensKit

/// "Ask consens" and "New chat" for Siri, Spotlight, Shortcuts and the
/// Action button. Both open the app; the question waits in the field, and
/// only the person sends it.
struct AskConsens: AppIntent {
    static let title: LocalizedStringResource = "Ask consens"
    static let description = IntentDescription("Opens a new chat with your question in the field.")
    static let supportedModes: IntentModes = .foreground(.immediate)

    @Parameter(
        title: "Question", inputOptions: String.IntentInputOptions(multiline: true),
        requestValueDialog: "What would you like to ask?")
    var question: String

    static var parameterSummary: some ParameterSummary {
        Summary("Ask consens \(\.$question)")
    }

    @MainActor func perform() async throws -> some IntentResult {
        let words = question.trimmingCharacters(in: .whitespacesAndNewlines)
        Door.shared.knock(words.isEmpty ? .newChat : .ask(words))
        return .result()
    }
}

struct StartNewChat: AppIntent {
    static let title: LocalizedStringResource = "New chat"
    static let description = IntentDescription("Opens an empty chat.")
    static let supportedModes: IntentModes = .foreground(.immediate)

    @MainActor func perform() async throws -> some IntentResult {
        Door.shared.knock(.newChat)
        return .result()
    }
}

struct ConsensShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskConsens(), phrases: ["Ask \(.applicationName)", "Ask \(.applicationName) a question"],
            shortTitle: "Ask consens", systemImageName: "bubble.left")
        AppShortcut(
            intent: StartNewChat(), phrases: ["New chat in \(.applicationName)"],
            shortTitle: "New chat", systemImageName: "square.and.pencil")
    }
}
