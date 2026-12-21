import ConsensKit
import SwiftUI

@main
struct ConsensApp: App {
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
    /// tenth of a second, and the first frame does not wait for that.
    @State private var start = StartMemory(store: Defaults()).remembered
    @State private var appearance = AppearanceMemory(store: Defaults()).remembered
    /// A widget's link that arrived before the shell existed (a cold start
    /// from the widget): the shell starts on its page instead of `/app`.
    @State private var link: URL?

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
        }
        .onOpenURL { url in
            if let shell {
                shell.follow(url)
            } else {
                link = url
            }
        }
    }
}
