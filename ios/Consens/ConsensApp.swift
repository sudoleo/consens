import ConsensKit
import SwiftUI
import WebKit

@main
struct ConsensApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate

    /// WebKit starts its network process with the first question to the data
    /// store and the page's own process only after it. Asked here, that is
    /// done by the time the first frame stands. No page is made for it: see
    /// ShellScene.
    init() {
        guard !Self.hostsTests else { return }
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { _ in }
    }

    var body: some Scene {
        WindowGroup {
            if Self.hostsTests {
                Color(.ground).ignoresSafeArea()
            } else {
                ShellScene()
            }
        }
    }

    /// The hosted tests supply their own pages. The UI test launches a
    /// separate app process with a loopback origin and the normal scene.
    static let hostsTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
}

/// Construct WebPage only after SwiftUI has mounted the scene. Creating it
/// during App.init can leave UIKit without a valid target for the first
/// touch on a field. Deferring just the navigation is not sufficient.
struct ShellScene: View {
    @State private var shell: Shell?
    @State private var chat = ChatSession()
    /// What the shell will remember too. Making it and its page takes a
    /// tenth of a second, and the first frame does not wait for that. Not the
    /// start where the app opens on the chat it was left in.
    @State private var start =
        ChatMemory(store: Defaults()).remembered() == nil ? StartMemory(store: Defaults()).remembered : nil
    @State private var appearance = AppearanceMemory(store: Defaults()).remembered
    /// A widget's link that arrived before the shell existed (a cold start
    /// from the widget): the shell starts on its page instead of `/app`.
    @State private var link: URL?
    private let door = Door.shared

    var body: some View {
        // One expression for both, so that the views stay the same.
        ShellView(
            shell: shell, chat: chat, start: shell == nil ? (link == nil ? start : nil) : shell?.start,
            appearance: shell == nil ? appearance : shell?.appearance
        )
        .task {
            guard shell == nil else { return }
            let instance = Shell.launch(chat: chat)
            shell = instance
            instance.start(at: link)
            link = nil
            letIn()
        }
        .onChange(of: door.waiting, initial: true) { letIn() }
        .onOpenURL { url in
            if url.isFileURL {
                door.open(file: url)
            } else if ShareLink.opens(url, bundle: Bundle.main.bundleIdentifier ?? "") {
                // Without a shell yet: it looks when its page arrives.
                shell?.lookForShared()
            } else if let chat = AppLink.chat(in: url) {
                door.knock(.chat(chat))
            } else if let shell {
                shell.follow(url)
            } else {
                link = url
            }
        }
    }

    private func letIn() {
        guard let shell, let entrance = door.waiting else { return }
        door.waiting = nil
        shell.enter(entrance)
    }
}
