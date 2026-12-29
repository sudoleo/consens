import ConsensKit
import Testing
import UIKit

@testable import Consens

@MainActor @Suite struct TabSlideTests {
    private let size = CGSize(width: 360, height: 52)

    private func drag(_ x: CGFloat, _ y: CGFloat = 26, from previous: TabSlide? = nil) -> TabSlide {
        TabSlide(origin: .chat, at: CGPoint(x: x, y: y), in: size, previous: previous)
    }

    @Test func historyIsLeftOfChatForBothTapsAndSliding() {
        let stops = [45, 135, 225, 315].map { drag(CGFloat($0)).target }
        #expect(stops == [.history, .chat, .watches, .profile])
        #expect(TabSlide.center(of: .history, width: 90) == 45)
        #expect(TabSlide.center(of: .chat, width: 90) == 135)
    }

    @Test func aBoundaryDoesNotFlickerWhenTheThumbRestsOnIt() {
        let first = drag(45)
        #expect(first.target == .history)
        #expect(drag(93, from: first).target == .history)
        let next = drag(97, from: first)
        #expect(next.target == .chat)
        #expect(drag(88, from: next).target == .chat)
        #expect(drag(83, from: next).target == .history)
    }

    @Test func liftingAtTheExactCenterStillAnimatesTheMarkerBackToSize() {
        let stop = TabSlide.center(of: .history, width: 90)
        let held = TabSlide.Marker(finger: stop, stop: stop)
        let resting = TabSlide.Marker(finger: nil, stop: stop)
        #expect(held.center == resting.center)
        #expect(held != resting)
    }

    @Test func theEndsGiveALittleAndLeavingCancels() {
        #expect(drag(-5).target == .history)
        #expect(drag(365).target == .profile)
        #expect(drag(0).center < 45 && drag(0).center > 36)
        #expect(drag(360).center > 315 && drag(360).center < 324)
        #expect(drag(135, -24).target == nil)
        #expect(drag(135, 80).target == nil)
        #expect(drag(225, from: drag(135, -24)).target == .watches)
    }
}
