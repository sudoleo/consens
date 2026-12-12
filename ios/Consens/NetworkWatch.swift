import Network

/// Says when the device has a way to the internet again, so the offline
/// view can try by itself instead of waiting for a tap.
final class NetworkWatch {
    private let monitor = NWPathMonitor()
    private var online: Bool?
    var offline: Bool { online == false }

    func start(onReturn: @escaping @MainActor () -> Void) {
        monitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            MainActor.assumeIsolated {
                guard let self else { return }
                defer { self.online = satisfied }
                // Only the step from no way to a way, not every change of route.
                if satisfied, self.online == false { onReturn() }
            }
        }
        monitor.start(queue: .main)
    }

    deinit {
        monitor.cancel()
    }
}
