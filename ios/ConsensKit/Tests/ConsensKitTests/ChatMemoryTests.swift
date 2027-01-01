import Foundation
import Testing

@testable import ConsensKit

@Suite struct ChatMemoryTests {
    private let store = Preferences()
    private var memory: ChatMemory { ChatMemory(store: store) }
    private let left = Date(timeIntervalSince1970: 1_800_000_000)

    @Test(arguments: [(0.0, true), (3599, true), (3600, false), (-5, false)])
    func aChatIsThereAgainForAnHour(after seconds: TimeInterval, there: Bool) {
        memory.leave("chat-1", at: left)
        #expect(memory.remembered(at: left + seconds) == (there ? "chat-1" : nil))
    }

    @Test(arguments: [nil, "", "not a chat", "a/b"])
    func leavingWithoutAChatForgetsTheOneBefore(chat: String?) {
        memory.leave("chat-1", at: left)
        memory.leave(chat, at: left)
        #expect(store.values.isEmpty)
    }

    @Test(arguments: ["", "chat-1", "soon chat-1", "1800000000 a/b"])
    func anythingElseIsNoChat(value: String) {
        store.values[ChatMemory.key] = value
        #expect(memory.remembered(at: left) == nil)
    }
}
