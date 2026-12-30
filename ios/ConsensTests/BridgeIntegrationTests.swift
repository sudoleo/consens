import ConsensKit
import Foundation
import Testing
import UIKit
import WebKit

@testable import Consens

/// The bridge end to end, without a server: the real static/js/native-bridge.js
/// in the real WebKit, talking to the app's own handler. The simulator reads
/// the script straight from the checkout.
@Suite struct BridgeIntegrationTests {
    let origin = URL(string: "https://www.consens.io")!

    @Test func thePageAndTheAppSpeakTheSameBridge() async throws {
        let shell = try await page()
        let capabilities =
            try await shell.page.callJavaScript(
                "return Object.fromEntries(names.map(name => [name, App.native.can(name)]))",
                arguments: ["names": Capability.allCases.map(\.rawValue) + ["no-such-capability"]]) as? [String: Bool]
        var expected = Dictionary(uniqueKeysWithValues: Capability.allCases.map { ($0.rawValue, true) })
        expected["no-such-capability"] = false
        #expect(capabilities == expected)

        _ = try await shell.page.callJavaScript("await App.native.setAppearance('dark'); return true")
        #expect(shell.appearance == .dark)
    }

    @Test func aReaderCanKeepAnswersOutsideTheViewport() async throws {
        let shell = try await page()
        await shell.keepAnswersForReading(true)  // Older pages have no such method.
        _ = try await shell.page.callJavaScript(
            "window.keep = []; App.followup = { keepForReading: flag => window.keep.push(flag) }")
        await shell.keepAnswersForReading(true)
        await shell.keepAnswersForReading(false)
        let flags = try await shell.page.callJavaScript("return window.keep") as? [Bool]
        #expect(flags == [true, false])
    }

    /// The cover waits for the page's word. native-bridge.js says it by
    /// itself after the painted frames (tests/js/native-bridge.test.mjs);
    /// a page outside a window paints none, so here it is said directly.
    @Test func thePageLiftsTheCoverOnceItStands() async throws {
        let shell = try await page()
        #expect(shell.phase == .covered)
        _ = try await shell.page.callJavaScript("await App.native.ready(); return true")
        #expect(shell.phase == .ready)
    }

    @Test func onlyTheForegroundPageCanSelectATab() async throws {
        let shell = try await page()
        _ = try await shell.page.callJavaScript(
            """
            window.selections = [];
            window.addEventListener("consens-native:navigate", event => {
                selections.push(event.detail.tab);
                window.previewed = event.detail.previewed;
            });
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            return true;
            """)
        #expect(shell.navigation?.tab == .chat)
        #expect(shell.navigation?.language == .de)
        await shell.select(.history)
        _ = try await shell.page.callJavaScript("await App.native.ready(); return true")
        await shell.select(.watches, previewed: true)
        let previewed = try await shell.page.callJavaScript("return window.previewed") as? Bool
        #expect(previewed == true)
        // The page can veto the change, for instance while opening a dialog.
        #expect(shell.navigation?.tab == .chat)
        _ = try await shell.page.callJavaScript(
            "await App.native.setNavigation({tab:'watches', visible:false, language:'en'}); return true")
        await shell.select(.profile)
        let selections = try await shell.page.callJavaScript("return window.selections") as? [String]
        #expect(selections == ["watches"])
        #expect(shell.navigation?.tab == .watches)
        #expect(shell.navigation?.visible == false)
    }

    @Test func aTappedTabIsMarkedAtOnceAndUntilThePageFollows() async throws {
        let shell = try await tabs(taking: true)
        let tap = Task.immediate { await shell.select(.history) }
        #expect(shell.landing == .history)
        #expect(shell.navigation?.tab == .chat)
        await tap.value
        // Taken, but the page's scripts are not there yet: longer than a refusal.
        try await Task.sleep(for: Shell.landingLimit * 2)
        #expect(shell.landing == .history)
        try await report(.history, in: shell)
        #expect(shell.landing == nil)
        #expect(shell.navigation?.tab == .history)

        // A tap the page kept and then dropped ends in the unchanged state.
        await shell.select(.watches)
        #expect(shell.landing == .watches)
        try await report(.history, in: shell)
        #expect(shell.landing == nil)
        // The page never ticks: the app did, under the tap.
        let ticks = try await shell.page.callJavaScript("return taps.every(tap => tap.previewed)") as? Bool
        #expect(ticks == true)
    }

    @Test func aTabThePageRefusesLosesItsMark() async throws {
        let shell = try await tabs(taking: false)
        let tap = Task.immediate { await shell.select(.profile) }
        #expect(shell.landing == .profile)
        #expect(!shell.showsChat)
        await tap.value
        #expect(shell.landing == nil)
        #expect(shell.showsChat)
        #expect(shell.navigation?.tab == .chat)
    }

    @Test func theReportOfAnEarlierTapLeavesTheLatestMark() async throws {
        let shell = try await tabs(taking: true)
        await shell.select(.history)
        let tap = Task.immediate { await shell.select(.watches) }
        #expect(shell.landing == .watches)
        #expect(await shell.perform(.navigation(try state(.history))) == .done())
        #expect(shell.landing == .watches)
        #expect(shell.navigation?.tab == .history)
        await tap.value
        try await report(.watches, in: shell)
        #expect(shell.landing == nil)
    }

    @Test func aReturnToChatOvertakesATabWaitingForTheDraft() async throws {
        let shell = try await thread(
            """
            const held = new Promise(resolve => { window.release = resolve; });
            App.nativeChat = { receive: message => message.action === "edit" ? held : true };
            window.tabs = [];
            window.addEventListener("consens-native:navigate", event => {
                tabs.push(event.detail.tab);
                event.preventDefault();
            });
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            await App.native.ready();
            """, "{surface:'start', text:'', caret:0}")
        shell.chat.edited("Wetter in Wien?")
        let first = Task.immediate { await shell.select(.history) }
        #expect(shell.landing == .history)
        await shell.select(.chat)
        _ = try await shell.page.callJavaScript("release(true)")
        await first.value
        #expect(try await shell.page.callJavaScript("return tabs") as? [String] == ["chat"])
        #expect(shell.showsChat)
    }

    @Test func earlyTypingSurvivesRestoreAndAnAcknowledgementCannotMoveTheCaret() async throws {
        let shell = try await page()
        let early = "Mein Entwurf 👋 ' \" \\"
        shell.chat.edited(early)
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        let request = try String(contentsOf: file, encoding: .utf8)
        let mounted =
            try await shell.page.callJavaScript(
                """
                window.edits = [];
                App.nativeChat = { receive: message => { edits.push(message); return true; } };
                window.snapshot = JSON.parse(fixture).request.payload;
                return await App.native.setChatControls(snapshot)
                """, arguments: ["fixture": request]) as? Bool
        #expect(mounted == true)
        let combined = early + "\n\nMehr dazu? 🪐"
        #expect(shell.chat.draft == combined)
        shell.chat.edited(combined + "!")
        _ = try await shell.page.callJavaScript("return await App.native.setChatControls({...snapshot, model:'B'})")
        #expect(shell.chat.draft == combined + "!")
        shell.chat.perform(.send)
        await shell.chat.finishEditing()
        let edits = try await shell.page.callJavaScript("return edits.map(m => m.text)") as? [String]
        #expect(edits?.first == combined)
        #expect(edits?.last == combined + "!")
        let last = try await shell.page.callJavaScript("return edits.at(-1).action") as? String
        #expect(last == "send")
        _ = try await shell.page.callJavaScript(
            "return await App.native.setChatControls({...snapshot, revision:4, text:'', caret:0, submit:'stop', written:'stop'})"
        )
        #expect(shell.chat.draft.isEmpty)
        shell.chat.perform(.send)
        await shell.chat.finishEditing()
        let sent = try await shell.page.callJavaScript("return edits.filter(m => m.action === 'send').length") as? Int
        #expect(sent == 1)
    }

    /// The page cuts a title by UTF-16 units, also through an emoji. Refused
    /// once, the page keeps its own field until it is loaded anew.
    @Test func aTitleCutThroughAnEmojiStillReachesTheApp() async throws {
        let shell = try await thread("App.nativeChat = { receive: () => true };", "{title: '🎒'.slice(0, 1) + '…'}")
        #expect(shell.chat.controls?.title == "\u{FFFD}…")
    }

    @Test func theFirstLetterTurnsTheButtonBeforeThePageAnswers() async throws {
        let shell = try await thread("App.nativeChat = { receive: () => true };", "{text:'', caret:0, submit:'stop'}")
        #expect(shell.chat.submit == .stop)
        shell.chat.edited("W")
        #expect(shell.chat.submit == .send && shell.chat.controls?.submit == .stop)
        shell.chat.edited("")
        #expect(shell.chat.submit == .stop)
    }

    @Test func aMenuIsReadyBeforeItOpensAndLapsesWithItsDraft() async throws {
        let shell = try await thread(
            """
            window.choices = [];
            App.nativeChat = {
                receive: message => { if (message.action === 'choice') choices.push(message.index); return true; },
                menusAhead: () => ({ options: { key: crypto.randomUUID(), json: '[{"title":"Foto","run":3}]' } }),
            };
            """, "{menus:true}")
        #expect(shell.chat.readyMenu(.options) == nil)
        try await until { shell.chat.readyMenu(.options) != nil }
        let action = try #require(shell.chat.readyMenu(.options)?.elements.first as? UIAction)
        #expect(action.title == "Foto" && shell.chat.readyMenu(.reviewers) == nil)
        action.performWithSender(nil, target: nil)
        // The key serves once. The next menu is on its way.
        #expect(shell.chat.readyMenu(.options) == nil)
        await shell.chat.finishEditing()
        #expect(try await shell.page.callJavaScript("return choices") as? [Int] == [3])
        try await until { shell.chat.readyMenu(.options) != nil }
        _ = try await shell.page.callJavaScript(
            "return await App.native.setChatControls({...snapshot, menus:true, revision:9})")
        #expect(shell.chat.readyMenu(.options) == nil)
    }

    @Test func openingAnUnchangedMenuKeepsItsRowsButNeverReusesAReplacedKey() async throws {
        let shell = try await thread(
            """
            window.row = { key: crypto.randomUUID(), json: '[{"title":"Foto","run":3}]' };
            window.choices = [];
            App.nativeChat = {
                receive: message => { if (message.action === 'choice') choices.push(message.key); return true; },
                menusAhead: () => ({ options: row }),
                menu: () => row,
            };
            """, "{menus:true}")
        try await until { shell.chat.readyMenu(.options) != nil }
        let prepared = try #require(shell.chat.readyMenu(.options)?.elements.first)
        let opened = await shell.chat.menu(.options)
        #expect(opened?.elements.first === prepared)
        _ = try await shell.page.callJavaScript("row.key = crypto.randomUUID()")
        let fresh = await shell.chat.menu(.options)
        let action = try #require(fresh?.elements.first as? UIAction)
        #expect(action !== prepared)
        action.performWithSender(nil, target: nil)
        await shell.chat.finishEditing()
        #expect(
            try await shell.page.callJavaScript("return choices.length === 1 && choices[0] === row.key") as? Bool
                == true)
    }

    @Test func onlySendWaitsForAPastedPhoto() async throws {
        let shell = try await thread(
            """
            window.order = [];
            App.nativeChat = { receive: m => { order.push(m.action + (m.files?.length ?? '')); return true; } };
            """, "{}")
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 1600, height: 1600)).image { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 1600, height: 1600))
        }
        shell.chat.paste([photo, photo])
        shell.chat.perform(.latest)
        shell.chat.perform(.send)
        shell.chat.perform(.top)
        await shell.chat.finishEditing()
        let order = try await shell.page.callJavaScript("return order") as? [String]
        #expect(order == ["latest", "paste2", "send", "top"])
    }

    @Test func aFieldThatMovesTellsABusyPageOnlyWhereItIsNow() async throws {
        let shell = try await page()
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        _ = try await shell.page.callJavaScript(
            """
            window.heights = [];
            App.nativeChat = {
                receive: m => { if (m.action === 'height') heights.push(m.channel + ' ' + m.height + (m.draftMotion ? ' draft' : '')); return true; }
            };
            window.snapshot = JSON.parse(fixture).request.payload;
            return await App.native.setChatControls(snapshot)
            """, arguments: ["fixture": try String(contentsOf: file, encoding: .utf8)])
        // One turn of the main thread: the page answers nothing in between.
        for height in stride(from: 100, through: 160, by: 10) { shell.chat.measured(CGFloat(height)) }
        await shell.chat.finishEditing()
        let heights = "return heights"
        #expect(try await shell.page.callJavaScript(heights) as? [String] == ["c1 100", "c1 160"])
        shell.chat.measured(120, draftMotion: true)
        await shell.chat.finishEditing()
        #expect(try await shell.page.callJavaScript(heights) as? [String] == ["c1 100", "c1 160", "c1 120 draft"])

        // Another chat learns the height even with one still on its way.
        for height in [130, 140] { shell.chat.measured(CGFloat(height)) }
        let json = try await shell.page.callJavaScript(
            "return JSON.stringify({...snapshot, channel: 'c2'})")
        let next = try JSONDecoder().decode(ChatControls.self, from: Data(try #require(json as? String).utf8))
        for height in [150, 170] { shell.chat.measured(CGFloat(height)) }
        shell.chat.accept(next)
        shell.chat.measured(180)
        await shell.chat.finishEditing()
        let told = try await shell.page.callJavaScript(heights) as? [String]
        #expect(told?.last == "c2 180")
        #expect(told?.filter { $0.hasPrefix("c2") }.count == 1)

        // The project uses the web editor. On return only the new thread
        // height may go out, even when the start editor was just measured.
        func show(_ surface: String) async throws {
            let json = try await shell.page.callJavaScript(
                "return JSON.stringify({...snapshot, channel: 'c2', surface})", arguments: ["surface": surface])
            shell.chat.accept(
                try JSONDecoder().decode(ChatControls.self, from: Data(try #require(json as? String).utf8)))
            await shell.chat.finishEditing()
        }
        try await show("start")
        shell.chat.measured(120)
        await shell.chat.finishEditing()
        try await show("web")
        try await show("thread")
        shell.chat.measured(50)
        await shell.chat.finishEditing()
        let after = try await shell.page.callJavaScript(heights) as? [String]
        #expect(Array((after ?? []).suffix(3)) == ["c2 180", "c2 120", "c2 50"])
    }

    @Test func aHistoryPulledBackLeavesTheHeightThePageStillHolds() async throws {
        let shell = try await thread(
            """
            window.heights = [];
            App.nativeChat = {
                receive: m => { if (m.action === 'height') heights.push(m.height); return m.height !== 90; }
            };
            """, "{surface:'thread'}")
        func show(_ surface: String) async throws {
            _ = try await shell.page.callJavaScript(
                "return await App.native.setChatControls({...snapshot, surface})", arguments: ["surface": surface])
            await shell.chat.finishEditing()
        }
        func heights() async throws -> [Int]? { try await shell.page.callJavaScript("return heights") as? [Int] }
        shell.chat.measured(100)
        await shell.chat.finishEditing()
        try await show("covered")
        try await show("thread")
        #expect(try await heights() == [100])
        // A change behind History still arrives with the chat.
        try await show("covered")
        shell.chat.measured(120)
        await shell.chat.finishEditing()
        try await show("thread")
        shell.chat.measured(120)
        await shell.chat.finishEditing()
        #expect(try await heights()?.last == 120)
        let told = try await heights()?.count
        try await show("web")
        try await show("covered")
        try await show("thread")
        #expect(try await heights()?.count == (told ?? 0) + 1)
        // One that the page refused goes out again.
        shell.chat.measured(90)
        await shell.chat.finishEditing()
        try await show("covered")
        try await show("thread")
        #expect(try await heights()?.suffix(2) == [90, 90])
    }

    @Test func aBusyPageGetsOnlyTheLatestWordsInLine() async throws {
        let shell = try await thread(
            """
            window.order = [];
            const held = new Promise(resolve => { window.release = resolve; });
            App.nativeChat = { receive: m => {
                order.push(m.action + (m.text === undefined ? '' : ' ' + m.text));
                return m.action === 'top' ? held : true;
            } };
            """, "{text:'', caret:0}")
        shell.chat.perform(.top)
        // Typing and clearing go out at once, so each would be a message.
        for words in ["a", "", "b", "", "c"] { shell.chat.edited(words) }
        shell.chat.perform(.latest)
        for words in ["", "d", "", "e"] { shell.chat.edited(words) }
        _ = try await shell.page.callJavaScript("release(true)")
        await shell.chat.finishEditing()
        shell.chat.edited("")
        await shell.chat.finishEditing()
        let order = try await shell.page.callJavaScript("return order") as? [String]
        #expect(order == ["top", "edit c", "latest", "edit e", "edit "])
    }

    @Test func theNativeMicrophoneTapIsShortLivedAndSingleUse() async throws {
        let shell = try await page()
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        _ = try await shell.page.callJavaScript(
            """
            App.nativeChat = { receive: () => true };
            window.snapshot = JSON.parse(fixture).request.payload;
            return await App.native.setChatControls({...snapshot, dictate:true})
            """, arguments: ["fixture": try String(contentsOf: file, encoding: .utf8)])
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        #expect(shell.chat.takeMicrophoneTap())
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        #expect(!shell.chat.takeMicrophoneTap(now: .now + .seconds(3)))
        shell.chat.perform(.dictate)
        shell.leftForeground()
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        _ = try await shell.page.callJavaScript(
            "return await App.native.setChatControls({...snapshot, channel:'other'})")
        #expect(!shell.chat.takeMicrophoneTap())
        shell.chat.perform(.dictate)
        #expect(!shell.chat.takeMicrophoneTap())
    }

    @Test func aReplacedDocumentOrAccountNeverInheritsPendingEdits() async throws {
        let shell = try await page()
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        _ = try await shell.page.callJavaScript(
            """
            window.edits = [];
            App.nativeChat = { receive: m => { edits.push(m); return true; } };
            window.snapshot = JSON.parse(fixture).request.payload;
            return await App.native.setChatControls(snapshot)
            """, arguments: ["fixture": try String(contentsOf: file, encoding: .utf8)])
        shell.chat.edited("private")
        _ = try await shell.page.callJavaScript(
            "return await App.native.setChatControls({...snapshot, channel:'other', text:'second', caret:6})")
        #expect(shell.chat.draft == "second")
        await shell.chat.finishEditing()
        let sent = try await shell.page.callJavaScript("return edits.filter(m => m.channel === 'other').length") as? Int
        #expect(sent == 0)
        shell.chat.edited("pending")
        shell.chat.committed()
        #expect(shell.chat.controls == nil && shell.chat.draft.isEmpty)
    }

    @Test func answerSymbolsAreCompleteAndOnlyInstalledOnOurPage() async throws {
        let shell = try await page()
        let active = "return document.documentElement.classList.contains('native-answer-icons')"
        await AnswerSymbols.install(in: shell.page, origin: "https://example.org")
        #expect(try await shell.page.callJavaScript(active) as? Bool == false)
        await AnswerSymbols.install(in: shell.page, origin: origin.absoluteString)
        #expect(try await shell.page.callJavaScript(active) as? Bool == true)
        let complete =
            try await shell.page.callJavaScript(
                """
                const style = getComputedStyle(document.documentElement);
                return ['copy','clear','share','notes','sources','watch','watching','more','answers','differences']
                    .every(key => style.getPropertyValue('--answer-icon-' + key).includes('data:image/png;base64,'));
                """) as? Bool
        #expect(complete == true)
    }

    @Test func aHapticTheAppDoesNotHaveIsRefusedAndTheAlwaysThereOneStaysQuiet() async throws {
        let shell = try await page()
        let code =
            try await shell.page.callJavaScript(
                "try { await App.native.haptic('rumble'); return 'played'; } catch (error) { return error.code; }")
            as? String
        #expect(code == "invalid")
        let quiet = try await shell.page.callJavaScript("return App.haptic('rumble') === undefined") as? Bool
        #expect(quiet == true)
    }

    /// The simulator has no camera: the page hears so instead of an empty
    /// pick it would take for a closed camera.
    @Test func aCameraTheDeviceDoesNotHaveIsRefused() async throws {
        let shell = try await page()
        let code =
            try await shell.page.callJavaScript(
                """
                try { await App.native.pickFiles({ source: 'camera', count: 1, maxBytes: 1024 }); return 'picked'; }
                catch (error) { return error.code; }
                """) as? String
        #expect(code == "unsupported")
    }

    @Test func aRequestTheAppCannotReadIsRefused() async throws {
        let shell = try await page()
        let reply =
            try await shell.page.callJavaScript(
                "return await window.webkit.messageHandlers.consens.postMessage({ v: 2, type: 'appearance', payload: { scheme: 'light' } })"
            ) as? [String: AnyHashable]
        #expect(reply == ["ok": false, "error": "unsupported"])
        #expect(shell.appearance == nil)
    }

    @Test func aFramedPageMayNotUseTheBridge() async throws {
        let shell = try await page(body: #"<iframe id="framed" srcdoc="<p>framed</p>"></iframe>"#)
        let reply =
            try await shell.page.callJavaScript(
                """
                const frame = document.getElementById('framed');
                await new Promise(resolve => frame.contentDocument?.readyState === 'complete' ? resolve() : frame.addEventListener('load', resolve));
                return await frame.contentWindow.webkit.messageHandlers.consens.postMessage({ v: 1, type: 'appearance', payload: { scheme: 'dark' } });
                """) as? [String: AnyHashable]
        #expect(reply == ["ok": false, "error": "forbidden"])
        #expect(shell.appearance == nil)
    }

    @Test func theAdminPageConnectsTheWidget() async throws {
        let credentials = Credentials()
        let shell = try await page(credentials: credentials)
        let fixture = try String(
            contentsOf: Self.checkout.appending(
                path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/widget-access.json"),
            encoding: .utf8)
        let replies =
            try await shell.page.callJavaScript(
                """
                const { calls } = JSON.parse(fixture);
                const replies = [];
                for (const { call } of calls) replies.push(await App.native.widgetAccess(call));
                replies.push(await App.native.widgetAccess({ action: "status" }));
                const refused = await App.native.widgetAccess({ action: "connect", token: "cns_ops_short" })
                    .then(() => "accepted", error => error.code);
                return [...replies, refused];
                """, arguments: ["fixture": fixture]) as? [AnyHashable]
        let tokenId = "37780294769aeff916de57395220153cfe12ef3e4542cd6c95670e8c2984a47e"
        let connected: [String: AnyHashable] = ["ok": true, "connected": true, "tokenId": tokenId]
        let disconnected: [String: AnyHashable] = ["ok": true, "connected": false]
        #expect(replies == [disconnected, connected, disconnected, disconnected, "invalid"] as [AnyHashable])
        #expect(credentials.saved.map(\.config.origin) == [origin])
        #expect(credentials.stored == nil)
    }

    /// A chat in front. `setup` is the page's side, `changes` go over the shared fixture.
    private func thread(_ setup: String, _ changes: String) async throws -> Shell {
        let shell = try await page()
        let file = Self.checkout.appending(
            path: "ios/ConsensKit/Tests/ConsensKitTests/Fixtures/bridge/chat-controls.json")
        _ = try await shell.page.callJavaScript(
            """
            \(setup)
            window.snapshot = JSON.parse(fixture).request.payload;
            return await App.native.setChatControls({...snapshot, ...\(changes)});
            """, arguments: ["fixture": try String(contentsOf: file, encoding: .utf8)])
        return shell
    }

    /// A ready page on its chat tab, that takes every tap or none.
    private func tabs(taking: Bool) async throws -> Shell {
        let shell = try await page()
        _ = try await shell.page.callJavaScript(
            """
            window.taps = [];
            window.addEventListener("consens-native:navigate", event => {
                taps.push(event.detail);
                if (taking) event.preventDefault();
            });
            await App.native.setNavigation({tab: "chat", visible: true, language: "de"});
            await App.native.ready();
            """, arguments: ["taking": taking])
        return shell
    }

    private func report(_ tab: AppNavigation.Tab, in shell: Shell) async throws {
        _ = try await shell.page.callJavaScript(
            "await App.native.setNavigation({tab, visible: true, language: 'de'})", arguments: ["tab": tab.rawValue])
    }

    private func state(_ tab: AppNavigation.Tab) throws -> AppNavigation {
        let json = #"{"tab":"\#(tab.rawValue)","visible":true,"language":"de"}"#
        return try JSONDecoder().decode(AppNavigation.self, from: Data(json.utf8))
    }

    /// A shell whose page is consens' /app as far as WebKit can tell, holding
    /// only the bridge script.
    func page(
        body: String = "", store: Preferences = Preferences(), chat: ChatSession = ChatSession(),
        credentials: Credentials = Credentials(), inbox: ShareInbox? = nil,
        notices: Notices = Notices(system: PhoneNotices())
    ) async throws -> Shell {
        // A memory of its own: the app's would carry the last run's theme in;
        // stores of their own, or the tests would connect the real widget.
        let shell = try Shell(
            config: AppConfig(origin: origin),
            google: GoogleSignIn(clientID: "891742860423-abc123def456.apps.googleusercontent.com"),
            chat: chat, store: store, widgetCredentials: credentials, inbox: inbox,
            notices: notices)
        let script = try String(
            contentsOf: Self.checkout.appending(path: "static/js/native-bridge.js"), encoding: .utf8)
        let html = "<!doctype html><html><body>\(body)<script>\(script)</script></body></html>"
        for try await _ in shell.page.load(simulatedRequest: URLRequest(url: shell.config.home), responseHTML: html) {}
        return shell
    }

    private static let checkout = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()
}

final class Preferences: PreferenceStore {
    var values: [String: String] = [:]
    func string(forKey key: String) -> String? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value as? String }
}

final class Credentials: OpsCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: OpsCredential?
    private var saves: [OpsCredential] = []

    var stored: OpsCredential? { lock.withLock { value } }
    var saved: [OpsCredential] { lock.withLock { saves } }

    func load() throws -> OpsCredential? { stored }

    func save(_ credential: OpsCredential) throws {
        lock.withLock {
            value = credential
            saves.append(credential)
        }
    }

    func delete() throws { lock.withLock { value = nil } }
}
