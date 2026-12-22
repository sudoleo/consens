import ConsensKit
import Observation
import UIKit

/// Where Siri, Shortcuts, the icon's menu and opened files leave what they
/// want until the scene has a shell for it. They reach the app before,
/// after or without a launch, and none of them knows the scene.
@Observable
final class Door {
    static let shared = Door()

    var waiting: Entrance?

    func knock(_ entrance: Entrance) {
        waiting = entrance.following(waiting)
    }

    /// iOS copied the file into the app's inbox, where it would stay.
    func open(file: URL) {
        Task {
            let read = await Task.detached {
                defer { try? FileManager.default.removeItem(at: file) }
                return try? PickedFile.read(file, maxBytes: Bridge.maxOpenedBytes)
            }.value
            if let read { knock(.files([read])) }
        }
    }
}

/// SwiftUI has no word for the icon's menu: a cold start names the chosen
/// row in the scene's connection options, a running app hears it from its
/// scene delegate. SwiftUI keeps the window either way.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if let item = options.shortcutItem { SceneDelegate.take(item) }
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(_ windowScene: UIWindowScene, performActionFor item: UIApplicationShortcutItem) async -> Bool {
        Self.take(item)
    }

    @discardableResult
    static func take(_ item: UIApplicationShortcutItem) -> Bool {
        guard let entrance = Entrance(shortcut: item.type) else { return false }
        Door.shared.knock(entrance)
        return true
    }
}
