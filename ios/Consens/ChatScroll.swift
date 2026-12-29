import UIKit

extension CAFrameRateRange {
    static func chat(upTo framesPerSecond: Int) -> Self {
        let maximum = Float(min(framesPerSecond, 120))
        return Self(minimum: min(80, maximum), maximum: maximum, preferred: maximum)
    }
}

/// A send has a fixed arrival time. Only lines added along the way trail
/// behind it, at the same pace on either side of the arrival.
struct ChatTravel {
    private var line: CGFloat
    private var speed: CGFloat = 0
    private let distance: CGFloat
    private var age: TimeInterval = 0
    private var last: TimeInterval
    private var interval: TimeInterval
    var target: CGFloat

    init(from start: CGFloat, to end: CGFloat, sending: Bool, now: TimeInterval, interval: TimeInterval) {
        line = sending ? end : start
        distance = line - start
        target = end
        last = now
        self.interval = interval
    }

    mutating func advance(at now: TimeInterval, through end: CGFloat = .infinity) -> CGFloat {
        let elapsed = max(0, now - last)
        last = now
        // Resume at the last cadence after a missed update. A sustained
        // change of refresh rate is picked up on the next update.
        let dt = elapsed > interval * 1.5 ? interval : elapsed
        if (0.004...0.034).contains(elapsed) { interval = elapsed }
        let waiting = self
        age += dt
        if target <= line {
            line = target
            speed = 0
        } else {
            // Exact critically damped step (chat-scroll.js, catchUp).
            let gap = target - line
            let drift = gap / 0.048 - speed
            let decay = exp(-dt / 0.048)
            speed = (speed + drift * dt / 0.048) * decay
            line = min(target, target - (gap + drift * dt) * decay)
        }
        let left = max(0, 1 - age / 0.2)
        let y = line - distance * left * left
        // WebKit can deliver the new height to the script before UIKit.
        // Advancing through an invisible part of the curve would make the
        // first painted paragraph jump straight to its resting place.
        if y > end + 0.5 {
            self = waiting
            return end
        }
        return y
    }
}

/// A page can be busy building a table for several display updates. It
/// sends destinations, never frames. Keep WebKit's own scroll view, gesture
/// recognizers, zoom policy and interactive keyboard dismissal.
@MainActor final class ChatScroll {
    private weak var scroll: UIScrollView?
    private var link: CADisplayLink?
    var moving: Bool { link != nil }
    private var travel: ChatTravel?
    private var requestedAt: TimeInterval = 0
    private var expected: CGFloat = 0

    init(_ view: UIScrollView) {
        scroll = view
    }

    func stop() {
        link?.invalidate()
        link = nil
        travel = nil
    }

    func move(to top: Int, sending: Bool) -> Bool {
        guard let scroll, let scene = scroll.window?.windowScene, scroll.zoomScale == 1,
            !UIAccessibility.isReduceMotionEnabled
        else {
            stop()
            return false
        }
        let y = scroll.contentOffset.y
        let target = CGFloat(top)
        guard target > y, scroll.isScrollEnabled, !scroll.isTracking, !scroll.isDragging else {
            stop()
            return true
        }
        // A tap on Send takes over a coasting page. A new line from the
        // server never competes with the reader's swipe.
        if scroll.isDecelerating {
            guard sending else {
                stop()
                return true
            }
            scroll.stopScrollingAndZooming()
        }
        requestedAt = CACurrentMediaTime()
        if !sending, travel != nil, abs(y - expected) <= 1 {
            travel?.target = target
        } else {
            let from = sending && target - y > scroll.bounds.height ? target - 120 : y
            let interval = 1 / Double(max(1, scene.screen.maximumFramesPerSecond))
            travel = ChatTravel(from: from, to: target, sending: sending, now: requestedAt, interval: interval)
            expected = y
        }
        if link == nil {
            let display = CADisplayLink(target: self, selector: #selector(step(_:)))
            display.preferredFrameRateRange = .chat(upTo: scene.screen.maximumFramesPerSecond)
            display.add(to: .main, forMode: .common)
            link = display
        }
        return true
    }

    @objc private func step(_ display: CADisplayLink) {
        let now = display.targetTimestamp
        guard let scroll, scroll.window != nil, var path = travel, scroll.isScrollEnabled, !scroll.isTracking,
            !scroll.isDragging,
            !scroll.isDecelerating, abs(scroll.contentOffset.y - expected) <= 1
        else { return stop() }
        // The script message may precede the commit of the taller document.
        // Never bounce past the current end or chase a discarded layout.
        let end = scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom
        let next = UIAccessibility.isReduceMotionEnabled ? path.target : path.advance(at: now, through: end)
        travel = path
        let final = path.target - next <= 0.5
        let top = min(end, final ? path.target : next)
        if top > scroll.contentOffset.y {
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: top), animated: false)
            expected = scroll.contentOffset.y
        }
        if expected >= path.target - 0.5 || now - requestedAt > 1 { stop() }
    }
}
