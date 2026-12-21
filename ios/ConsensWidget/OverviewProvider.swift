import AppIntents
import ConsensKit
import Foundation
import WidgetKit

struct OverviewEntry: TimelineEntry {
    let date: Date
    let state: OpsWidgetState

    /// Made-up figures: the placeholder (which WidgetKit greys out) and the
    /// widget gallery, where no real figure belongs.
    static func sample(at date: Date) -> OverviewEntry {
        OverviewEntry(
            date: date, state: .report(OpsReport(snapshot: .sample(now: date), fetchedAt: date, refreshFailed: false)))
    }
}

/// One load per timeline: the credential the app stored, one request to
/// its origin, the last good snapshot when that fails. When to ask again is
/// `OpsRefresh`'s decision.
struct OverviewProvider: TimelineProvider {
    func placeholder(in context: Context) -> OverviewEntry {
        .sample(at: .now)
    }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (OverviewEntry) -> Void) {
        guard !context.isPreview else { return completion(.sample(at: .now)) }
        Task {
            let now = Date.now
            completion(OverviewEntry(date: now, state: await Self.loader().load(now: now).state))
        }
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<OverviewEntry>) -> Void) {
        Task {
            let now = Date.now
            let load = await Self.loader().load(now: now)
            let entries = OpsRefresh.entryDates(for: load.state, now: now).map {
                OverviewEntry(date: $0, state: load.state)
            }
            let next = OpsRefresh.next(after: load.state, now: now, notBefore: load.notBefore)
            completion(Timeline(entries: entries, policy: next.map(TimelineReloadPolicy.after) ?? .never))
        }
    }

    private static func loader() -> OpsLoader {
        OpsLoader(credentials: credentials, cache: try? FileSnapshotCache.ownContainer(), fetch: OpsTransport.live)
    }

    /// The group the app stored the token in, read once. A build that names
    /// none is broken, like an app without its origin: no quiet fallback to
    /// the widget's private Keychain, where no token ever arrives.
    private static let credentials: KeychainCredentialStore = {
        do {
            return KeychainCredentialStore(
                accessGroup: try OpsKeychainGroup.resolve(
                    infoValue: Bundle.main.object(forInfoDictionaryKey: OpsKeychainGroup.infoKey)))
        } catch {
            fatalError("Config/ConsensWidget-Info.plist: ConsensKeychainGroup is not usable: \(error)")
        }
    }()
}

/// The refresh button of the medium and large widget. Running it is all it
/// takes: WidgetKit asks the provider for a new timeline once a widget's
/// intent returns.
struct RefreshIntent: AppIntent {
    static let title: LocalizedStringResource = "Refresh"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        .result()
    }
}
