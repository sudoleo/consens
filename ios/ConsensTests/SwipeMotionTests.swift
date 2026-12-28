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

    @Test func aHeldHistoryRowStartsGentlyAndCanBeCaughtMidGlide() async throws {
        let points = try await sample(
            """
            const row = document.querySelector(".bookmark");
            const left = () => row.getBoundingClientRect().left;
            touch(row, "down", 300, 0);
            touch(row, "move", 180, 40);
            await frame();
            const held = left();
            touch(row, "up", 180, 250);
            const slide = row.getAnimations().find(a => a.transitionProperty === "translate");
            slide.pause();
            const at = part => { slide.currentTime = part * slide.effect.getTiming().duration; return left() };
            const start = at(0), early = at(.1), middle = at(.5);
            touch(row, "down", 160, 300);
            touch(row, "move", 172, 320);
            await frame();
            return [held, start, early, middle, left()];
            """)
        try #require(points.count == 5)
        #expect(abs(points[0] - points[1]) < 0.1)
        let travel = points[1] - points[3]
        #expect(travel > 10)
        #expect(points[1] - points[2] < travel * 0.1)
        #expect(abs(points[4] - points[3] - 2) < 1)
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
        let scripts = try ["motion", "native-quote", "native-list-swipe", "popover"].map { name in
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
            App.chatRow = {actions: () => ["pin", "delete", "settle"].map(action => ({action, label: action, path:"M0 0"}))};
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
