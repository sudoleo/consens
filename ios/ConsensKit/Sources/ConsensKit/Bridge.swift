import Foundation
import UniformTypeIdentifiers

/// The one contract between the web app and the shell (docs/ios-app.md,
/// "Brücke"). The page sees `window.consensNative` (version and
/// capabilities) and posts requests to `webkit.messageHandlers.consens`;
/// static/js/native-bridge.js wraps both as `App.native`.
///
/// Apps stay installed on old versions for months while the web changes
/// daily, so the page only ever asks for a capability, never for a version
/// of the app, and a capability is never taken away without a new
/// `version`.
public enum Bridge {
    public static let version = 1
    public static let handlerName = "consens"
    /// Where a `web-sign-in` ends (APP_SCHEME in app/core/oauth_callback.py).
    /// Only the sheet listens for it; the app registers no URL type.
    public static let signInScheme = "consens-sign-in"
    /// What one save-file may carry once decoded. It travels as base64
    /// through WebKit's message channel and sits in memory twice.
    public static let maxFileBytes = 64 * 1024 * 1024
    /// A shared text is a passage or an answer, not a file: a whole answer
    /// fits many times over. Larger goes as a file (`save-file`).
    public static let maxShareText = 200_000
    public static let maxShareTitle = 1_000
    /// The most files one pick may ask for. The page takes two per message;
    /// the bound keeps a request from asking the app to read without end.
    public static let maxPickCount = 10
    /// The largest file read for the page when iOS opens it with the app;
    /// the page itself takes less and says so (attachments.js).
    public static let maxOpenedBytes = 15 * 1024 * 1024
}

public enum Capability: String, CaseIterable, Codable, Sendable {
    case appearance
    /// `appearance` also takes `system`: the page follows the phone.
    case appearanceSystem = "appearance-system"
    /// The "…" of the open chat, a fourth menu beside those of `chat-menus`.
    case chatActions = "chat-actions"
    case chatControls = "chat-controls"
    /// A page action can take over the editor without replacing the header.
    case chatHeader = "chat-header"
    case chatHelpers = "chat-helpers"
    /// The shell requests the current system menu on demand from the page.
    case chatMenus = "chat-menus"
    case chatPlan = "chat-plan"
    case chatScroll = "chat-scroll"
    /// What the user may write next, in grey in the empty field, and the
    /// arrow that takes it. Not a request: `chat-controls` carries the words.
    case chatSuggestion = "chat-suggestion"
    /// The recorder stays in the page. Only its three buttons are native.
    case chatVoice = "chat-voice"
    /// iOS' own search in the page: the bar above the keyboard, its count
    /// and its marks.
    case find
    case haptics
    /// Not a request: the app tells the page about its keyboard before it
    /// moves (`KeyboardMotion`), as a `consens-native:keyboard` event.
    case keyboard
    case launchDictation = "launch-dictation"
    /// A running answer on the Lock Screen (`RunActivity`). Its address goes
    /// to the server, which alone can end it while the app sleeps.
    case liveActivity = "live-activity"
    /// All running answers of the account in one display (`RunsActivity`),
    /// which the server can also start while the app is closed.
    case liveRuns = "live-runs"
    /// The shell declares microphone use. WebKit handles capture and permission.
    case microphone
    case navigation
    case openExternal = "open-external"
    /// Files from the camera, the photo library or Files, as the page names
    /// them: WebKit tells the app neither an input's `accept` nor its
    /// `capture`, so an `<input type="file">` can only open the same choice.
    case pickFiles = "pick-files"
    /// Notifications while the app is closed (`PushRequest`). The page signs
    /// the phone on at the server with the address it gets here.
    case push
    /// The page has painted its first finished frame; the app's cover goes.
    case ready
    case saveFile = "save-file"
    case share
    /// What other apps shared waits in the app until an account can take it.
    /// The app says so with `consens-native:enter` (`Entrance.shared`).
    case sharedItems = "shared-items"
    case signInApple = "sign-in.apple"
    case signInGoogle = "sign-in.google"
    /// Not a request: the app tells the page whether to do without glass
    /// (`Transparency`), as a `consens-native:transparency` event.
    case transparency
    /// The sign-in page of a service the person connects, in Safari's sheet.
    case webSignIn = "web-sign-in"
    /// The admin page connects the owner's widget: it hands the app a token
    /// for the widget's figures (`WidgetAccessRequest`).
    case widgetAccess = "widget-access"
}

/// What the page is told before its first script runs.
public struct BridgeManifest: Codable, Equatable, Sendable {
    public let version: Int
    public let capabilities: [Capability]
    /// Points above the safe area. The field reserves the same space before its first paint.
    public let tabBarHeight: Int

    public static let current = BridgeManifest(
        version: Bridge.version,
        capabilities: Capability.allCases.sorted { $0.rawValue < $1.rawValue },
        tabBarHeight: 60
    )

    /// The script that defines `window.consensNative`, frozen and not
    /// writable, so no script of the page can pretend to more.
    public func injectionScript() throws -> String {
        let json = String(decoding: try JSONEncoder.canonical.encode(self), as: UTF8.self)
        return """
            (() => {
              const manifest = \(json);
              Object.freeze(manifest.capabilities);
              Object.defineProperty(window, "consensNative", { value: Object.freeze(manifest) });
            })();
            """
    }
}

/// Only the page knows when a growing answer should carry the reader.
/// Coordinates are document pixels at the non-zooming app viewport.
public struct ChatScrollRequest: Decodable, Equatable, Sendable {
    public enum Action: String, Decodable, Sendable {
        case send, follow, stop
    }

    public let channel: String
    public let action: Action
    public let top: Int?

    var valid: Bool {
        guard (1...100).contains(channel.utf8.count) else { return false }
        if action == .stop { return top == nil }
        return (0...Int(Int32.max)).contains(top ?? -1)
    }
}

/// What the page asked for, checked.
public enum BridgeCommand: Equatable, Sendable {
    case saveFile(SharedFile)
    case openExternal(URL)
    /// The page's theme, which the status bar and the native sheets follow.
    case appearance(Appearance)
    /// Apple's own sheet, for signing in and to end Apple's tokens with the account.
    case signInWithApple
    /// Google's sign-in, which Google refuses inside the web view.
    case signInWithGoogle
    case webSignIn(URL)
    /// A moment the person should feel, as a tap of the Taptic Engine.
    case haptic(HapticKind)
    case navigation(AppNavigation)
    case chatControls(ChatControls)
    case chatScroll(ChatScrollRequest)
    case launchDictation(LaunchDictationRequest)
    /// Text and a link for iOS's share sheet.
    case share(SharedContent)
    /// The page stands as it will stay: the cover over it can go.
    case find
    case ready
    /// One of the app's pickers at once, the files read for the page.
    case pickFiles(FilePick)
    case widgetAccess(WidgetAccessRequest)
    case sharedItems(SharedItemsRequest)
    case push(PushRequest)
    case liveActivity(LiveActivityRequest)
    case liveRuns(LiveRunsRequest)
}

/// `take` hands over the oldest drop and keeps it, so that a page that goes
/// away in between loses nothing. `done` removes it, `clear` all of them.
public enum SharedItemsRequest: Equatable, Sendable {
    case take
    case done(String)
    case clear
}

/// What the admin page asks about the widget's access. The token goes one
/// way only: the page can hand one over and learn its `OpsToken.id`, never
/// read it back.
public enum WidgetAccessRequest: Equatable, Sendable {
    case status
    case connect(OpsToken)
    case disconnect
}

/// The preference belongs to one account on this phone. Only `begin` can
/// consume the launch, and only the system can authorize the microphone.
public struct LaunchDictationRequest: Decodable, Equatable, Sendable {
    public enum Action: String, Decodable, Sendable {
        case status, enable, disable, begin
    }

    public let action: Action
    public let account: String
}

/// The picker a pick opens.
public enum FileSource: String, Codable, Sendable {
    case camera
    case photos
    case files
}

public struct FilePick: Equatable, Sendable {
    public let source: FileSource
    /// How many files the page still takes. The photo library stops there;
    /// Files cannot, and the page says what does not fit.
    public let count: Int
    /// A larger file comes without its bytes (`PickedFile.data`).
    public let maxBytes: Int

    public init(source: FileSource, count: Int, maxBytes: Int) {
        self.source = source
        self.count = count
        self.maxBytes = maxBytes
    }
}

/// A picked file as the page receives it. `data` is base64 and absent for a
/// file over the pick's `maxBytes`: its name and size are enough for the
/// page to say it is too large, and it does not cross the bridge for that.
public struct PickedFile: Codable, Equatable, Sendable {
    public let name: String
    public let mime: String
    public let size: Int
    public let data: String?

    public init(name: String, mime: String, size: Int, data: String?) {
        self.name = name
        self.mime = mime
        self.size = size
        self.data = data
    }

    /// Reads a copy the picker made. The media type comes from the
    /// extension, as a browser's file input reports it.
    public static func read(_ url: URL, maxBytes: Int) throws -> PickedFile {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        let name = FileName.safe(url.lastPathComponent)
        let mime = mime(of: name)
        guard size <= maxBytes else { return PickedFile(name: name, mime: mime, size: size, data: nil) }
        let bytes = try Data(contentsOf: url)
        return PickedFile(name: name, mime: mime, size: bytes.count, data: bytes.base64EncodedString())
    }

    static func mime(of name: String) -> String {
        UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    }

    var webObject: [String: Any] {
        var item: [String: Any] = ["name": name, "mime": mime, "size": size]
        if let data { item["data"] = data }
        return item
    }
}

/// What was picked, as the page hears it the moment the picker closes. The
/// files follow with the reply: converting photos takes a while longer, and
/// until then the page already shows their places.
public struct PickedNames: Equatable, Sendable {
    public static let eventName = "consens-native:picked"

    public let names: [String]

    /// The names the files will have in the reply, in its order.
    public init(_ names: [String]) {
        self.names = names.map(FileName.safe)
    }

    public var detail: [String: Any] {
        ["files": names.map { ["name": $0, "mime": PickedFile.mime(of: $0)] }]
    }
}

public enum Appearance: String, Codable, Sendable {
    case light
    case dark
    case system
}

/// Only the page knows which surface is in front. A tap requests a change;
/// the tab bar follows the resulting screen, including changes by swipe.
public struct AppNavigation: Decodable, Equatable, Sendable {
    public enum Tab: String, CaseIterable, Decodable, Sendable {
        case history, chat, watches, profile
    }

    public enum Language: String, Codable, Sendable {
        case en, de
    }

    public static let eventName = "consens-native:navigate"
    public let tab: Tab
    public let visible: Bool
    public let language: Language
}

/// The moments the page may mark. `selection`: a choice changed; `light`:
/// a switch, a sheet that snaps; `medium`: sending; the rest as their names.
public enum HapticKind: String, CaseIterable, Codable, Sendable {
    case selection
    case light
    case medium
    case success
    case warning
    case error
}

/// What the share sheet offers, as `navigator.share` takes it: a text or a
/// link (or both), and a title that names them (the subject of a mail).
/// The link is only ever a web address.
public struct SharedContent: Equatable, Sendable {
    public let title: String?
    public let text: String?
    public let url: URL?

    public init(title: String?, text: String?, url: URL?) {
        self.title = title
        self.text = text
        self.url = url
    }
}

public struct SharedFile: Equatable, Sendable {
    public let name: String
    public let mime: String
    public let data: Data

    public init(name: String, mime: String, data: Data) {
        self.name = name
        self.mime = mime
        self.data = data
    }

    /// The name to write it under. The share sheet knows a file by its
    /// extension, so a name without one gets the media type's.
    public var fileName: String {
        guard (name as NSString).pathExtension.isEmpty,
            let ext = UTType(mimeType: mime)?.preferredFilenameExtension
        else { return name }
        return name + "." + ext
    }
}

/// Why a request was refused. The raw values are what the page receives.
public enum BridgeFailure: String, Error, Codable, Sendable {
    /// A field is missing, malformed or not allowed.
    case invalid
    /// This app does not know the request's version or type.
    case unsupported
    /// The file is larger than `Bridge.maxFileBytes`.
    case tooLarge = "too-large"
    /// iOS could not do it (no app for the link, the file could not be written).
    case failed
    /// It did not come from consens itself: another frame or another origin.
    case forbidden
    /// The person stopped it: closed the sign-in page or declined there.
    case cancelled
}

public enum BridgeRequest {
    /// Decodes and checks one message body, as JSON.
    public static func decode(_ json: Data) -> Result<BridgeCommand, BridgeFailure> {
        let decoder = JSONDecoder()
        guard let envelope = try? decoder.decode(Envelope.self, from: json) else { return .failure(.invalid) }
        guard envelope.v == Bridge.version else { return .failure(.unsupported) }
        switch envelope.type {
        case Capability.saveFile.rawValue:
            guard let payload = try? decoder.decode(Body<SaveFilePayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        case Capability.openExternal.rawValue:
            guard let payload = try? decoder.decode(Body<OpenExternalPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        case Capability.appearance.rawValue:
            guard let payload = try? decoder.decode(Body<AppearancePayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return .success(.appearance(payload.scheme))
        case Capability.signInApple.rawValue:
            guard (try? decoder.decode(Body<Nothing>.self, from: json)) != nil else { return .failure(.invalid) }
            return .success(.signInWithApple)
        case Capability.signInGoogle.rawValue:
            guard (try? decoder.decode(Body<Nothing>.self, from: json)) != nil else { return .failure(.invalid) }
            return .success(.signInWithGoogle)
        case Capability.webSignIn.rawValue:
            guard let payload = try? decoder.decode(Body<OpenExternalPayload>.self, from: json).payload,
                let url = WebAddress.parse(payload.url), url.scheme?.lowercased() == "https"
            else { return .failure(.invalid) }
            return .success(.webSignIn(url))
        case Capability.haptics.rawValue:
            guard let payload = try? decoder.decode(Body<HapticPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return .success(.haptic(payload.kind))
        case Capability.navigation.rawValue:
            guard let navigation = try? decoder.decode(Body<AppNavigation>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return .success(.navigation(navigation))
        case Capability.chatControls.rawValue:
            guard let controls = try? decoder.decode(Body<ChatControls>.self, from: json).payload, controls.valid else {
                return .failure(.invalid)
            }
            return .success(.chatControls(controls))
        case Capability.chatScroll.rawValue:
            guard let request = try? decoder.decode(Body<ChatScrollRequest>.self, from: json).payload,
                request.valid
            else { return .failure(.invalid) }
            return .success(.chatScroll(request))
        case Capability.launchDictation.rawValue:
            guard let request = try? decoder.decode(Body<LaunchDictationRequest>.self, from: json).payload,
                (1...128).contains(request.account.count),
                !request.account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { return .failure(.invalid) }
            return .success(.launchDictation(request))
        case Capability.share.rawValue:
            guard let payload = try? decoder.decode(Body<SharePayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        case Capability.ready.rawValue:
            guard (try? decoder.decode(Body<Nothing>.self, from: json)) != nil else { return .failure(.invalid) }
            return .success(.ready)
        case Capability.find.rawValue:
            guard (try? decoder.decode(Body<Nothing>.self, from: json)) != nil else { return .failure(.invalid) }
            return .success(.find)
        case Capability.pickFiles.rawValue:
            guard let payload = try? decoder.decode(Body<PickFilesPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        case Capability.widgetAccess.rawValue:
            guard let payload = try? decoder.decode(Body<WidgetAccessPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        case Capability.sharedItems.rawValue:
            guard let payload = try? decoder.decode(Body<SharedItemsPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        case Capability.push.rawValue:
            guard let payload = try? decoder.decode(Body<PushPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return .success(.push(payload.action))
        case Capability.liveActivity.rawValue:
            guard let payload = try? decoder.decode(Body<LiveActivityPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        case Capability.liveRuns.rawValue:
            guard let payload = try? decoder.decode(Body<LiveRunsPayload>.self, from: json).payload else {
                return .failure(.invalid)
            }
            return payload.command()
        default:
            // `keyboard` is the app's to send, never the page's to ask.
            return .failure(.unsupported)
        }
    }

    private struct Envelope: Decodable {
        let v: Int
        let type: String
    }

    private struct Body<Payload: Decodable>: Decodable {
        let payload: Payload
    }

    private struct SaveFilePayload: Decodable {
        let name: String
        let mime: String
        let data: String

        func command() -> Result<BridgeCommand, BridgeFailure> {
            // Base64 is a third longer than what it carries.
            guard data.utf8.count / 4 * 3 <= Bridge.maxFileBytes + 2 else { return .failure(.tooLarge) }
            guard MediaType.isValid(mime), let bytes = Data(base64Encoded: data) else { return .failure(.invalid) }
            guard bytes.count <= Bridge.maxFileBytes else { return .failure(.tooLarge) }
            return .success(.saveFile(SharedFile(name: FileName.safe(name), mime: mime.lowercased(), data: bytes)))
        }
    }

    private struct Nothing: Decodable {}

    private struct AppearancePayload: Decodable {
        let scheme: Appearance
    }

    private struct OpenExternalPayload: Decodable {
        let url: String

        func command() -> Result<BridgeCommand, BridgeFailure> {
            guard let parsed = WebAddress.parse(url) else { return .failure(.invalid) }
            return .success(.openExternal(parsed))
        }
    }

    private struct HapticPayload: Decodable {
        let kind: HapticKind
    }

    private struct PickFilesPayload: Decodable {
        let source: FileSource
        let count: Int
        let maxBytes: Int

        func command() -> Result<BridgeCommand, BridgeFailure> {
            guard (1...Bridge.maxPickCount).contains(count), (1...Bridge.maxFileBytes).contains(maxBytes) else {
                return .failure(.invalid)
            }
            return .success(.pickFiles(FilePick(source: source, count: count, maxBytes: maxBytes)))
        }
    }

    private struct WidgetAccessPayload: Decodable {
        let action: String
        let token: String?

        func command() -> Result<BridgeCommand, BridgeFailure> {
            switch (action, token) {
            case ("status", nil): .success(.widgetAccess(.status))
            case ("disconnect", nil): .success(.widgetAccess(.disconnect))
            case ("connect", let value?):
                OpsToken(value).map { .success(.widgetAccess(.connect($0))) } ?? .failure(.invalid)
            default: .failure(.invalid)
            }
        }
    }

    private struct SharedItemsPayload: Decodable {
        let action: String
        let id: String?

        func command() -> Result<BridgeCommand, BridgeFailure> {
            switch (action, id) {
            case ("take", nil): .success(.sharedItems(.take))
            case ("done", let id?) where (1...100).contains(id.count): .success(.sharedItems(.done(id)))
            case ("clear", nil): .success(.sharedItems(.clear))
            default: .failure(.invalid)
            }
        }
    }

    private struct PushPayload: Decodable {
        let action: PushRequest
    }

    private struct LiveActivityPayload: Decodable {
        let action: String
        let chat: String
        let since: Double?

        func command() -> Result<BridgeCommand, BridgeFailure> {
            guard ChatID.isValid(chat) else { return .failure(.invalid) }
            switch (action, since) {
            case ("start", let since?) where since > 0:
                let began = min(Date(timeIntervalSince1970: since / 1000), .now)
                return .success(.liveActivity(.start(RunActivity(chat: chat, since: began))))
            case ("end", nil): return .success(.liveActivity(.end(chat: chat)))
            default: return .failure(.invalid)
            }
        }
    }

    private struct LiveRunsPayload: Decodable {
        let action: String
        let chat: String?
        let since: Double?

        func command() -> Result<BridgeCommand, BridgeFailure> {
            switch (action, chat, since) {
            case ("start", let chat?, let since?) where ChatID.isValid(chat) && since > 0:
                let began = min(since / 1000, Date.now.timeIntervalSince1970)
                return .success(
                    .liveRuns(.start(RunsActivity.ContentState(working: 1, chat: chat, since: began))))
            case ("end", nil, nil): return .success(.liveRuns(.end))
            case ("address", nil, nil): return .success(.liveRuns(.address))
            default: return .failure(.invalid)
            }
        }
    }

    private struct SharePayload: Decodable {
        let title: String?
        let text: String?
        let url: String?

        func command() -> Result<BridgeCommand, BridgeFailure> {
            let title = title.flatMap(Self.filled)
            let text = text.flatMap(Self.filled)
            var link: URL?
            if let url = url.flatMap(Self.filled) {
                guard let parsed = WebAddress.parse(url) else { return .failure(.invalid) }
                link = parsed
            }
            // A title alone is nothing to share.
            guard text != nil || link != nil else { return .failure(.invalid) }
            guard (title?.count ?? 0) <= Bridge.maxShareTitle, (text?.count ?? 0) <= Bridge.maxShareText else {
                return .failure(.tooLarge)
            }
            return .success(.share(SharedContent(title: title, text: text, url: link)))
        }

        private static func filled(_ value: String) -> String? {
            value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : value
        }
    }
}

/// An address the app hands on: only `http(s)` with a host, never a script,
/// a file or an app's own scheme.
enum WebAddress {
    static func parse(_ value: String) -> URL? {
        guard let parsed = URL(string: value), let scheme = parsed.scheme?.lowercased(),
            scheme == "https" || scheme == "http", parsed.host?.isEmpty == false
        else { return nil }
        return parsed
    }
}

/// The answer to one request. `completed` says whether the person went
/// through with it (a share sheet can be dismissed); it is absent where
/// there is nothing to decide. `idToken` is Google's or Apple's, for the page to
/// sign in to Firebase with; `nonce`, `code` and `name` come with Apple's.
/// `callback` is the address a `web-sign-in` ended at, for the page to redeem. `files` are a pick's, empty when the person closed
/// the picker. `connected` and `tokenId` say whether the widget holds a
/// token for this origin, and which. `id`, `text` and `files` are a drop's.
/// `permission`, `token` and `environment` are about notifications, where
/// `connected` says whether this phone is signed on at Apple.
public struct BridgeReply: Codable, Equatable, Sendable {
    public let ok: Bool
    public let completed: Bool?
    public let idToken: String?
    public let callback: URL?
    public let files: [PickedFile]?
    public let connected: Bool?
    public let tokenId: String?
    public let id: String?
    public let text: String?
    public let permission: PushPermission?
    public let token: String?
    public let environment: PushEnvironment?
    public let key: String?
    public let nonce: String?
    public let code: String?
    public let name: String?
    public let error: BridgeFailure?

    private init(
        ok: Bool, completed: Bool? = nil, idToken: String? = nil, callback: URL? = nil, files: [PickedFile]? = nil,
        connected: Bool? = nil, tokenId: String? = nil, id: String? = nil, text: String? = nil,
        permission: PushPermission? = nil, token: String? = nil, environment: PushEnvironment? = nil,
        key: String? = nil, nonce: String? = nil, code: String? = nil, name: String? = nil,
        error: BridgeFailure? = nil
    ) {
        self.ok = ok
        self.completed = completed
        self.idToken = idToken
        self.callback = callback
        self.files = files
        self.connected = connected
        self.tokenId = tokenId
        self.id = id
        self.text = text
        self.permission = permission
        self.token = token
        self.environment = environment
        self.key = key
        self.nonce = nonce
        self.code = code
        self.name = name
        self.error = error
    }

    public static func done(completed: Bool? = nil) -> BridgeReply {
        BridgeReply(ok: true, completed: completed)
    }

    public static func signedIn(idToken: String) -> BridgeReply {
        BridgeReply(ok: true, idToken: idToken)
    }

    public static func signedIn(_ apple: AppleSignIn.Grant) -> BridgeReply {
        BridgeReply(ok: true, idToken: apple.idToken, nonce: apple.nonce, code: apple.code, name: apple.name)
    }

    public static func signedIn(callback: URL) -> BridgeReply {
        BridgeReply(ok: true, callback: callback)
    }

    public static func picked(_ files: [PickedFile]) -> BridgeReply {
        BridgeReply(ok: true, files: files)
    }

    /// The widget's access: connected with the id of the token it holds,
    /// or not connected.
    public static func widgetAccess(tokenId: String?) -> BridgeReply {
        BridgeReply(ok: true, connected: tokenId != nil, tokenId: tokenId)
    }

    /// The oldest drop, or none.
    public static func shared(_ items: SharedItems?) -> BridgeReply {
        BridgeReply(ok: true, files: items?.files, id: items?.id, text: items?.text)
    }

    public static func push(_ permission: PushPermission, registered: Bool) -> BridgeReply {
        BridgeReply(ok: true, connected: registered, permission: permission)
    }

    /// The phone's address at Apple, or that of a display with its key, for
    /// the server.
    public static func registered(token: String, environment: PushEnvironment, key: String? = nil) -> BridgeReply {
        BridgeReply(ok: true, token: token, environment: environment, key: key)
    }

    public static func refused(_ failure: BridgeFailure) -> BridgeReply {
        BridgeReply(ok: false, error: failure)
    }

    /// WebKit takes an object. A round trip through JSON would serialize
    /// and parse every base64 photo again while the picker animates away.
    public var webObject: [String: Any] {
        var result: [String: Any] = ["ok": ok]
        if let completed { result["completed"] = completed }
        if let idToken { result["idToken"] = idToken }
        if let callback { result["callback"] = callback.absoluteString }
        if let connected { result["connected"] = connected }
        if let tokenId { result["tokenId"] = tokenId }
        if let id { result["id"] = id }
        if let text { result["text"] = text }
        if let permission { result["permission"] = permission.rawValue }
        if let token { result["token"] = token }
        if let environment { result["environment"] = environment.rawValue }
        if let key { result["key"] = key }
        if let nonce { result["nonce"] = nonce }
        if let code { result["code"] = code }
        if let name { result["name"] = name }
        if let error { result["error"] = error.rawValue }
        if let files {
            result["files"] = files.map(\.webObject)
        }
        return result
    }
}

enum MediaType {
    static func isValid(_ value: String) -> Bool {
        let parts = value.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2, value.count <= 255 else { return false }
        return parts.allSatisfy { part in
            !part.isEmpty && part.unicodeScalars.allSatisfy { allowed.contains($0) }
        }
    }

    private static let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "!#$&-^_.+"))
        .intersection(CharacterSet(charactersIn: Unicode.Scalar(UInt8(0x21))...Unicode.Scalar(UInt8(0x7E))))
}

/// A name iOS can write into a temporary folder and show in the share sheet.
public enum FileName {
    public static let fallback = "file"
    static let maxLength = 120

    public static func safe(_ name: String) -> String {
        let cleaned = String(
            String.UnicodeScalarView(
                name.unicodeScalars.map { forbidden.contains($0) ? "-" : $0 }
                    .filter { !CharacterSet.controlCharacters.contains($0) })
        )
        .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        guard !cleaned.isEmpty else { return fallback }
        guard cleaned.count > maxLength else { return cleaned }
        let ext = (cleaned as NSString).pathExtension
        let keep = ext.isEmpty || ext.count > 16 ? "" : "." + ext
        let stem = cleaned.dropLast(keep.count).prefix(maxLength - keep.count)
        return stem.trimmingCharacters(in: .whitespaces) + keep
    }

    /// The name of a picked photo as the page receives it: the library's
    /// own name with the extension of the type it was converted to.
    public static func picked(suggested: String?, as type: UTType) -> String {
        let name = safe(suggested ?? "photo")
        let ext = (name as NSString).pathExtension
        if !ext.isEmpty, UTType(filenameExtension: ext)?.conforms(to: type) == true { return name }
        guard let wanted = type.preferredFilenameExtension else { return name }
        return (ext.isEmpty ? name : (name as NSString).deletingPathExtension) + "." + wanted
    }

    private static let forbidden = CharacterSet(charactersIn: "/\\:")
}

extension JSONEncoder {
    /// Sorted keys, no escaped slashes: the same bytes every time, as the
    /// fixtures expect.
    static var canonical: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return encoder
    }
}
