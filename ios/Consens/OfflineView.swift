import SwiftUI

/// What shows instead of an empty page when consens cannot be reached.
struct OfflineView: View {
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            Image(.mark)
                .resizable()
                .scaledToFit()
                .frame(width: 44)
                .foregroundStyle(.primary)
                .padding(.bottom, 8)
                .accessibilityHidden(true)
            Text("consens isn’t reachable")
                .font(.headline)
            Text("Check your connection and try again.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button("Try again", action: retry)
                .buttonStyle(.bordered)
                .padding(.top, 8)
        }
        .padding(32)
    }
}
