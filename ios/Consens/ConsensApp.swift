import ConsensKit
import SwiftUI

@main
struct ConsensApp: App {
    private let shell: Shell?

    init() {
        // Start navigation while SwiftUI builds the first scene. A view's
        // .task would wait for the web view and cover to be mounted.
        shell = Self.hostsTests ? nil : Shell.launch()
        shell?.start()
    }

    var body: some Scene {
        WindowGroup {
            if let shell {
                ShellView(shell: shell)
            } else {
                Color(.ground).ignoresSafeArea()
            }
        }
    }

    /// Under `xcodebuild test` the app only hosts ConsensTests: it loads no
    /// page, so a test run never reaches consens.io and never leaves that
    /// page's theme in the memory of the app the simulator starts next.
    static let hostsTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
}
