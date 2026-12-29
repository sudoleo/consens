import Testing
import UIKit

@testable import Consens

@MainActor @Suite struct ChatScrollTests {
    @Test(arguments: [60, 80, 90, 120])
    func aSendTakesOneFifthOfASecond(at hz: Int) {
        let fps = Float(hz)
        let range = CAFrameRateRange.chat(upTo: hz)
        #expect(range.preferred == fps && range.maximum == fps && range.minimum == min(fps, 80))
        let interval = 1 / Double(hz)
        var path = ChatTravel(from: 100, to: 340, sending: true, now: 0, interval: interval)
        var previous: CGFloat = 100
        for frame in 1...(hz / 5) {
            let time = Double(frame) * interval
            let y = path.advance(at: time)
            let remaining = 1 - time / 0.2
            #expect(y > previous && abs(y - (340 - 240 * remaining * remaining)) < 0.01)
            previous = y
        }
        #expect(abs(previous - 340) < 0.01)
    }

    @Test(arguments: [30, 60, 120])
    func aLateParagraphDoesNotJumpInTheLastFrame(of hz: Int) {
        let interval = 1 / Double(hz)
        var path = ChatTravel(from: 0, to: 120, sending: true, now: 0, interval: interval)
        for frame in 1..<(hz / 5) { _ = path.advance(at: Double(frame) * interval) }
        path.target = 360
        var control = ChatTravel(from: 120, to: 360, sending: false, now: 0, interval: interval)
        let last = path.advance(at: 0.2)
        #expect(abs(last - control.advance(at: interval)) < 0.001)
        var previous = last
        for frame in 1...hz {
            let y = path.advance(at: 0.2 + Double(frame) * interval)
            #expect(y >= previous && y <= 360)
            previous = y
        }
        #expect(360 - previous < 0.01)
    }

    @Test(arguments: [false, true])
    func aMissedFrameKeepsTheLastDisplayCadence(sending: Bool) {
        var path = ChatTravel(from: 0, to: 280, sending: sending, now: 0, interval: 1 / 120)
        _ = path.advance(at: 1 / 120)
        var reference = path
        #expect(abs(path.advance(at: 0.25) - reference.advance(at: 2 / 120)) < 0.001)
        #expect(abs(path.advance(at: 0.25 + 1 / 60) - reference.advance(at: 3 / 120)) < 0.001)
        #expect(abs(path.advance(at: 0.25 + 2 / 60) - reference.advance(at: 4 / 120)) > 1)
    }

    @Test(arguments: [false, true])
    func aLateWebKitCommitStartsWithTheFirstVisibleFrame(sending: Bool) {
        let dt = 1.0 / 120
        var path = ChatTravel(from: 180, to: 480, sending: sending, now: 0, interval: dt)
        var reference = path
        for frame in 1...23 {
            #expect(path.advance(at: Double(frame) * dt, through: 180) == 180)
        }
        for frame in 1...48 {
            let shown = path.advance(at: Double(frame + 23) * dt, through: 480)
            #expect(abs(shown - reference.advance(at: Double(frame) * dt)) < 0.001)
        }
    }

    @Test func aGestureOrAnExternalScrollStopsTheDisplayLink() async throws {
        final class Page: UIScrollView {
            var touched = false
            var coasting = false
            override var isTracking: Bool { touched }
            override var isDecelerating: Bool { coasting }
            override func stopScrollingAndZooming() {
                coasting = false
                super.stopScrollingAndZooming()
            }
        }
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        let view = Page(frame: window.bounds)
        view.contentInsetAdjustmentBehavior = .never
        view.contentSize = CGSize(width: window.bounds.width, height: 6000)
        host.view.addSubview(view)
        window.isHidden = false
        let ride = ChatScroll(view)
        defer {
            ride.stop()
            window.isHidden = true
        }
        #expect(!ride.moving)
        try #require(ride.move(to: 1000, sending: true))
        view.touched = true
        try await until { !ride.moving }
        #expect(view.contentOffset.y == 0)
        view.touched = false
        try #require(ride.move(to: 2000, sending: false))
        view.contentOffset.y = 175
        try await until { !ride.moving }
        #expect(view.contentOffset.y == 175)
        view.coasting = true
        try #require(ride.move(to: 600, sending: false))
        try await until { !ride.moving }
        #expect(view.coasting && view.contentOffset.y == 175)
        try #require(ride.move(to: 720, sending: true))
        #expect(!view.coasting)
        try #require(ride.move(to: 744, sending: false))
        try await until { !ride.moving }
        #expect(abs(view.contentOffset.y - 744) < 0.5)
        try #require(ride.move(to: 790, sending: false))
        ride.stop()
        #expect(!ride.moving)
    }
}
