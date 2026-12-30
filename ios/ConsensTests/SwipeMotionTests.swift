import Testing
import UIKit
import WebKit

/// WebKit's presentation of an interrupted CSS or Web Animation is what
/// the finger has to catch. The inline style already names the destination.
@MainActor @Suite struct SwipeMotionTests {
    @Test func aSecondPullTakesTheParagraphFromItsReturnTrip() async throws {
        let points = try await sample(
            """
            const p = document.querySelector("p");
            const left = () => p.getBoundingClientRect().left;
            const start = left();
            touch(p, "down", 280);
            touch(p, "move", 220);
            await frame();
            touch(p, "cancel", 220);
            const flight = p.getAnimations()[0];
            flight.pause();
            flight.currentTime = 50;
            const before = left();
            touch(p, "down", 270);
            touch(p, "move", 259);
            await frame();
            const held = left();
            if (flight.playState !== "idle") flight.finish();
            const after = left();
            touch(p, "move", 235);
            await frame();
            const moved = left();
            touch(p, "cancel", 235);
            for (const animation of p.getAnimations()) animation.finish();
            return [start, before, held, after, moved, left()];
            """)
        try #require(points.count == 6)
        #expect(points[0] - points[1] > 10)
        #expect(abs(points[1] - points[2]) < 2)
        #expect(abs(points[2] - points[3]) < 0.1)
        #expect(points[4] < points[3] - 1)
        #expect(abs(points[5] - points[0]) < 0.1)
    }

    /// iOS moves a history row. The page adds nothing but the places it may
    /// come to rest at: closed, open at the buttons and, pulled far, the exit.
    @Test func aHistoryRowRestsClosedOpenAndPulledFarOnlyOutside() async throws {
        let points = try await sampleRow(
            """
            const rests = async at => { await pull(at); row.style.scrollSnapType = ""; await frame(); await frame(); const left = row.scrollLeft; row.style.scrollSnapType = "none"; return left; };
            const closed = await rests(width * .2), open = await rests(width * .8);
            await pull(stop - 4);
            const near = row.hasAttribute("data-armed") ? 1 : 0;
            await pull(stop + 6);
            const far = row.hasAttribute("data-armed") ? 1 : 0;
            await pull(stop + 2);
            return [closed, open - width, near, far, row.hasAttribute("data-armed") ? 1 : 0, scrollX];
            """)
        try #require(points.count == 6)
        #expect(abs(points[0]) < 1)
        #expect(abs(points[1]) < 1)
        // Armed past the threshold, and no longer once the finger turns back.
        #expect(points[2...5].elementsEqual([0, 1, 0, 0]))
    }

    @Test func theRingAndCheckFollowThePullInBothDirections() async throws {
        let points = try await sampleRow(
            """
            const sample = async distance => {
              await pull(distance);
              return [relative(), stroke(".swipe-charge"), stroke(".swipe-check")];
            };
            const middle = Math.round((width + stop) * .5);
            return [...await sample(width), ...await sample(middle), ...await sample(Math.ceil(stop) + 2), ...await sample(middle)];
            """)
        try #require(points.count == 12)
        #expect(points[0] - points[6] > 100)
        #expect(abs(points[3] - (points[0] + points[6]) / 2) < 3)
        for stroke in [1, 2] {
            #expect(abs(points[stroke] - 100) < 0.5)
            #expect(abs(points[stroke + 3] - 50) < 2)
            #expect(abs(points[stroke + 6]) < 0.5)
        }
        for i in 0..<3 {
            #expect(abs(points[3 + i] - points[9 + i]) < 0.1)
        }
    }

    @Test(arguments: [false, true])
    func aSettledChatLeavesBeforeItIsGone(tap: Bool) async throws {
        let points = try await sampleRow(
            """
            const tap = \(tap);
            await pull(tap ? width : stop + 12);
            const settle = button(), seen = [];
            // On the window, ahead of the page's own listener: that one takes the button away on the last step.
            window.addEventListener("scroll", () => { if (settle.isConnected) seen.push(settle.getBoundingClientRect().right); }, true);
            finger("touchend");
            // Without the places to rest: they could take the row there at once.
            if (tap) settle.click(); else row.scrollTo({left: row.scrollWidth, behavior: "smooth"});
            for (let i = 0; i < 120 && row.isConnected; i++) await frame();
            return [row.isConnected ? 1 : 0, seen.length, seen.at(-1), scrollX];
            """)
        try #require(points.count == 4)
        #expect(points[0] == 0)
        #expect(points[1] > 3)
        // Nothing of it was left on the screen when the action ran.
        #expect(points[2] < 40)
        #expect(points[3] == 0)
    }

    @Test(arguments: [false, true])
    func aFloatingSheetFollowsTheFingerThroughRelease(dismiss: Bool) async throws {
        let points = try await sample(
            """
            const sheet = document.createElement('div');
            sheet.dataset.popover = '';
            sheet.dataset.sheet = 'in';
            sheet.dataset.sheetGrip = '';
            sheet.style.height = '300px';
            document.body.append(sheet);
            App.popover.pull(sheet, { dismiss: () => {
              sheet.style.removeProperty('translate');
              sheet.dataset.sheet = 'out';
              return true;
            }});
            const move = (type,y,time) => {
              const event = new PointerEvent("pointer" + type, {bubbles:true, pointerType:"mouse", clientY:y});
              Object.defineProperty(event, "timeStamp", {value:time});
              sheet.dispatchEvent(event);
            };
            const start = sheet.getBoundingClientRect();
            const y = () => sheet.getBoundingClientRect().top - start.top;
            const distance = \(dismiss ? 240 : 70);
            move("down", 10, 0);
            move("move", 10 + distance, 120);
            move("up", 10 + distance, \(dismiss ? 121 : 350));
            const a = sheet.getAnimations().find(a => a.transitionProperty === "translate");
            a.pause();
            const timing = a.effect.getTiming();
            const at = part => { a.currentTime = part * timing.duration; return y() };
            return [start.height, timing.duration, at(0), at(.01), at(1)];
            """)
        try #require(points.count == 5)
        #expect(abs(points[2] - (dismiss ? 240 : 70)) < 0.1)
        #expect(dismiss ? points[4] > points[0] : abs(points[4]) < 0.1)
        let speed = (points[3] - points[2]) / (points[1] * 0.01)
        #expect(abs(speed - (dismiss ? 2 : 0)) < 0.1)
    }

    private func sampleRow(_ script: String) async throws -> [Double] {
        try await sample(
            """
            const row = document.querySelector(".bookmark");
            row.toggleAttribute("data-pulls", true);
            const finger = type => {
              const event = new Event(type, {bubbles: true});
              Object.defineProperty(event, "touches", {value: type === "touchstart" ? [{}] : []});
              row.dispatchEvent(event);
            };
            // The places to rest would take a scroll from script there at once.
            row.style.scrollSnapType = "none";
            const pull = async distance => { row.scrollLeft = distance; await frame(); await frame(); };
            finger("touchstart");
            await pull(20);
            const button = () => row.querySelector('[data-action="settle"]');
            const relative = () => button().getBoundingClientRect().left - row.getBoundingClientRect().right + row.scrollLeft;
            const stroke = part => parseFloat(getComputedStyle(button().querySelector(part)).strokeDashoffset);
            const width = parseFloat(row.style.getPropertyValue("--swipe-width")), stop = Math.max(width + 40, innerWidth * .55);
            \(script)
            """)
    }

    private func sample(_ script: String) async throws -> [Double] {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        let web = WKWebView(frame: window.bounds)
        host.view.addSubview(web)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        let checkout = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        let scripts = try ["motion", "native-quote", "native-list-swipe", "native-swipe-icons", "popover"].map { name in
            try String(contentsOf: checkout.appending(path: "static/js/\(name).js"), encoding: .utf8)
        }
        let css = try ["foundation", "overlays", "native-navigation", "native-glass"].map { name in
            try String(contentsOf: checkout.appending(path: "static/css/\(name).css"), encoding: .utf8)
        }.joined(separator: "\n")
        web.loadHTMLString(
            """
            <!doctype html><html class="native-app native-tabs native-tabs-ready"><meta name="viewport" content="width=device-width">
            <style>\(css)</style>
            <main id="agentAnswerBody"><p>Ein Absatz zum Zitieren</p></main>
            <aside id="appSidebar" class="active"><div id="bookmarksContainer">
              <div class="bookmark" data-id="a">Verlauf</div>
            </div></aside>
            <script>
            window.App = {native: {can: () => true}, nativeChat: {quoteTarget: () => "one"}};
            App.t = word => word;
            App.chatRow = {actions: () => ["pin", "delete", "settle"].map(action => ({
              action, label: action, full: action === "settle", run: () => document.querySelector(".bookmark").remove()
            }))};
            \(scripts.joined(separator: "\n"))
            </script>
            """, baseURL: nil)
        try await until { !web.isLoading && web.scrollView.contentSize.height > 0 }
        let values = try await web.callAsyncJavaScript(
            """
            const frame = () => new Promise(requestAnimationFrame);
            const touch = (element, type, x, time) => {
              const event = new PointerEvent("pointer" + type, {
                bubbles: true, isPrimary: true, pointerType: "touch", pointerId: 1, clientX: x, clientY: 28
              });
              if (time != null) Object.defineProperty(event, "timeStamp", {value: time});
              element.dispatchEvent(event);
            };
            \(script)
            """, arguments: [:], in: nil, contentWorld: .page)
        return try #require(values as? [Double])
    }
}
