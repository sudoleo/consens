import ObjectiveC
import SwiftUI
import UIKit
import WebKit

/// SwiftUI's `WebView` keeps its `WKWebView` to itself. The few things it has
/// no modifier for (iOS 26, 27) are set on that view, found once it stands
/// in the window: this anchor sits behind it and looks.
struct WebViewAnchor: UIViewRepresentable {
    let found: (WKWebView) -> Void

    func makeUIView(context: Context) -> Probe {
        Probe(found: found)
    }

    func updateUIView(_ uiView: Probe, context: Context) {}

    final class Probe: UIView {
        private let found: (WKWebView) -> Void
        private weak var webView: WKWebView?
        private var attempts = 0

        init(found: @escaping (WKWebView) -> Void) {
            self.found = found
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isHidden = true
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) is not used")
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            search()
        }

        private func search() {
            guard webView == nil, let window else { return }
            if let web = window.firstSubview(of: WKWebView.self) {
                webView = web
                found(web)
                return
            }
            // SwiftUI may add the web view a moment after its background.
            attempts += 1
            guard attempts < 120 else { return }
            Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(16))
                self?.search()
            }
        }
    }
}

extension UIView {
    fileprivate func firstSubview<View: UIView>(of type: View.Type) -> View? {
        var queue: [UIView] = [self]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if let match = view as? View { return match }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }
}

/// What makes the web view behave like the rest of the app.
enum WebViewTuning {
    @discardableResult
    static func apply(to webView: WKWebView, selection: SelectionMenu? = nil) -> Bool {
        let scroll = webView.scrollView
        // Pulling the chat down takes the keyboard along, as in Messages.
        scroll.keyboardDismissMode = .interactive
        // Keep WebKit's own touch delivery and cancellation policy. Changing
        // it interferes with UIKit's coordination of pending touches across
        // the scroll view, content view and keyboard gesture recognizers.
        // The page moves up and down only. Sideways it never gives, so a
        // diagonal drag cannot pull it off the edges. Up and down it
        // overshoots softly at both ends as iOS lists do, and that overshoot
        // is also what lets a pull take the keyboard away on a page with
        // nothing to scroll. `bounces` stays as WebKit has it: WebKit sets
        // each axis from the page's overscroll-behavior on every update, so
        // the page decides where it may overshoot (components-input.css).
        scroll.alwaysBounceHorizontal = false
        // "Find in chat" (Shell.perform); a hardware keyboard's Cmd+F too.
        webView.isFindInteractionEnabled = true
        // Should anything still show past the page, it is the app's ground.
        webView.underPageBackgroundColor = UIColor(resource: .ground)
        webView.window?.backgroundColor = UIColor(resource: .ground)
        return WebContent.install(in: webView, selection: selection)
    }
}

/// A page that holds itself still (History over the chat, `html.is-held`) lets
/// its scroll view glide on, on a phone even without an end. Until that is
/// over iOS takes every tap in the page for the one that stops the glide, and
/// no row opens. The page cannot end it, a script's scroll leaves it running.
///
/// WebKit switches scrolling off past the public setter, so nothing tells of
/// it but the glide's own next step. The shell calls `stop` as well, when the
/// page says that something lies over the chat: a glide against the end of the
/// page may take no further step.
@MainActor final class GlideStop {
    private weak var scroll: UIScrollView?
    private var observation: NSKeyValueObservation?

    init(_ scroll: UIScrollView) {
        self.scroll = scroll
        observation = scroll.observe(\.contentOffset) { [weak self] scroll, _ in
            MainActor.assumeIsolated {
                guard !scroll.isScrollEnabled, scroll.isDecelerating else { return }
                self?.stop()
            }
        }
    }

    func stop() {
        guard let scroll, scroll.isDecelerating else { return }
        // Past an end the page would otherwise stay pulled out.
        let inset = scroll.adjustedContentInset
        let top = -inset.top
        let end = max(top, scroll.contentSize.height + inset.bottom - scroll.bounds.height)
        let place = CGPoint(x: scroll.contentOffset.x, y: min(max(scroll.contentOffset.y, top), end))
        scroll.setContentOffset(place, animated: false)
    }
}

/// WebKit puts its own bar (previous, next, done) above the keyboard for
/// every field of a page, and no public API takes it away (iOS 26, 27).
/// It cost the composer 45 points and, on the start screen, hid Send.
///
/// The view that has the focus for the page (WebKit's private
/// `WKContentView`) answers `inputAccessoryView` with that bar; a subclass
/// made at run time answers nil. This same responder builds the edit menu
/// for a range in the page. Only public Objective-C runtime calls, and
/// each step checks what it finds: if WebKit renames or reshapes the view,
/// nothing changes and the bar simply stays.
enum WebContent {
    static let contentViewClass = "WKContentView"
    static let subclassName = "ConsensDocumentContentView"
    private static var selectionKey: UInt8 = 0

    @discardableResult
    static func install(in webView: WKWebView, selection: SelectionMenu? = nil) -> Bool {
        guard
            let content = webView.scrollView.subviews.first(where: {
                NSStringFromClass(object_getClass($0) ?? UIView.self) == contentViewClass
            }),
            let subclass = subclass(of: object_getClass(content))
        else { return false }
        objc_setAssociatedObject(content, &selectionKey, selection, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        object_setClass(content, subclass)
        return true
    }

    /// The class without the bar, made once. Nil if the base is not what it
    /// should be or lacks the getter.
    static func subclass(of base: AnyClass?) -> AnyClass? {
        if let made = NSClassFromString(subclassName) {
            return class_getSuperclass(made) == base ? made : nil
        }
        let selector = #selector(getter: UIResponder.inputAccessoryView)
        guard let base, let original = class_getInstanceMethod(base, selector),
            let made = objc_allocateClassPair(base, subclassName, 0)
        else { return nil }
        let none: @convention(block) (AnyObject) -> UIView? = { _ in nil }
        guard class_addMethod(made, selector, imp_implementationWithBlock(none), method_getTypeEncoding(original)),
            preserveEditMenu(of: base, in: made)
        else {
            objc_disposeClassPair(made)
            return nil
        }
        objc_registerClassPair(made)
        return made
    }

    /// Ask WebKit to populate its own commands first. Neither the system
    /// copy operation nor menus on other views are replaced.
    private static func preserveEditMenu(of base: AnyClass, in made: AnyClass) -> Bool {
        let selector = #selector(UIResponder.buildMenu(with:))
        guard let method = class_getInstanceMethod(base, selector) else { return false }
        typealias BuildMenu = @convention(c) (AnyObject, Selector, AnyObject) -> Void
        let inherited = unsafeBitCast(method_getImplementation(method), to: BuildMenu.self)
        let build: @convention(block) (UIView, any UIMenuBuilder) -> Void = { view, builder in
            inherited(view, selector, builder)
            guard builder.system == .context, builder.menu(for: .standardEdit) != nil,
                let selection = objc_getAssociatedObject(view, &selectionKey) as? SelectionMenu
            else { return }
            builder.insertSibling(selection.group(), afterMenu: .standardEdit)
        }
        return class_addMethod(made, selector, imp_implementationWithBlock(build), method_getTypeEncoding(method))
    }
}
