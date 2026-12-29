import Network
import Synchronization
import XCTest

#if DEBUG
    /// The hosted tests create WebPage after launch. Only a separate process
    /// exercises the real App initializer and UIKit's first touch dispatch.
    final class FirstInputTests: XCTestCase {
        /// WebKit can start late on a cold simulator. Wait for the page
        /// separately from the launch gestures that release the test server.
        private static let firstPage: TimeInterval = 30
        /// For what follows a tap. Passing takes as long as it takes; only a
        /// failure waits this long, and the CI's Mac can stand still for seconds.
        private static let answer: TimeInterval = 20

        /// Every request (including a retry) waits for the same gesture.
        /// A missed gesture must fail the load, never silently open the gate.
        private let gate = DispatchGroup()

        @MainActor private func launchHoldingResponse(_ app: XCUIApplication, until interaction: () -> Void) {
            app.launchEnvironment["CONSENS_HELD_RESPONSE"] = "1"
            gate.enter()
            defer { gate.leave() }
            app.launch()
            interaction()
        }

        @MainActor func testFirstTouchAfterLaunchAndRefocus() throws {
            continueAfterFailure = false
            let server = try serveInput()
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launch()
            let field = tapWebField(in: app)
            expectFocus(in: app)
            field.typeText("1")
            expectText("1", in: field)
            app.buttons["Close"].tap()
            XCTAssertTrue(app.buttons["Closed"].waitForExistence(timeout: Self.answer))
            tapCenter(of: field, in: app)
            expectFocus(in: app)
            // WebKit can put the caret on either side of the first character.
            field.typeText("1")
            expectText("11", in: field)
            XCTAssertEqual(app.state, .runningForeground)
        }

        @MainActor func testTabSelectionFollowsThePageAndSpeaksItsLanguage() throws {
            continueAfterFailure = false
            let server = try serveInput(navigation: true)
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launchArguments = [
                "-AppleLanguages", "(en)", "-UIPreferredContentSizeCategoryName",
                "UICTContentSizeCategoryAccessibilityXXXL",
            ]
            app.launch()
            waitForPage(in: app)
            let history = app.buttons["navigation.history"]
            XCTAssertTrue(history.waitForExistence(timeout: Self.firstPage))
            // The bar stands under the launch cover before it takes a tap.
            XCTAssertTrue(history.wait(for: \.isHittable, toEqual: true, timeout: Self.firstPage))
            XCTAssertEqual(history.label, "Verlauf")
            XCTAssertGreaterThanOrEqual(history.frame.height, 44)
            XCTAssertGreaterThanOrEqual(history.frame.width, 44)
            let chat = app.buttons["navigation.chat"]
            XCTAssertTrue(chat.isSelected)
            // The very first tap can land outside WebKit.
            chat.tap()
            let field = app.textViews["Question"]
            expectFocus(in: app)
            field.typeText("A")
            expectText("A", in: field)
            app.buttons["Close"].tap()
            XCTAssertTrue(app.buttons["Closed"].waitForExistence(timeout: Self.answer))
            XCTAssertTrue(app.keyboards.firstMatch.wait(for: \.exists, toEqual: false, timeout: Self.answer))
            XCTAssertTrue(history.wait(for: \.isHittable, toEqual: true, timeout: Self.answer))
            history.tap()
            XCTAssertTrue(history.wait(for: \.isSelected, toEqual: true, timeout: Self.answer))
            XCTAssertFalse(chat.isSelected)
            app.buttons["navigation.watches"].tap()
            XCTAssertTrue(history.waitForNonExistence(timeout: Self.answer))
            tapCenter(of: field, in: app)
            expectFocus(in: app)
            XCTAssertEqual(field.value as? String, "A")
        }

        @MainActor func testLastHelperStaysTappableAboveTheKeyboard() throws {
            continueAfterFailure = false
            let server = try serveInput(nativeEditor: true, helpers: true)
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launch()
            waitForPage(in: app)
            tapCenter(of: app.textViews["chat.question"], in: app)
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: Self.answer))
            let toggle = app.buttons["chat.helpers.toggle"]
            let dismiss = app.buttons["chat.helpers.dismiss"]
            XCTAssertFalse(dismiss.exists)
            let row = app.buttons["chat.helper.1"]
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: Self.answer))
            // The folding button's accessibility frame must not cover the list.
            XCTAssertLessThanOrEqual(row.frame.maxY, toggle.frame.minY)
            let start = row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            start.press(
                forDuration: 0.06, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -325)),
                withVelocity: 800, thenHoldForDuration: 0.1)
            let last = app.buttons["chat.helper.7"]
            XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: Self.answer))
            last.tap()
            XCTAssertTrue(app.buttons["Agent 8"].waitForExistence(timeout: Self.answer))
            XCTAssertTrue(dismiss.wait(for: \.isHittable, toEqual: true, timeout: Self.answer))
            XCTAssertLessThanOrEqual(toggle.frame.maxX, dismiss.frame.minX)
            dismiss.tap()
            XCTAssertTrue(app.buttons["Hidden"].waitForExistence(timeout: Self.answer))
            XCTAssertTrue(toggle.waitForNonExistence(timeout: Self.answer))
            XCTAssertTrue(app.keyboards.firstMatch.exists)
        }

        @MainActor func testSlidingAcrossTabsOnlyVisitsTheReleasedTab() throws {
            continueAfterFailure = false
            let server = try serveInput(navigation: true)
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launch()
            let chat = app.buttons["navigation.chat"]
            let profile = app.buttons["navigation.profile"]
            XCTAssertTrue(chat.waitForExistence(timeout: Self.firstPage))
            XCTAssertTrue(chat.wait(for: \.isHittable, toEqual: true, timeout: Self.firstPage))
            let history = app.buttons["navigation.history"]
            XCTAssertTrue(history.isHittable)
            XCTAssertLessThan(history.frame.maxX, chat.frame.midX)
            XCTAssertTrue(chat.isSelected)
            let start = chat.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            let end = profile.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            // An intermediate activation of Watches would hide the whole bar.
            start.press(forDuration: 0.06, thenDragTo: end)
            XCTAssertTrue(profile.wait(for: \.isSelected, toEqual: true, timeout: Self.answer))
            // A release above the bar shouldn't activate Chat and steal focus.
            end.press(forDuration: 0.06, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -108)))
            XCTAssertTrue(profile.isSelected)
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            app.buttons["navigation.history"].tap()
            XCTAssertTrue(
                app.buttons["navigation.history"].wait(for: \.isSelected, toEqual: true, timeout: Self.answer))
        }

        /// While the page glides, iOS takes a tap for the one that stops it. So a
        /// page that History covers and holds has to stand, not only look still.
        @MainActor func testAPageHeldInItsGlideStandsAndTakesTaps() throws {
            continueAfterFailure = false
            let server = try serveInput(navigation: true, gliding: true)
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launch()
            waitForPage(in: app)
            app.swipeUp(velocity: .fast)
            let row = app.buttons["Row"]
            XCTAssertTrue(row.waitForExistence(timeout: Self.answer))
            let stands = app.staticTexts["Stands"]
            XCTAssertTrue(stands.waitForExistence(timeout: Self.answer), app.staticTexts.firstMatch.label)
            tapCenter(of: row, in: app)
            XCTAssertTrue(app.buttons["Opened"].waitForExistence(timeout: Self.answer))
        }

        @MainActor func testTheLastStartStandsAndTakesATabBeforeTheServerAnswers() throws {
            continueAfterFailure = false
            let server = try serveInput(navigation: true, nativeEditor: true, start: true) { [gate] in
                gate.wait(timeout: .now() + 60) == .success
            }
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            let model = app.buttons["chat.model"]
            let history = app.buttons["navigation.history"]
            app.launch()
            waitForPage(in: app)
            // The header's menus come from the page, so it takes no tap before.
            XCTAssertTrue(model.waitForExistence(timeout: Self.firstPage))
            XCTAssertTrue(model.wait(for: \.isHittable, toEqual: true, timeout: Self.firstPage))
            let place = history.frame
            app.terminate()

            launchHoldingResponse(app) {
                XCTAssertTrue(history.waitForExistence(timeout: Self.firstPage))
                XCTAssertEqual(history.frame, place)
                XCTAssertTrue(model.exists)
                XCTAssertFalse(model.isHittable)
                XCTAssertTrue(app.textViews["chat.question"].exists)
                history.tap()
            }
            XCTAssertTrue(history.wait(for: \.isSelected, toEqual: true, timeout: Self.firstPage))
            // The header belongs to the chat: it leaves and comes back with it.
            XCTAssertTrue(model.waitForNonExistence(timeout: Self.answer))
            app.buttons["navigation.chat"].tap()
            XCTAssertTrue(model.wait(for: \.isHittable, toEqual: true, timeout: Self.answer))

            // Signed out: the next start is another one, and unknown.
            app.buttons["Sign out"].tap()
            XCTAssertTrue(model.waitForNonExistence(timeout: Self.answer))
            app.terminate()
            launchHoldingResponse(app) {
                XCTAssertTrue(app.textViews["chat.question"].waitForExistence(timeout: Self.firstPage))
                XCTAssertFalse(history.exists)
            }
            XCTAssertTrue(history.waitForExistence(timeout: Self.firstPage))
            // Leave nothing for the tests that start without one.
            XCTAssertTrue(model.wait(for: \.isHittable, toEqual: true, timeout: Self.firstPage))
            app.buttons["Sign out"].tap()
            XCTAssertTrue(model.waitForNonExistence(timeout: Self.answer))
        }

        @MainActor func testAnAnswerAddsItsActionsNextToSystemCopy() throws {
            continueAfterFailure = false
            let server = try serveInput(nativeEditor: true, selection: true)
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launchArguments = ["-AppleLanguages", "(en)"]
            app.launch()
            // WebKit can expose the text while the launch cover is still
            // changing the inset. Resolve the touch on the word after handoff.
            waitForPage(in: app)
            let word = app.staticTexts["A weekend in Vienna with friends."].firstMatch
            XCTAssertTrue(word.wait(for: \.isHittable, toEqual: true, timeout: Self.answer))
            let point = word.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            point.press(forDuration: 0.9)
            let ask = app.menuItems["Ask"].firstMatch
            // Some system configurations initially show only the handles.
            if !app.menuItems.firstMatch.waitForExistence(timeout: 2) { point.tap() }
            XCTAssertTrue(ask.waitForExistence(timeout: Self.answer))
            XCTAssertTrue(app.menuItems["Copy"].firstMatch.exists)
            ask.tap()
            XCTAssertTrue(app.buttons["Quoted"].waitForExistence(timeout: Self.answer))
        }

        @MainActor func testLaunchErrorCanRecoverWithoutRestart() throws {
            continueAfterFailure = false
            let online = Mutex(false)
            let server = try serveInput { online.withLock { $0 } }
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
            app.launch()
            let retry = app.buttons["launch.retry"]
            XCTAssertTrue(retry.waitForExistence(timeout: Self.firstPage))
            XCTAssertTrue(retry.isHittable)
            // A 503 is an HTML page too. Its input must never be shown.
            XCTAssertFalse(app.textViews["Question"].exists)
            online.withLock { $0 = true }
            retry.tap()
            let field = tapWebField(in: app)
            expectFocus(in: app)
            field.typeText("1")
            expectText("1", in: field)
            XCTAssertFalse(retry.exists)
        }

        @MainActor func testNativeFieldTakesTheFirstWordsBeforeTheServerAnswers() throws {
            continueAfterFailure = false
            let server = try serveInput(nativeEditor: true) { [gate] in
                gate.wait(timeout: .now() + 60) == .success
            }
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            let question = app.textViews["chat.question"]
            let send = app.buttons["chat.submit"]
            launchHoldingResponse(app) {
                XCTAssertTrue(question.waitForExistence(timeout: Self.firstPage))
                XCTAssertFalse(send.isEnabled)
                question.tap()
                question.typeText("12")
                expectText("12", in: question)
            }
            waitForPage(in: app)
            XCTAssertTrue(
                send.wait(for: \.isEnabled, toEqual: true, timeout: Self.answer),
                "The page is ready but the launch draft cannot be sent")
            // No second tap. Replacing the responder when the page arrives
            // would leave this keystroke without a destination.
            question.typeText("3")
            expectText("123", in: question)
            // The start has room for two lines above the buttons.
            XCTAssertLessThanOrEqual(question.frame.maxY, app.buttons["chat.options"].frame.minY + 1)
            XCTAssertGreaterThanOrEqual(send.frame.height, 44)
            XCTAssertTrue(send.isHittable)
            send.tap()
            XCTAssertTrue(app.buttons["Sent 123"].waitForExistence(timeout: Self.answer))
            XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: false, timeout: Self.answer))

            let back = app.buttons["chat.project"]
            XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: Self.answer))
            XCTAssertLessThan(back.frame.midX, app.buttons["chat.history"].frame.midX)
            XCTAssertGreaterThanOrEqual(back.frame.width, 44)
            back.tap()
            XCTAssertTrue(app.buttons["Project"].waitForExistence(timeout: Self.answer))

            // The first answer turns the field into the slim one of a chat.
            // Only the newline input synthesizes a physical Return press
            // in the iPhone simulator. The named .return key can be a no-op.
            question.tap()
            question.typeText("4")
            XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: true, timeout: Self.answer))
            let options = app.buttons["chat.options"]
            let mic = app.buttons["chat.dictate"]
            let compact = question.frame
            XCTAssertLessThanOrEqual(options.frame.maxX, compact.minX)
            XCTAssertLessThanOrEqual(compact.minX - options.frame.maxX, 4)
            XCTAssertLessThanOrEqual(compact.maxX, mic.frame.minX)
            question.typeKey("\n", modifierFlags: .shift)
            question.typeText("5")
            let lines = expectLines("4", "5", in: question)
            XCTAssertTrue(options.isHittable && mic.isHittable)
            XCTAssertGreaterThanOrEqual(options.frame.width, 44)
            XCTAssertEqual(options.frame.midY, send.frame.midY, accuracy: 1)
            XCTAssertEqual(options.frame.midY, mic.frame.midY, accuracy: 1)
            let wide = question.frame
            XCTAssertLessThanOrEqual(wide.maxY, options.frame.minY + 1)
            XCTAssertLessThan(wide.minX, options.frame.midX)
            XCTAssertGreaterThan(wide.maxX, send.frame.midX)
            XCTAssertEqual(wide.maxY, send.frame.minY, accuracy: 1)
            question.typeKey("\n", modifierFlags: [])
            let sent = "Sent " + lines.replacingOccurrences(of: "\n", with: "|")
            XCTAssertTrue(app.buttons[sent].waitForExistence(timeout: Self.answer))
            XCTAssertEqual(question.frame.width, compact.width, accuracy: 1)

            // The resize check needs a known draft with the caret away from the end.
            app.buttons["Restore draft"].tap()
            let handle = app.buttons["chat.resize"]
            XCTAssertTrue(handle.waitForExistence(timeout: Self.answer))
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: Self.answer))
            expectText("6\n7\n8", in: question)
            let height = question.frame.height
            let point = handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            point.press(forDuration: 0.06, thenDragTo: point.withOffset(CGVector(dx: 0, dy: -220)))
            XCTAssertGreaterThan(question.frame.height, height + 40)
            XCTAssertTrue(app.keyboards.firstMatch.exists)
            handle.tap()
            XCTAssertEqual(question.frame.height, height, accuracy: 1)
            question.typeText("9")
            expectText("6\n7\n98", in: question)
            XCTAssertTrue(send.isHittable)
        }

        /// The fixture says Ready only after the host acknowledges the page.
        /// A cold WebKit process can stall for over a minute on the CI Mac.
        /// Allow the same budget as a held request, then time the controls separately.
        @MainActor private func waitForPage(
            in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
        ) {
            XCTAssertTrue(
                app.buttons["Ready"].waitForExistence(timeout: 90),
                "The local page did not receive the host's ready reply", file: file, line: line)
        }

        /// WebKit can expose the text area before the launch editor leaves.
        /// The host's reply and a nonempty frame are both required.
        @MainActor private func tapWebField(in app: XCUIApplication) -> XCUIElement {
            let field = app.textViews["Question"]
            waitForPage(in: app)
            XCTAssertTrue(field.waitForExistence(timeout: Self.answer))
            tapCenter(of: field, in: app)
            return field
        }

        /// After a retry, XCTest can fail inside isHittable on WebKit's
        /// invalid activation point. Deliver the touch through the window
        /// and let the DOM focus event prove that it reached the text area.
        @MainActor private func tapCenter(of field: XCUIElement, in app: XCUIApplication) {
            XCTAssertTrue(field.wait(for: \.frame.isEmpty, toEqual: false, timeout: Self.answer))
            let rect = field.frame
            let window = app.frame
            XCTAssertTrue(window.contains(rect))
            let center = CGVector(dx: rect.midX - window.minX, dy: rect.midY - window.minY)
            app.coordinate(withNormalizedOffset: .zero).withOffset(center).tap()
        }

        /// WebKit can mark the whole subtree focused before keyboard focus
        /// reaches the field. Only a DOM focus event exposes the Close button.
        @MainActor private func expectFocus(
            in app: XCUIApplication, file: StaticString = #filePath, line: UInt = #line
        ) {
            XCTAssertTrue(app.buttons["Close"].waitForExistence(timeout: Self.answer), file: file, line: line)
        }

        /// WebKit passes a typed character on to accessibility a moment after
        /// the keystroke. Right after a fresh install the first one arrived
        /// after the read, though it stood in the field.
        @MainActor private func expectText(
            _ text: String, in field: XCUIElement, file: StaticString = #filePath, line: UInt = #line
        ) {
            let typed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", text), object: field)
            _ = XCTWaiter().wait(for: [typed], timeout: Self.answer)
            XCTAssertEqual(field.value as? String, text, file: file, line: line)
        }

        /// A synthesized Shift-Return can auto-repeat on a busy simulator, so any
        /// number of line breaks between the two is right. Returns what stands there.
        @MainActor private func expectLines(
            _ first: String, _ last: String, in field: XCUIElement, file: StaticString = #filePath, line: UInt = #line
        ) -> String {
            let typed = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "value MATCHES %@", "\(first)\n+\(last)"), object: field)
            let result = XCTWaiter().wait(for: [typed], timeout: Self.answer)
            let text = field.value as? String ?? ""
            XCTAssertEqual(result, .completed, "The field says \(text.debugDescription)", file: file, line: line)
            return text
        }

        // Use the Debug build's ordinary local origin. No network outside the
        // simulator or production data.
        private func serveInput(
            navigation: Bool = false, nativeEditor: Bool = false, selection: Bool = false, start: Bool = false,
            gliding: Bool = false, helpers: Bool = false, available: @escaping @Sendable () -> Bool = { true }
        ) throws
            -> NWListener
        {
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
            let server = try NWListener(using: parameters)
            let ready = expectation(description: "Local page listening")
            server.stateUpdateHandler = { state in
                if case .ready = state { ready.fulfill() }
            }
            server.newConnectionHandler = { connection in
                connection.start(queue: .global())
                connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
                    guard data != nil else { return connection.cancel() }
                    let body = """
                        <!doctype html>
                        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
                        <body style="padding-top:120px">
                        <button id="dismiss" onclick="document.querySelector('textarea').blur()">Loading</button>
                        <p><textarea aria-label="Question" style="font-size:18px"
                          onfocus="document.getElementById('dismiss').textContent='Close'"
                          onblur="document.getElementById('dismiss').textContent='Closed'"></textarea></p>
                        <script>
                        document.addEventListener('touchstart', () => {}, {passive:true});
                        if (\(selection)) {
                          const passage = document.createElement('p');
                          passage.textContent = 'A weekend in Vienna with friends.';
                          document.body.style.cssText += ';color-scheme:light dark;min-height:120vh;touch-action:pan-y';
                          passage.style.cssText = 'text-align:center;font:17px -apple-system;color:CanvasText;padding:2em 0;-webkit-user-select:text';
                          document.body.append(passage);
                          let opened;
                          window.App = {selectionMenu: {
                            open(key) {
                              if (!document.documentElement.classList.contains('native-selection-menu')) return null;
                              if (!getSelection().toString().trim()) return null;
                              opened = key;
                              return [{action:'ask', title:'Ask', symbol:'arrowshape.turn.up.left'}, {action:'add', title:'Remember'}];
                            },
                            choose(key, action) {
                              if (key === opened && action === 'ask') document.getElementById('dismiss').textContent = 'Quoted';
                            }
                          }};
                        }
                        if (\(gliding)) {
                          document.body.style.minHeight = '3000vh';
                          // Opens by itself: XCTest waits for a glide to end before it taps.
                          document.addEventListener('touchend', () => setTimeout(() => {
                            if (document.querySelector('#row')) return;
                            document.documentElement.style.overflow = 'hidden';
                            const row = document.createElement('button');
                            row.id = 'row';
                            row.textContent = 'Row';
                            row.style.cssText = 'position:fixed;inset:200px 20px auto;height:200px;font-size:24px';
                            row.onclick = () => { row.textContent = 'Opened'; };
                            document.body.append(row);
                            // How soon the hold reaches the app depends on the
                            // Mac. A glide nobody holds is far from over by then.
                            const look = left => {
                              const at = scrollY;
                              setTimeout(() => {
                                const slid = Math.round(Math.abs(scrollY - at));
                                if (slid >= 2 && left > 0) return look(left - 1);
                                const said = document.createElement('p');
                                said.textContent = slid < 2 ? 'Stands' : 'Slid ' + slid;
                                said.style.cssText = 'position:fixed;top:500px;left:20px';
                                document.body.append(said);
                              }, 300);
                            };
                            look(3);
                          }, 150), {passive:true});
                        }
                        if (\(navigation)) {
                          const show = tab => window.webkit.messageHandlers.consens.postMessage({
                            v: 1, type: 'navigation', payload: {tab, visible: tab !== 'watches', language: 'de'}
                          });
                          window.addEventListener('consens-native:navigate', event => {
                            if (event.detail.tab === 'chat') document.querySelector('textarea').focus();
                            show(event.detail.tab);
                          });
                          show('chat');
                        }
                        (async () => {
                          const bridge = window.webkit.messageHandlers.consens;
                          if (\(nativeEditor)) {
                            const payload = {
                              channel:'first', revision:0, focus:0, surface:'start', language:'de',
                              text:'', placeholder:'Frage', title:'', model:'Model A', editable:true,
                              attach:true, dictate:true, guest:false, newChat:false, submit:'disabled'
                            };
                            const update = () => bridge.postMessage({v:1,type:'chat-controls',payload});
                            if (\(helpers)) {
                              const rows = Array.from({length:8}, (_, i) => ({
                                id:String(i).repeat(32), title:'Agent '+(i+1), detail:'', time:'1:23',
                                state:'running', status:'', provider:'openai'
                              }));
                              Object.assign(payload, {surface:'thread', trayHeight:182, latestInset:182,
                                helpers:{rows, open:true, height:174, gap:8, summary:'Team', detail:'', time:'1:23', state:''}});
                            }
                            if (\(start)) {
                              Object.assign(payload, {menus:true, mark:true, reviewers:'2 KIs', providers:'openai'});
                              const leave = document.createElement('button');
                              leave.textContent = 'Sign out';
                              leave.onclick = () => {
                                Object.assign(payload, {surface:'covered', guest:true});
                                update();
                              };
                              document.body.append(leave);
                            }
                            const restore = document.createElement('button');
                            restore.textContent = 'Restore draft';
                            restore.onclick = () => {
                              payload.revision++;
                              payload.focus++;
                              Object.assign(payload, {text:'6\\n7\\n8', caret:4, submit:'send'});
                              update();
                            };
                            if (!\(selection)) document.body.append(restore);
                            window.App = { ...window.App, nativeChat: { receive(message) {
                              if (message.channel !== payload.channel || message.revision !== payload.revision) return;
                              if (message.action === 'helper') {
                                const row = payload.helpers.rows[message.index];
                                if (message.key === row?.id) {
                                  document.getElementById('dismiss').textContent = row.title;
                                  payload.helpers.rows.forEach(item => item.state = 'done');
                                  Object.assign(payload.helpers, {state:'done', dismiss:'Fertige Helfer ausblenden'});
                                  update();
                                } else if (message.index === -2 && message.key === payload.helpers.rows.at(-1).id) {
                                  document.getElementById('dismiss').textContent = 'Hidden';
                                  Object.assign(payload, {helpers:null, trayHeight:0, latestInset:0});
                                  update();
                                }
                              } else if (message.action === 'project') {
                                document.getElementById('dismiss').textContent = 'Project';
                              } else if (message.action === 'edit') {
                                payload.text = message.text;
                                payload.submit = payload.text ? 'send' : 'disabled';
                                // A busy page has not acknowledged the follow-up yet.
                                // Return must still match the enabled Send button.
                                if (payload.surface === 'start') update();
                              } else if (message.action === 'send') {
                                document.getElementById('dismiss').textContent = 'Sent ' + message.text.split('\\n').join('|');
                                payload.text = '';
                                payload.submit = 'disabled';
                                Object.assign(payload, {surface:'thread', project:true, written:'send', blank:'disabled'});
                                payload.revision++;
                                update();
                              }
                            }}};
                            await update();
                          }
                          const reply = await bridge.postMessage({v:1,type:'ready',payload:{}});
                          const dismiss = document.getElementById('dismiss');
                          if (reply.ok && dismiss.textContent === 'Loading') dismiss.textContent = 'Ready';
                        })()
                        </script>
                        """
                    let status = available() ? "200 OK" : "503 Service Unavailable"
                    let response =
                        "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\n"
                        + "Content-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n" + body
                    connection.send(
                        content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
                }
            }
            server.start(queue: .global())
            wait(for: [ready], timeout: Self.answer)
            return server
        }
    }
#endif
