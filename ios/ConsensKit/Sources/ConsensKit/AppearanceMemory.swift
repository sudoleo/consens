import Foundation

/// The page's last theme, kept across starts. The page says its theme only
/// once it runs; until then the cover, the status bar and the window show
/// this one, so a dark page never opens on a white screen (or a light one
/// on a black). The page keeps its choice itself (it stores the system's
/// on the first visit), so the last one it said is the one it will say.
public struct AppearanceMemory {
    static let key = "consens.appearance.v1"
    private let store: any PreferenceStore

    public init(store: any PreferenceStore = UserDefaults.standard) {
        self.store = store
    }

    /// Nil before the page ever said one: the system's then.
    public var remembered: Appearance? {
        store.string(forKey: Self.key).flatMap(Appearance.init(rawValue:))
    }

    public func remember(_ appearance: Appearance) {
        guard remembered != appearance else { return }
        store.set(appearance.rawValue, forKey: Self.key)
    }
}

/// Where a remembered value lives: UserDefaults in the app; in the tests
/// a dictionary, as a defaults domain stays on the disk after them.
public protocol PreferenceStore: AnyObject {
    func string(forKey key: String) -> String?
    func set(_ value: Any?, forKey key: String)
}

extension UserDefaults: PreferenceStore {}
