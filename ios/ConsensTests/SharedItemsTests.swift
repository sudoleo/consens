import ConsensKit
import Foundation
import Testing
import UIKit
import UniformTypeIdentifiers

@testable import Consens

/// What the share extension left, on its way to the page.
@Suite struct SharedItemsTests {
    private let folder = FileManager.default.temporaryDirectory.appending(path: "shared-\(UUID().uuidString)")

    private func put(_ text: String, in inbox: ShareInbox) throws {
        try inbox.finish(ShareDrop(text: text, files: []), in: try inbox.begin())
    }

    @Test func thePageHearsOfItAndTakesItOnce() async throws {
        let inbox = ShareInbox(folder: folder)
        defer { inbox.clear() }
        let shell = try await BridgeIntegrationTests().page(inbox: inbox)
        _ = try await shell.page.callJavaScript(
            """
            window.views = [];
            window.addEventListener("consens-native:enter", event => {
                views.push(event.detail.view);
                event.preventDefault();
            });
            await App.native.setNavigation({tab: "chat", visible: true, language: "en"});
            await App.native.ready();
            """)
        shell.lookForShared()
        try await Task.sleep(for: .milliseconds(60))
        #expect(try await shell.page.callJavaScript("return views.length") as? Int == 0)

        try put("https://example.org/", in: inbox)
        shell.lookForShared()
        let deadline = ContinuousClock.now + .seconds(5)
        var views: [String] = []
        while views.isEmpty, .now < deadline {
            views = try await shell.page.callJavaScript("return views") as? [String] ?? []
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(views == ["shared"])

        let taken =
            try await shell.page.callJavaScript(
                """
                const first = await App.native.sharedItems("take");
                const again = await App.native.sharedItems("take");
                await App.native.sharedItems("done", first.id);
                const after = await App.native.sharedItems("take");
                return [first.text, String(again.id === first.id), String(after.id)];
                """) as? [String]
        #expect(taken == ["https://example.org/", "true", "undefined"])
        #expect(!inbox.holdsSomething())
    }

    @Test func signingOutEmptiesTheInbox() async throws {
        let inbox = ShareInbox(folder: folder)
        let shell = try await BridgeIntegrationTests().page(inbox: inbox)
        try put("left over", in: inbox)
        #expect(await shell.perform(.sharedItems(.clear)) == .done())
        #expect(!inbox.holdsSomething())
    }

    /// The real App Group in the simulator: app and extension name the same.
    @Test func theAppAndItsExtensionShareOneGroup() throws {
        let group = Bundle.main.object(forInfoDictionaryKey: ShareInbox.infoKey)
        #expect(ShareInbox(group: group) != nil)
        #expect(ShareInbox(group: "") == nil)
        let plugins = try #require(Bundle.main.builtInPlugInsURL)
        let share = try #require(Bundle(url: plugins.appending(path: "ConsensShare.appex")))
        #expect(share.object(forInfoDictionaryKey: ShareInbox.infoKey) as? String == group as? String)
        let app = try #require(Bundle.main.bundleIdentifier)
        let bundle = try #require(share.bundleIdentifier)
        let link = try #require(ShareLink.url(extensionBundle: bundle))
        #expect(ShareLink.opens(link, bundle: app))
        #expect(UIApplication.shared.canOpenURL(link))
    }
}
