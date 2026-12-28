import ConsensKit
import UIKit
import UserNotifications

/// What iOS does about notifications, for tests to stand in for.
protocol NoticeSystem: AnyObject {
    var registered: Bool { get }
    func permission() async -> PushPermission
    /// iOS's own question. It is asked once, afterwards this only returns.
    func ask() async
    /// Answered through `Notices.arrived`.
    func register()
    func unregister()
    /// The notifications on the Lock Screen, by the chat they are about.
    func delivered() async -> [(id: String, chat: String)]
    func remove(_ ids: [String])
    func removeAll()
}

/// Notifications while the app is closed (docs/ios-app.md, "Mitteilungen").
/// They come from the server alone; the app never makes one of its own, so
/// none is shown twice.
final class Notices {
    static let shared = Notices(system: SystemNotices())

    private let system: any NoticeSystem
    private let live: LiveRuns
    private let runs: RunsDisplay
    private let limit: Duration
    private var waiting: [UUID: CheckedContinuation<Data?, Never>] = [:]

    init(
        system: any NoticeSystem, live: LiveRuns = .shared, runs: RunsDisplay = .shared,
        limit: Duration = .seconds(20)
    ) {
        self.system = system
        self.live = live
        self.runs = runs
        self.limit = limit
    }

    func handle(_ request: PushRequest) async -> BridgeReply {
        switch request {
        case .status:
            return .push(await system.permission(), registered: system.registered)
        case .ask:
            await system.ask()
            return .push(await system.permission(), registered: system.registered)
        case .register:
            guard await system.permission() == .granted, let token = await address() else { return .refused(.failed) }
            return .registered(
                token: token.hex, environment: PushEnvironment.current)
        case .unregister:
            system.unregister()
            system.removeAll()
            live.clear()
            runs.signOff()
            return .push(await system.permission(), registered: false)
        }
    }

    /// Apple answers through the app delegate, and without a connection not
    /// at all.
    private func address() async -> Data? {
        let id = UUID()
        let timer = Task { [limit] in
            try? await Task.sleep(for: limit)
            guard !Task.isCancelled else { return }
            waiting.removeValue(forKey: id)?.resume(returning: nil)
        }
        defer { timer.cancel() }
        return await withCheckedContinuation { continuation in
            waiting[id] = continuation
            system.register()
        }
    }

    func arrived(_ token: Data?) {
        let answered = waiting
        waiting = [:]
        for continuation in answered.values { continuation.resume(returning: token) }
    }

    /// The chat stands on screen: what was said of it is over.
    func seen(_ chat: String) {
        Task {
            let over = await system.delivered().filter { $0.chat == chat }.map(\.id)
            if !over.isEmpty { system.remove(over) }
        }
    }
}

extension PushEnvironment {
    static var current: PushEnvironment {
        #if targetEnvironment(simulator)
            .development
        #else
            PushEnvironment(
                profile: Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
                    .flatMap { try? Data(contentsOf: $0) })
        #endif
    }
}

final class SystemNotices: NoticeSystem {
    private var center: UNUserNotificationCenter { .current() }

    var registered: Bool { UIApplication.shared.isRegisteredForRemoteNotifications }

    func permission() async -> PushPermission {
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: .undecided
        case .denied: .denied
        default: .granted
        }
    }

    func ask() async { _ = try? await center.requestAuthorization(options: [.alert, .sound]) }
    func register() { UIApplication.shared.registerForRemoteNotifications() }
    func unregister() { UIApplication.shared.unregisterForRemoteNotifications() }

    func delivered() async -> [(id: String, chat: String)] {
        await center.deliveredNotifications().map { ($0.request.identifier, $0.request.content.threadIdentifier) }
    }

    func remove(_ ids: [String]) { center.removeDeliveredNotifications(withIdentifiers: ids) }
    func removeAll() { center.removeAllDeliveredNotifications() }
}

/// iOS does not promise the main thread for these.
extension AppDelegate: UNUserNotificationCenterDelegate {
    /// In front the app shows the answer itself.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        if let news = PushNews(response.notification.request.content.userInfo) {
            Task { @MainActor in Door.shared.knock(.chat(news.chat)) }
        }
        completionHandler()
    }
}
