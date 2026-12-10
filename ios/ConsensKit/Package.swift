// swift-tools-version: 6.2
import PackageDescription

// The app's logic, kept out of the app target so `swift test` checks it on
// the Mac without a simulator (docs/ios-app.md).
let package = Package(
    name: "ConsensKit",
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [
        .library(name: "ConsensKit", targets: ["ConsensKit"])
    ],
    targets: [
        .target(
            name: "ConsensKit",
            swiftSettings: [.treatAllWarnings(as: .error)]
        ),
        .testTarget(
            name: "ConsensKitTests",
            dependencies: ["ConsensKit"],
            // The bridge fixtures are the contract: tests/js/native-bridge.test.mjs
            // reads the same files for the web side.
            resources: [.copy("Fixtures")],
            swiftSettings: [.treatAllWarnings(as: .error)]
        ),
    ]
)
