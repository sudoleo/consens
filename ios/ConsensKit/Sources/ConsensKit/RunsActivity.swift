import Foundation

/// All running answers of the account in one display on the Lock Screen and
/// in the Dynamic Island (docs/ios-app.md, "Live-Anzeige"). The app or a
/// message of the server starts it, the server's messages change and end it
/// (app/services/live_board.py). It names the chats and says how each stands,
/// and nothing that is said in one.
///
/// The server names this type in the message that starts one.
public struct RunsActivity: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, CaseIterable, Sendable {
        /// In the order of what the person has to know first.
        case waiting, working, failed, done

        /// Something still goes on, so what is said of it can grow old.
        public var active: Bool { self == .waiting || self == .working }
    }

    /// One line of the list.
    public struct Chat: Codable, Hashable, Identifiable, Sendable {
        public let id: String
        /// The beginning of its name. "" while it has none.
        public let name: String
        public let state: Kind

        public init(id: String, name: String = "", state: Kind) {
            self.id = id
            self.name = name
            self.state = state
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            self.init(
                id: try values.decode(String.self, forKey: .id),
                name: (try? values.decode(String.self, forKey: .name)) ?? "",
                state: try values.decode(Kind.self, forKey: .state))
        }
    }

    /// One a later server says otherwise costs only its own line.
    private struct Readable: Decodable {
        let chat: Chat?

        init(from decoder: any Decoder) throws {
            chat = (try? Chat(from: decoder)).flatMap { ChatID.isValid($0.id) ? $0 : nil }
        }
    }

    /// As the server sends it in `content-state`. iOS drops a message it
    /// cannot decode, silently, and the app stays installed for months: what
    /// is missing or new counts as nothing.
    public struct ContentState: Codable, Hashable, Sendable {
        public let working: Int
        public let waiting: Int
        public let done: Int
        public let failed: Int
        /// The first of them, in the server's order. Without any the numbers are shown.
        public let chats: [Chat]
        /// What a tap opens that meets no line.
        public let chat: String?
        /// Since when the only run works, in Unix seconds. iOS reads the
        /// message with JSONDecoder's own settings, whose dates count from 2001.
        public let since: Double?

        public init(
            working: Int = 0, waiting: Int = 0, done: Int = 0, failed: Int = 0, chats: [Chat] = [],
            chat: String? = nil, since: Double? = nil
        ) {
            self.working = working
            self.waiting = waiting
            self.done = done
            self.failed = failed
            self.chats = chats
            self.chat = chat
            self.since = since
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            func count(_ key: CodingKeys) -> Int { max(0, (try? values.decode(Int.self, forKey: key)) ?? 0) }
            self.init(
                working: count(.working), waiting: count(.waiting), done: count(.done), failed: count(.failed),
                chats: ((try? values.decode([Readable].self, forKey: .chats)) ?? []).compactMap(\.chat),
                chat: (try? values.decode(String.self, forKey: .chat)).flatMap { ChatID.isValid($0) ? $0 : nil },
                since: (try? values.decode(Double.self, forKey: .since)).flatMap { $0 > 0 ? $0 : nil })
        }

        public func count(_ kind: Kind) -> Int {
            switch kind {
            case .waiting: waiting
            case .working: working
            case .failed: failed
            case .done: done
            }
        }

        /// What there is, the first of it large and the others below it.
        public var kinds: [Kind] { Kind.allCases.filter { count($0) > 0 } }

        /// Something still goes on, so what this says can grow old.
        public var active: Bool { working + waiting > 0 }

        /// How many there are beside the first ``lines``.
        public func more(than lines: Int) -> Int {
            max(working + waiting + failed + done, chats.count) - min(lines, chats.count)
        }

        /// What the clock counts through. iOS ends an activity after eight hours.
        public var clock: ClosedRange<Date>? {
            guard active, let since else { return nil }
            let began = Date(timeIntervalSince1970: since)
            return began...began.addingTimeInterval(8 * 60 * 60)
        }
    }

    /// How long the content the app starts one with holds. The server
    /// confirms it with a message of its own at once.
    public static let unconfirmed: TimeInterval = 60

    /// Made by whoever started it: the server, in its message, or the app.
    /// With it the app tells the server where the display is, as it has no
    /// sign-in of its own.
    public let key: String

    public init(key: String) { self.key = key }

    /// 32 random bytes in the letters of an address, as the server makes them.
    public static func newKey() -> String {
        Data((0..<32).map { _ in UInt8.random(in: .min ... .max) }).base64EncodedString()
            .replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
    }

    /// Tells the server where a display is.
    public static func handover(
        key: String, token: String, environment: PushEnvironment, at config: AppConfig
    ) throws -> URLRequest {
        var request = URLRequest(url: config.origin.appending(path: "api/push/live"), timeoutInterval: 6)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode([
            "key": key, "token": token, "environment": environment.rawValue,
        ])
        return request
    }
}

#if os(iOS)
    import ActivityKit

    extension RunsActivity: ActivityAttributes {}
#endif

/// What the page asks about the one display.
public enum LiveRunsRequest: Equatable, Sendable {
    /// For the run it has just begun. One that stands stays.
    case start(RunsActivity.ContentState)
    case end
    /// Where the server can start one while the app is closed.
    case address
}
