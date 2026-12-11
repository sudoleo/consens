import ConsensKit
import SwiftUI

@main
struct ConsensApp: App {
    @State private var shell = Shell.launch()

    var body: some Scene {
        WindowGroup {
            if Self.hostsTests {
                Color(.ground).ignoresSafeArea()
            } else {
                ShellView(shell: shell)
            }
        }
    }

    /// Under `xcodebuild test` the app only hosts ConsensTests: it loads no
    /// page, so a test run never reaches consens.io and never leaves that
    /// page's theme in the memory of the app the simulator starts next.
    static let hostsTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
}
