import Foundation
import Testing
import UniformTypeIdentifiers

@testable import ConsensKit

/// The bridge fixtures are shared with tests/js/native-bridge.test.mjs: what
/// the web posts there is what is decoded here.
@Suite struct BridgeTests {
    @Test func manifestMatchesTheFixture() throws {
        let fixture = try Fixture.json("manifest")
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder.canonical.encode(BridgeManifest.current))
        #expect(encoded as? NSDictionary == fixture as? NSDictionary)
    }

    @Test func injectionScriptCarriesTheManifest() throws {
        let script = try BridgeManifest.current.injectionScript()
        let manifest = try JSONSerialization.data(withJSONObject: Fixture.json("manifest"), options: [.sortedKeys])
        #expect(script.contains(String(decoding: manifest, as: UTF8.self)))
        #expect(script.contains(#"Object.defineProperty(window, "consensNative""#))
    }

    @Test func navigationSharesItsDestinationsAndEventWithThePage() throws {
        let fixture = try #require(try Fixture.json("navigation") as? [String: Any])
        #expect(AppNavigation.eventName == fixture["event"] as? String)
        #expect(AppNavigation.Tab.allCases.map(\.rawValue) == fixture["tabs"] as? [String])
        let data = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(data).get() == .navigation(.init(tab: .history, visible: true, language: .de)))
    }

    @Test func navigationRejectsUnknownScreensAndIncompleteState() throws {
        let invalid: [[String: Any]] = [
            ["tab": "unknown", "visible": true, "language": "de"],
            ["tab": "chat", "visible": "yes", "language": "de"],
            ["tab": "chat", "visible": false],
        ]
        for payload in invalid {
            let request = try JSONSerialization.data(withJSONObject: [
                "v": 1, "type": "navigation", "payload": payload,
            ])
            #expect(BridgeRequest.decode(request) == .failure(.invalid))
        }
    }

    @Test func onlyAChatDestinationOrACancellationCanDriveThePage() throws {
        let messages = try #require(try Fixture.json("chat-scroll") as? [[String: Any]])
        let expected: [ChatScrollRequest] = [
            .init(channel: "editor-a", action: .send, top: 5400),
            .init(channel: "editor-a", action: .follow, top: 5424),
            .init(channel: "editor-a", action: .stop, top: nil),
        ]
        #expect(messages.count == expected.count)
        for (message, request) in zip(messages, expected) {
            let data = try JSONSerialization.data(withJSONObject: message)
            #expect(try BridgeRequest.decode(data).get() == .chatScroll(request))
        }
        let invalid: [[String: Any]] = [
            ["channel": "", "action": "send", "top": 50],
            ["channel": "a", "action": "follow"],
            ["channel": "a", "action": "follow", "top": -1],
            ["channel": "a", "action": "send", "top": 1.25],
            ["channel": "a", "action": "jump", "top": 10],
            ["channel": "a", "action": "stop", "top": 0],
        ]
        for payload in invalid {
            let data = try JSONSerialization.data(withJSONObject: ["v": 1, "type": "chat-scroll", "payload": payload])
            #expect(BridgeRequest.decode(data) == .failure(.invalid))
        }
    }

    @Test func launchDictationRequiresAnAccountAndExplicitIntent() throws {
        let fixture = try #require(try Fixture.json("launch-dictation") as? [String: Any])
        let data = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(data).get() == .launchDictation(.init(action: .begin, account: "example")))
        for payload in [
            ["action": "begin"], ["action": "enable", "account": ""],
            ["action": "begin", "account": String(repeating: "x", count: 129)],
            ["action": "record", "account": "example"],
        ] {
            let request = try JSONSerialization.data(withJSONObject: [
                "v": 1, "type": "launch-dictation", "payload": payload,
            ])
            #expect(BridgeRequest.decode(request) == .failure(.invalid))
        }
    }

    @Test func chatControlsCarryOnlyOneVersionedDraft() throws {
        let fixture = try #require(try Fixture.json("chat-controls") as? [String: Any])
        let data = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        guard case .chatControls(let state) = try BridgeRequest.decode(data).get() else {
            Issue.record("Expected chat controls")
            return
        }
        let edit = try #require(fixture["edit"] as? [String: Any])
        #expect(state.visible && state.editable && state.submit == .send)
        #expect(state.language == .de && state.surface == .thread)
        #expect(state.channel == edit["channel"] as? String)
        #expect(state.revision == edit["revision"] as? Int)
        #expect(state.text == edit["text"] as? String)
        #expect(state.caret == edit["start"] as? Int)
        #expect(state.latestInset == 8)
        #expect(state.trayHeight == nil)
        #expect(state.submit(for: "Warum") == .send && state.submit(for: " \n") == .stop)
    }

    @Test func planIsBoundedAndBelongsToTheVisibleChat() throws {
        let fixture = try #require(try Fixture.json("chat-controls") as? [String: Any])
        var request = try #require(fixture["request"] as? [String: Any])
        var payload = try #require(request["payload"] as? [String: Any])
        let row = ["text": "Prüfen", "status": "in_progress", "label": "Läuft: Prüfen"]
        let plan: [String: Any] = [
            "key": "run", "height": 110, "gap": 8, "open": true,
            "summary": "Prüfen", "count": "0 / 1", "label": "Plan", "rows": [row],
        ]
        func decode(_ next: [String: Any]) throws -> Result<BridgeCommand, BridgeFailure> {
            payload["plan"] = next
            request["payload"] = payload
            return BridgeRequest.decode(try JSONSerialization.data(withJSONObject: request))
        }
        guard case .chatControls(let state) = try decode(plan).get() else {
            Issue.record("Expected chat controls")
            return
        }
        #expect(state.plan?.rows.first?.status == .active)
        let invalid: [String: Any] = [
            "key": "", "height": 401, "gap": -1, "open": false, "rows": Array(repeating: row, count: 21),
        ]
        for (key, value) in invalid {
            var next = plan
            next[key] = value
            #expect(try decode(next) == .failure(.invalid))
        }
        payload["surface"] = "start"
        #expect(try decode(plan) == .failure(.invalid))
    }

    @Test func anOlderPageDecidesTheButtonAlone() throws {
        let fixture = try #require(try Fixture.json("chat-controls") as? [String: Any])
        var request = try #require(fixture["request"] as? [String: Any])
        var payload = try #require(request["payload"] as? [String: Any])
        payload["blank"] = nil
        payload["written"] = nil
        request["payload"] = payload
        let data = try JSONSerialization.data(withJSONObject: request)
        guard case .chatControls(let state) = try BridgeRequest.decode(data).get() else {
            Issue.record("Expected chat controls")
            return
        }
        #expect(state.submit(for: "Warum") == .send && state.submit(for: "") == .send)
    }

    @Test func headerWithoutEditorCannotOfferEditingActions() throws {
        let fixture = try #require(try Fixture.json("chat-controls") as? [String: Any])
        var request = try #require(fixture["request"] as? [String: Any])
        var payload = try #require(request["payload"] as? [String: Any])
        payload["surface"] = "header"
        payload["submit"] = "disabled"
        for key in ["editable", "attach", "dictate"] { payload[key] = false }
        func decode(_ fields: [String: Any]) throws -> Result<BridgeCommand, BridgeFailure> {
            request["payload"] = fields
            return BridgeRequest.decode(try JSONSerialization.data(withJSONObject: request))
        }
        guard case .chatControls(let state) = try decode(payload).get() else {
            Issue.record("Expected header controls")
            return
        }
        #expect(state.showsHeader && !state.visible)
        let actions: [String: Any] = ["editable": true, "attach": true, "dictate": true, "submit": "send"]
        for (key, value) in actions {
            var invalid = payload
            invalid[key] = value
            #expect(try decode(invalid) == .failure(.invalid))
        }
    }

    @Test func recordingButtonsRequireTheRecorderAndAFreshKey() throws {
        let fixture = try #require(try Fixture.json("chat-controls") as? [String: Any])
        var request = try #require(fixture["request"] as? [String: Any])
        var payload = try #require(request["payload"] as? [String: Any])
        let key = UUID()
        func decode() throws -> Result<BridgeCommand, BridgeFailure> {
            request["payload"] = payload
            return BridgeRequest.decode(try JSONSerialization.data(withJSONObject: request))
        }
        payload["voice"] = ["key": key.uuidString, "phase": "recording"]
        #expect(try decode() == .failure(.invalid))
        payload["surface"] = "web"
        guard case .chatControls(let state) = try decode().get() else {
            Issue.record("Expected voice controls")
            return
        }
        #expect(state.voice?.key == key)
        #expect(state.voice?.canFinish == true)
        payload["voice"] = ["key": key.uuidString, "phase": "unknown"]
        #expect(try decode() == .failure(.invalid))
        payload["voice"] = ["key": "", "phase": "recording"]
        #expect(try decode() == .failure(.invalid))
    }

    @Test func chatControlsRejectUnknownActionsAndInvalidBounds() throws {
        let fixture = try #require(try Fixture.json("chat-controls") as? [String: Any])
        var request = try #require(fixture["request"] as? [String: Any])
        let original = try #require(request["payload"] as? [String: Any])
        let invalid: [String: Any] = [
            "surface": "unknown", "submit": "share", "language": "unknown", "channel": "", "revision": -1,
            "focus": -1, "caret": 99, "latestInset": -1, "pasteLimit": 0, "title": String(repeating: "x", count: 2049),
            "text": String(repeating: "🪐", count: 262145), "trayHeight": 1201,
        ]
        for (key, value) in invalid {
            var payload = original
            payload[key] = value
            request["payload"] = payload
            let data = try JSONSerialization.data(withJSONObject: request)
            #expect(BridgeRequest.decode(data) == .failure(.invalid), "Unexpected value accepted for \(key)")
        }
    }

    @Test func saveFileDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("save-file") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        let command = try BridgeRequest.decode(request).get()
        #expect(
            command
                == .saveFile(
                    SharedFile(
                        name: try #require(expected["name"]), mime: try #require(expected["mime"]),
                        data: Data(try #require(expected["text"]).utf8))))
    }

    @Test func openExternalDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("open-external") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(request).get() == .openExternal(try #require(URL(string: expected["url"]!))))
    }

    @Test func appearanceDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("appearance") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        let scheme = try #require(expected["scheme"].flatMap(Appearance.init(rawValue:)))
        #expect(try BridgeRequest.decode(request).get() == .appearance(scheme))
    }

    @Test func signInWithAppleDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("sign-in-apple") as? [String: Any])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(request).get() == .signInWithApple)
    }

    @Test func signInWithGoogleDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("sign-in-google") as? [String: Any])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(request).get() == .signInWithGoogle)
    }

    @Test func webSignInDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("web-sign-in") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        let url = try #require(expected["url"].flatMap(URL.init(string:)))
        #expect(try BridgeRequest.decode(request).get() == .webSignIn(url))
    }

    @Test func hapticsDecodeAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("haptics") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        let kind = try #require(expected["kind"].flatMap(HapticKind.init(rawValue:)))
        #expect(try BridgeRequest.decode(request).get() == .haptic(kind))
    }

    @Test(arguments: HapticKind.allCases)
    func everyHapticKindIsUnderstood(_ kind: HapticKind) throws {
        let request = try JSONSerialization.data(withJSONObject: [
            "v": 1, "type": "haptics", "payload": ["kind": kind.rawValue],
        ])
        #expect(try BridgeRequest.decode(request).get() == .haptic(kind))
    }

    @Test func shareDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("share") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(
            try BridgeRequest.decode(request).get()
                == .share(
                    SharedContent(
                        title: expected["title"], text: expected["text"], url: URL(string: expected["url"] ?? ""))))
    }

    @Test func sharesALinkAlone() throws {
        let request = try JSONSerialization.data(withJSONObject: [
            "v": 1, "type": "share", "payload": ["url": "https://consens.io/s/x", "title": " "],
        ])
        #expect(
            try BridgeRequest.decode(request).get()
                == .share(SharedContent(title: nil, text: nil, url: URL(string: "https://consens.io/s/x"))))
    }

    @Test func refusesATextLongerThanTheLimit() throws {
        let request = try JSONSerialization.data(withJSONObject: [
            "v": 1, "type": "share", "payload": ["text": String(repeating: "a", count: Bridge.maxShareText + 1)],
        ])
        #expect(BridgeRequest.decode(request) == .failure(.tooLarge))
    }

    @Test func findDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("find") as? [String: Any])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(request).get() == .find)
    }

    @Test func readyDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("ready") as? [String: Any])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(request).get() == .ready)
    }

    @Test func pickFilesDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("pick-files") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: Any])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        let source = try #require((expected["source"] as? String).flatMap(FileSource.init(rawValue:)))
        #expect(
            try BridgeRequest.decode(request).get()
                == .pickFiles(
                    FilePick(
                        source: source, count: try #require(expected["count"] as? Int),
                        maxBytes: try #require(expected["maxBytes"] as? Int))))
    }

    @Test(arguments: [FileSource.camera, .photos, .files])
    func everyPickerIsUnderstood(_ source: FileSource) throws {
        let request = try JSONSerialization.data(withJSONObject: [
            "v": 1, "type": "pick-files",
            "payload": ["source": source.rawValue, "count": Bridge.maxPickCount, "maxBytes": Bridge.maxFileBytes],
        ])
        #expect(
            try BridgeRequest.decode(request).get()
                == .pickFiles(FilePick(source: source, count: Bridge.maxPickCount, maxBytes: Bridge.maxFileBytes)))
    }

    @Test func widgetAccessDecodesAsTheFixtureSays() throws {
        let fixture = try #require(try Fixture.json("widget-access") as? [String: Any])
        let calls = try #require(fixture["calls"] as? [[String: Any]])
        let value = try #require(fixture["token"] as? String)
        let token = try #require(OpsToken(value))
        #expect(token.id == fixture["tokenId"] as? String)
        let commands = try calls.map { call in
            let request = try #require(call["request"])
            return try BridgeRequest.decode(try JSONSerialization.data(withJSONObject: request)).get()
        }
        #expect(commands == [.widgetAccess(.status), .widgetAccess(.connect(token)), .widgetAccess(.disconnect)])
    }

    @Test func sharedItemsDecodeAsTheFixtureSays() throws {
        let calls = try #require(try Fixture.json("shared-items") as? [[String: Any]])
        let commands = try calls.map { call in
            try BridgeRequest.decode(JSONSerialization.data(withJSONObject: try #require(call["request"]))).get()
        }
        #expect(
            commands == [.sharedItems(.take), .sharedItems(.done("001798000000000-A")), .sharedItems(.clear)])
    }

    @Test func pushDecodesAsTheFixtureSays() throws {
        let calls = try #require(try Fixture.json("push") as? [[String: Any]])
        let commands = try calls.map { call in
            try BridgeRequest.decode(JSONSerialization.data(withJSONObject: try #require(call["request"]))).get()
        }
        #expect(commands == [.push(.status), .push(.ask), .push(.register), .push(.unregister)])
    }

    @Test func liveActivityDecodesAsTheFixtureSays() throws {
        let calls = try #require(try Fixture.json("live-activity") as? [[String: Any]])
        let commands = try calls.map { call in
            try BridgeRequest.decode(JSONSerialization.data(withJSONObject: try #require(call["request"]))).get()
        }
        let since = min(Date(timeIntervalSince1970: 1_798_000_000), .now)
        guard case .liveActivity(.start(let shown)) = commands.first else {
            Issue.record("Expected a start")
            return
        }
        #expect(shown.chat == "chat_1-A" && abs(shown.since.timeIntervalSince(since)) < 1)
        #expect(commands.last == .liveActivity(.end(chat: "chat_1-A")))
    }

    @Test func liveRunsDecodeAsTheFixtureSays() throws {
        let calls = try #require(try Fixture.json("live-runs") as? [[String: Any]])
        let commands = try calls.map { call in
            try BridgeRequest.decode(JSONSerialization.data(withJSONObject: try #require(call["request"]))).get()
        }
        guard case .liveRuns(.start(let shown)) = commands.first, let since = shown.since else {
            Issue.record("Expected a start")
            return
        }
        #expect(abs(since - min(1_798_000_000, Date.now.timeIntervalSince1970)) < 1)
        #expect(shown == RunsActivity.ContentState(working: 1, chat: "chat_1-A", since: since))
        #expect(commands.dropFirst() == [.liveRuns(.end), .liveRuns(.address)])
    }

    @Test(arguments: try Fixture.refusals())
    func refusesWhatItCannotDo(_ refusal: Refusal) {
        #expect(BridgeRequest.decode(refusal.request) == .failure(refusal.failure), "\(refusal.why)")
    }

    @Test func refusesAFileLargerThanTheLimit() throws {
        let data = String(repeating: "A", count: (Bridge.maxFileBytes / 3 + 2) * 4)
        let request = try JSONSerialization.data(withJSONObject: [
            "v": 1, "type": "save-file",
            "payload": ["name": "big.bin", "mime": "application/octet-stream", "data": data],
        ])
        #expect(BridgeRequest.decode(request) == .failure(.tooLarge))
    }

    @Test func repliesEncodeAsTheFixturesSay() throws {
        let fixture = try #require(try Fixture.json("replies") as? [String: NSDictionary])
        var replies: [String: BridgeReply] = [
            "done": .done(), "completed": .done(completed: true), "dismissed": .done(completed: false),
            "refused": .refused(.tooLarge), "cancelled": .refused(.cancelled), "failed": .refused(.failed),
            "disconnected": .widgetAccess(tokenId: nil),
            "picked": .picked([
                PickedFile(name: "notes.txt", mime: "text/plain", size: 10, data: "SGFsbG8gV2VsdA=="),
                PickedFile(name: "IMG_0001.jpeg", mime: "image/jpeg", size: 20 * 1024 * 1024, data: nil),
            ]),
        ]
        let token = try #require(fixture["signedIn"]?["idToken"] as? String)
        replies["signedIn"] = .signedIn(idToken: token)
        let apple = try #require(fixture["signedInApple"])
        let words = try #require(apple["name"] as? String).split(separator: " ").map(String.init)
        let identityToken = try #require(apple["idToken"] as? String)
        let code = try #require(apple["code"] as? String)
        let nonce = try #require(apple["nonce"] as? String)
        let grant = AppleSignIn.Grant(
            identityToken: Data(identityToken.utf8), authorizationCode: Data(code.utf8),
            name: PersonNameComponents(givenName: words.first, familyName: words.last), nonce: nonce)
        replies["signedInApple"] = .signedIn(try #require(grant))
        replies["drop"] = .shared(
            SharedItems(
                id: "001798000000000-5E9D3C1A-0000-4000-8000-000000000001", text: "https://example.org/",
                files: [PickedFile(name: "report.pdf", mime: "application/pdf", size: 3, data: "UERG")]))
        #expect(BridgeReply.shared(nil) == .done())
        replies["pushState"] = .push(.undecided, registered: false)
        replies["pushAddress"] = .registered(token: "0a1b", environment: .development)
        replies["displayAddress"] = .registered(token: "0a1b", environment: .development, key: "k1")
        let returned = try #require(fixture["returned"]?["callback"] as? String)
        let callback = try #require(URL(string: returned))
        #expect(callback.scheme == Bridge.signInScheme)
        replies["returned"] = .signedIn(callback: callback)
        let tokenId = try #require(fixture["connected"]?["tokenId"] as? String)
        replies["connected"] = .widgetAccess(tokenId: tokenId)
        #expect(Set(replies.keys) == Set(fixture.keys))
        for (name, reply) in replies {
            #expect(JSONSerialization.isValidJSONObject(reply.webObject))
            #expect(reply.webObject as NSDictionary == fixture[name], "\(name)")
        }
    }
}

/// transparency.json is shared with tests/js/native-bridge.test.mjs.
@Suite struct TransparencyTests {
    @Test func tellsThePageAsTheFixtureSays() throws {
        let fixture = try #require(try Fixture.json("transparency") as? [String: Any])
        #expect(fixture["event"] as? String == Transparency.eventName)
        let states = [
            "reduced": Transparency(reduced: true, contrast: false),
            "contrast": Transparency(reduced: false, contrast: true),
            "usual": Transparency(reduced: false, contrast: false),
        ]
        for (name, state) in states {
            #expect(state.detail as NSDictionary == fixture[name] as? NSDictionary)
        }
    }
}

/// keyboard.json is shared with tests/js/composer-keyboard.test.mjs: the
/// detail made here is the one the page is given there.
@Suite struct KeyboardMotionTests {
    @Test(arguments: try Fixture.keyboardMotions())
    func tellsThePageAsTheFixtureSays(_ motion: KeyboardMotionFixture) {
        #expect(motion.motion.detail as NSDictionary == motion.detail, "\(motion.why)")
    }

    @Test func namesTheEventAsTheFixtureDoes() throws {
        let fixture = try #require(try Fixture.json("keyboard") as? [String: Any])
        #expect(fixture["event"] as? String == KeyboardMotion.eventName)
    }

    @Test(arguments: [
        // A keyboard rising from the screen's bottom over a view that ends there.
        (0.0, 874.0, 546.0, 874.0, 328.0),
        // Gone below the screen.
        (0.0, 874.0, 874.0, 1202.0, 0.0),
        // Floating above the view's bottom (iPad): it covers nothing.
        (0.0, 874.0, 300.0, 600.0, 0.0),
        // Taller than the view: the view is all covered.
        (100.0, 400.0, 50.0, 874.0, 300.0),
    ])
    func measuresWhatItCovers(_ viewMinY: Double, _ viewMaxY: Double, _ minY: Double, _ maxY: Double, _ covered: Double)
    {
        #expect(
            KeyboardMotion.overlap(viewMinY: viewMinY, viewMaxY: viewMaxY, keyboardMinY: minY, keyboardMaxY: maxY)
                == covered)
    }

    @Test func neverTellsANegativeMove() {
        let motion = KeyboardMotion(height: -4, duration: -1, curve: 7)
        #expect(motion.height == 0)
        #expect(motion.duration == 0)
    }
}

@Suite struct AppearanceMemoryTests {
    @Test func remembersNothingBeforeThePageSaysATheme() {
        #expect(AppearanceMemory(store: Preferences()).remembered == nil)
    }

    @Test func remembersTheLastThemeThePageSaid() {
        let store = Preferences()
        AppearanceMemory(store: store).remember(.dark)
        AppearanceMemory(store: store).remember(.light)
        AppearanceMemory(store: store).remember(.dark)
        #expect(AppearanceMemory(store: store).remembered == .dark)
        #expect(store.values == ["consens.appearance.v1": "dark"])
    }
}

final class Preferences: PreferenceStore {
    var values: [String: String] = [:]
    func string(forKey key: String) -> String? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value as? String }
}

@Suite struct SharedFileTests {
    @Test(arguments: [
        ("notes", "text/markdown", "notes.md"),
        ("Bericht", "application/pdf", "Bericht.pdf"),
        ("table.csv", "text/plain", "table.csv"),
        ("data", "application/x-unknown-thing", "data"),
    ])
    func namesTheFileSoTheShareSheetKnowsIt(_ name: String, _ mime: String, _ fileName: String) {
        #expect(SharedFile(name: name, mime: mime, data: Data()).fileName == fileName)
    }
}

@Suite struct PickedFileTests {
    @Test func readsAPickForThePage() throws {
        let url = try Self.write("Hallo Welt", as: "Bericht Q3.txt")
        #expect(
            try PickedFile.read(url, maxBytes: 1024)
                == PickedFile(name: "Bericht Q3.txt", mime: "text/plain", size: 10, data: "SGFsbG8gV2VsdA=="))
    }

    @Test func leavesTheBytesOfAFileTooLargeBehind() throws {
        let url = try Self.write("Hallo Welt", as: "photo.jpeg")
        #expect(
            try PickedFile.read(url, maxBytes: 9)
                == PickedFile(name: "photo.jpeg", mime: "image/jpeg", size: 10, data: nil))
    }

    @Test(arguments: [
        ("notes.md", "text/markdown"),
        ("table.csv", "text/csv"),
        ("Brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        ("Bild.webp", "image/webp"),
        ("raw", "application/octet-stream"),
    ])
    func namesTheMediaTypeByTheExtension(_ name: String, _ mime: String) throws {
        #expect(try PickedFile.read(try Self.write("x", as: name), maxBytes: 1024).mime == mime)
    }

    private static func write(_ text: String, as name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(
            path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: name, directoryHint: .notDirectory)
        try Data(text.utf8).write(to: url)
        return url
    }
}

@Suite struct FileNameTests {
    @Test(arguments: [
        ("report.pdf", "report.pdf"),
        ("../../etc/passwd", "-..-etc-passwd"),
        ("Q3: Umsatz/Kosten.csv", "Q3- Umsatz-Kosten.csv"),
        ("  .hidden  ", "hidden"),
        ("line\nbreak.txt", "linebreak.txt"),
        ("", FileName.fallback),
        ("...", FileName.fallback),
    ])
    func makesNamesSafe(_ name: String, _ safe: String) {
        #expect(FileName.safe(name) == safe)
    }

    @Test func keepsTheExtensionOfALongName() {
        let safe = FileName.safe(String(repeating: "a", count: 300) + ".docx")
        #expect(safe.count == FileName.maxLength)
        #expect(safe.hasSuffix(".docx"))
    }

    @Test(arguments: [
        (String?("IMG_0001"), UTType.jpeg, "IMG_0001.jpeg"),
        ("IMG_0001.HEIC", .jpeg, "IMG_0001.jpeg"),
        ("photo.JPG", .jpeg, "photo.JPG"),
        ("Screenshot 2026-12-10.png", .png, "Screenshot 2026-12-10.png"),
        ("Album/Strand", .png, "Album-Strand.png"),
        (nil, .jpeg, "photo.jpeg"),
    ])
    func namesAPickedPhotoByItsType(_ suggested: String?, _ type: UTType, _ name: String) {
        #expect(FileName.picked(suggested: suggested, as: type) == name)
    }

    @Test func saysWhatWasPickedAsTheReplyWill() throws {
        let fixture = try #require(try Fixture.json("pick-files") as? [String: Any])
        let picked = try #require(fixture["picked"] as? [String: Any])
        let files = try #require(picked["files"] as? [[String: String]])
        #expect(PickedNames.eventName == picked["event"] as? String)
        let detail = PickedNames(files.compactMap { $0["name"] }).detail
        #expect(detail["files"] as? [[String: String]] == files)
    }
}

struct KeyboardMotionFixture: CustomTestStringConvertible, Sendable {
    let why: String
    let motion: KeyboardMotion
    nonisolated(unsafe) let detail: NSDictionary

    var testDescription: String { why }
}

struct Refusal: CustomTestStringConvertible, Sendable {
    let why: String
    let request: Data
    let failure: BridgeFailure

    var testDescription: String { why }
}

enum Fixture {
    static func json(_ name: String) throws -> Any {
        let url = try #require(
            Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures/bridge"))
        return try JSONSerialization.jsonObject(with: Data(contentsOf: url))
    }

    static func keyboardMotions() throws -> [KeyboardMotionFixture] {
        let fixture = try #require(try json("keyboard") as? [String: Any])
        let list = try #require(fixture["motions"] as? [[String: Any]])
        return try list.map { item in
            let motion = try #require(item["motion"] as? [String: Double])
            return KeyboardMotionFixture(
                why: try #require(item["why"] as? String),
                motion: KeyboardMotion(
                    height: try #require(motion["height"]), duration: try #require(motion["duration"]),
                    curve: Int(try #require(motion["curve"]))),
                detail: try #require(item["detail"] as? NSDictionary))
        }
    }

    static func refusals() throws -> [Refusal] {
        let list = try #require(try json("refused") as? [[String: Any]])
        return try list.map { item in
            let why = try #require(item["why"] as? String)
            let request = try #require(item["request"])
            let failure = try #require((item["failure"] as? String).flatMap(BridgeFailure.init(rawValue:)))
            return Refusal(why: why, request: try JSONSerialization.data(withJSONObject: request), failure: failure)
        }
    }
}
