import Testing
import UIKit

@testable import Consens

@MainActor @Suite struct ChatMenuTests {
    @Test func aSelectionAndAnUnavailableOptionKeepTheirNativeStates() throws {
        let json = """
            [{"title":"Modell","detail":"A","children":[
              {"title":"A","checked":true,"run":0},{"title":"B","disabled":true,"run":1}
            ]}]
            """
        let entries = try #require(ChatMenuEntry.decode(json))
        let menu = try #require(entries.first?.element { _ in } as? UIMenu)
        #expect(menu.subtitle == "A")
        #expect(menu.children.count == 2)
        #expect((menu.children.first as? UIAction)?.state == .on)
        #expect((menu.children.last as? UIAction)?.attributes.contains(.disabled) == true)
    }

    @Test func whatCannotBeUndoneIsRed() throws {
        let entries = try #require(
            ChatMenuEntry.decode(
                #"[{"title":"Löschen","destructive":true,"run":0},{"title":"Teilen","run":1}]"#))
        let rows = entries.map { $0.element { _ in } as? UIAction }
        #expect(rows[0]?.attributes == .destructive)
        #expect(rows[1]?.attributes == [])
    }

    @Test func aModelCarriesItsMakersMarkAtTheSizeOfARow() throws {
        let entries = try #require(
            ChatMenuEntry.decode(
                #"[{"title":"Opus","mark":"anthropic","run":0},{"title":"New","mark":"nobody","run":1}]"#))
        let image = try #require(entries[0].element { _ in }.image)
        #expect(image.size == CGSize(width: 22, height: 22))
        #expect(entries[0].element { _ in }.image === image)
        #expect(entries[1].element { _ in }.image == nil)
    }

    @Test func noMissingTargetExcessiveDepthOrNegativeIndex() {
        let action = #"{"title":"Choose","run":2}"#
        let nested =
            String(repeating: #"{"section":true,"children":["#, count: 8) + action
            + String(repeating: "]}", count: 8)
        #expect(ChatMenuEntry.decode("[\(nested)]") == nil)
        #expect(ChatMenuEntry.decode(#"[{"title":"No action"}]"#) == nil)
        #expect(ChatMenuEntry.decode(#"[{"title":"No action","run":-1}]"#) == nil)
        #expect(ChatMenuEntry.decode(#"[{"title":"Choose","run":0,"children":[]}]"#) == nil)
    }
}
