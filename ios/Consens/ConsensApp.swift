import ConsensKit
import SwiftUI

@main
struct ConsensApp: App {
    @State private var shell = Shell.launch()

    var body: some Scene {
        WindowGroup {
            ShellView(shell: shell)
        }
    }
}
