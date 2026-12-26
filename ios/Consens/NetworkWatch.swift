import Network

/// Says when the device has a way to the internet again, so the offline
/// view can try by itself instead of waiting for a tap.
final class NetworkWatch {
    private let monitor = NWPathMonitor()
    private var online: Bool?
    var offline: Bool { online == false }

    /// `onMissing`: the first look found no way.
    func start(onMissing: @escaping @MainActor () -> Void, onReturn: @escaping @MainActor () -> Void) {
        monitor.pathUpdateHandler = { [weak self] path in
            let satisfied = path.status == .satisfied
            MainActor.assumeIsolated {
                guard let self else { return }
                let before = self.online
                self.online = satisfied
                if !satisfied, before == nil { onMissing() }
                // Only the step from no way to a way, not every change of route.
                if satisfied, before == false { onReturn() }
            }
        }
        monitor.start(queue: .main)
    }

    deinit {
        monitor.cancel()
    }
}
