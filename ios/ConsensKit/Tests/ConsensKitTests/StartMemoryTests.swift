import Foundation
import Testing

@testable import ConsensKit

@Suite struct StartMemoryTests {
    private let store = Preferences()
    private var memory: StartMemory { StartMemory(store: store) }
    private let chat = AppNavigation(tab: .chat, visible: true, language: .de)

    /// A page's message, as the bridge decodes it.
    private func controls(_ changes: [String: Any] = [:]) throws -> ChatControls {
        let start: [String: Any] = [
            "channel": "channel-7", "revision": 3, "focus": 0, "surface": "start", "language": "de", "text": "",
            "placeholder": "Frag, was du willst", "title": "", "model": "Haiku 4.5", "menus": true, "mark": true,
            "reviewers": "2 KIs prüfen mit", "named": "ChatGPT und Claude prüfen mit",
            "providers": "openai,anthropic", "newChat": false, "editable": true, "attach": true, "dictate": true,
            "temporary": false, "guest": false, "submit": "disabled",
        ]
        let json = try JSONSerialization.data(withJSONObject: start.merging(changes) { $1 })
        return try JSONDecoder().decode(ChatControls.self, from: json)
    }

    @Test func projectNavigationOnlyComesFromTheCurrentPage() throws {
        let legacy = try controls(["surface": "thread"])
        #expect(legacy.project == nil)
        let project = try controls(["surface": "thread", "project": true])
        #expect(project.presentation.project == true)
        memory.confirm(project, chat)
        #expect(memory.remembered == nil)
    }

    @Test func theNextStartLooksLikeTheLastEmptyOne() throws {
        #expect(memory.remembered == nil)
        memory.confirm(try controls(), chat)
        let look = try #require(memory.remembered)
        #expect(look.navigation == chat)
        let shown = look.controls
        #expect(shown.model == "Haiku 4.5" && shown.reviewers == "2 KIs prüfen mit")
        #expect(shown.named == "ChatGPT und Claude prüfen mit")
        #expect(shown.providers == "openai,anthropic" && shown.language == .de)
        #expect(shown.surface == .start && shown.showsHeader && shown.mark == true)
        #expect(!shown.guest && shown.temporary == false && !shown.newChat)
        // Nothing to write in or to send before the page is there.
        #expect(!shown.editable && !shown.attach && !shown.dictate && shown.submit == .disabled)
        #expect(shown.valid)
    }

    @Test func onlyWhatIsDrawnIsKept() throws {
        memory.confirm(try controls(["title": "Kündigung Mietvertrag"]), chat)
        #expect(Array(store.values.keys) == ["consens.start.v1"])
        let json = try #require(store.values["consens.start.v1"])
        let kept = try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        #expect(Set(kept.keys) == ["language", "model", "reviewers", "named", "providers", "guest", "temporary"])
        #expect(!json.contains("Mietvertrag") && !json.contains("channel-7"))
    }

    @Test(
        arguments: [
            ["surface": "thread", "newChat": true], ["surface": "covered"], ["text": "Entwurf", "newChat": true],
            ["temporary": true, "mark": false, "newChat": true], ["mark": false],
            ["demoPreview": true, "newChat": true],
            ["model": ""],
        ] as [[String: any Sendable]])
    func anythingButAnEmptyStartLeavesTheLastOne(_ changes: [String: any Sendable]) throws {
        memory.confirm(try controls(changes), chat)
        #expect(memory.remembered == nil)
        memory.confirm(try controls(), chat)
        let last = memory.remembered
        memory.confirm(try controls(changes), chat)
        #expect(memory.remembered == last)
    }

    @Test func aStartBehindAnotherViewIsNotOne() throws {
        memory.confirm(try controls(), AppNavigation(tab: .chat, visible: false, language: .de))
        memory.confirm(try controls(), AppNavigation(tab: .history, visible: true, language: .de))
        #expect(memory.remembered == nil)
    }

    @Test func signingOutForgetsTheAccountsStart() throws {
        memory.confirm(try controls(), chat)
        // A page that is still loading does not know who is there.
        memory.confirm(try controls(["model": "", "guest": true]), chat)
        #expect(memory.remembered?.controls.guest == false)
        // In the settings, before the start is back in front.
        let settings = AppNavigation(tab: .profile, visible: true, language: .de)
        memory.confirm(try controls(["surface": "covered", "guest": true]), settings)
        #expect(memory.remembered == nil)
        memory.confirm(try controls(["guest": true, "model": "GPT-6.1 Terra"]), chat)
        #expect(memory.remembered?.controls.guest == true)
        #expect(memory.remembered?.controls.model == "GPT-6.1 Terra")
    }

    @Test func aGuestsDraftComesBackSoTheStartWillNotBeEmpty() throws {
        memory.confirm(try controls(["guest": true]), chat)
        memory.confirm(try controls(["guest": true, "text": "Entwurf", "mark": false, "newChat": true]), chat)
        #expect(memory.remembered == nil)
    }

    @Test(arguments: [
        "", "none", "{}", #"{"language":"fr","model":"A","guest":false,"temporary":false}"#,
        #"{"language":"de","model":"","guest":false,"temporary":false}"#,
        #"{"language":"de","guest":false,"temporary":false}"#,
        #"{"language":"de","model":"A","providers":"\#(String(repeating: "x", count: 300))","guest":false,"temporary":false}"#,
        #"{"language":"de","model":"\#(String(repeating: "x", count: 9000))","guest":false,"temporary":false}"#,
    ])
    func whatCannotBeDrawnCountsAsNothing(_ stored: String) {
        store.values["consens.start.v1"] = stored
        #expect(memory.remembered == nil)
    }
}
