import Foundation

/// A running answer on the Lock Screen and in the Dynamic Island
/// (docs/ios-app.md, "Live-Anzeige"). The app starts it, the server's
/// messages change and end it (app/services/live_activity.py). It says what
/// the Agent does in one word and never what the chat is about.
public struct RunActivity: Codable, Hashable, Sendable {
    public enum State: String, Codable, Hashable, Sendable {
        case working, waiting
    }

    /// As the server sends it in `content-state`.
    public struct ContentState: Codable, Hashable, Sendable {
        public let state: State

        public init(state: State) { self.state = state }
    }

    /// How long the first content holds. The server confirms the display with
    /// a message of its own at once; one it never heard of says no more after
    /// this than that there is a chat.
    public static let unconfirmed: TimeInterval = 60

    public let chat: String
    public let since: Date

    public init(chat: String, since: Date) {
        self.chat = chat
        self.since = since
    }

    /// What the clock counts through. iOS ends an activity after eight hours.
    public var clock: ClosedRange<Date> { since...since.addingTimeInterval(8 * 60 * 60) }
}

#if os(iOS)
    import ActivityKit

    extension RunActivity: ActivityAttributes {}
#endif

/// `since` is the page's clock for the run, in milliseconds.
public enum LiveActivityRequest: Equatable, Sendable {
    case start(RunActivity)
    case end(chat: String)
}
