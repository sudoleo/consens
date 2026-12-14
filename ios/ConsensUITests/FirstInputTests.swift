import Network
import Synchronization
import XCTest

#if DEBUG
    /// The hosted tests create WebPage after launch. Only a separate process
    /// exercises the real App initializer and UIKit's first touch dispatch.
    final class FirstInputTests: XCTestCase {
        /// The first page after a launch. The app gives it 15 s to answer and
        /// 4 s more to say it stands (Shell.open, Shell.coverLimit). On a cold
        /// CI simulator WebKit started so late that the cover still stood
        /// 20 s after the app was on screen; on a Mac the page is there in 1 s.
        private static let firstPage: TimeInterval = 30

        @MainActor func testFirstTouchAfterLaunchAndRefocus() throws {
            continueAfterFailure = false
            let server = try serveInput()
            defer { server.cancel() }
            let port = try XCTUnwrap(server.port)
            let app = XCUIApplication()
            app.launchEnvironment["CONSENS_BASE_URL"] = "http://127.0.0.1:\(port.rawValue)"
            app.launch()
            let field = app.textViews["Question"]
            XCTAssertTrue(field.waitForExistence(timeout: Self.firstPage))
            field.tap()
            field.typeText("1")
            expectText("1", in: field)
            app.buttons["Close"].tap()
            XCTAssertTrue(app.buttons["Closed"].waitForExistence(timeout: 3))
            field.tap()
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
            let history = app.buttons["navigation.history"]
            XCTAssertTrue(history.waitForExistence(timeout: Self.firstPage))
            XCTAssertEqual(history.label, "Verlauf")
            XCTAssertGreaterThanOrEqual(history.frame.height, 44)
            XCTAssertGreaterThanOrEqual(history.frame.width, 44)
            let chat = app.buttons["navigation.chat"]
            XCTAssertTrue(chat.isSelected)
            // The very first tap can land outside WebKit.
            chat.tap()
            let field = app.textViews["Question"]
            field.typeText("A")
            expectText("A", in: field)
            app.buttons["Close"].tap()
            history.tap()
            XCTAssertTrue(history.wait(for: \.isSelected, toEqual: true, timeout: 4))
            XCTAssertFalse(chat.isSelected)
            app.buttons["navigation.watches"].tap()
            XCTAssertTrue(history.waitForNonExistence(timeout: 4))
            XCTAssertTrue(field.isHittable)
            XCTAssertEqual(field.value as? String, "A")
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
            let field = app.textViews["Question"]
            XCTAssertTrue(field.waitForExistence(timeout: 12))
            field.tap()
            field.typeText("1")
            expectText("1", in: field)
            XCTAssertFalse(retry.exists)
        }

        /// WebKit passes a typed character on to accessibility a moment after
        /// the keystroke. Right after a fresh install the first one arrived
        /// after the read, though it stood in the field.
        @MainActor private func expectText(
            _ text: String, in field: XCUIElement, file: StaticString = #filePath, line: UInt = #line
        ) {
            let typed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", text), object: field)
            _ = XCTWaiter().wait(for: [typed], timeout: 4)
            XCTAssertEqual(field.value as? String, text, file: file, line: line)
        }

        // Use the Debug build's ordinary local origin. No network outside the
        // simulator, production data or extra launch paths in the app.
        private func serveInput(navigation: Bool = false, available: @escaping @Sendable () -> Bool = { true }) throws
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
                        <button id="dismiss" onclick="document.querySelector('textarea').blur()">Close</button>
                        <p><textarea aria-label="Question" style="font-size:18px"
                          onblur="document.getElementById('dismiss').textContent='Closed'"></textarea></p>
                        <script>
                        document.addEventListener('touchstart', () => {}, {passive:true});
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
                        window.webkit.messageHandlers.consens.postMessage({v:1,type:'ready',payload:{}});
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
            wait(for: [ready], timeout: 5)
            return server
        }
    }
#endif
