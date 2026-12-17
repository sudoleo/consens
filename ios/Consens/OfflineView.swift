import SwiftUI

/// The mark keeps its launch-screen position until the keyboard needs
/// the lower part of the window, including on a slow first connection.
struct Cover: View {
    let phase: Shell.Phase
    let retrying: Bool
    let retry: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var waiting = false

    /// The launch screen's mark (scripts/render_brand_assets.py, LaunchMark).
    static let markWidth: CGFloat = 56
    static let markHeight: CGFloat = markWidth * 200 / 279

    var body: some View {
        GeometryReader { screen in
            let insets = screen.safeAreaInsets
            let middle = (screen.size.height + insets.bottom - insets.top) / 2
            let centre = insets.bottom > 100 && !phase.failed ? max(0, screen.size.height - 100) / 2 : middle
            if phase.failed {
                VStack(spacing: 24) {
                    // In landscape or with large text the message can move
                    // up before it needs to scroll. The action stays in reach.
                    ViewThatFits(in: .vertical) {
                        message.padding(.top, max(0, centre - Self.markHeight / 2))
                        message.frame(maxHeight: .infinity)
                        words.frame(maxHeight: .infinity)
                        ScrollView { words }.scrollBounceBehavior(.basedOnSize)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    retryButton
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 16)
                .transition(.opacity)
            } else {
                mark
                    .position(x: screen.size.width / 2, y: centre)
                    .task {
                        // A fast start should never flash a spinner.
                        try? await Task.sleep(for: .milliseconds(1300))
                        guard !Task.isCancelled else { return }
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { waiting = true }
                    }
                if waiting {
                    ProgressView()
                        .accessibilityLabel(Text("Loading"))
                        .position(x: screen.size.width / 2, y: centre + Self.markHeight / 2 + 38)
                }
            }
        }
        .background(Color(.ground).ignoresSafeArea())
        .foregroundStyle(Color(.ink))
    }

    private var mark: some View {
        Image(.mark)
            .resizable()
            .frame(width: Self.markWidth, height: Self.markHeight)
            .accessibilityHidden(true)
    }

    private var message: some View {
        VStack(spacing: 24) {
            mark
            words
        }
    }

    private var words: some View {
        VStack(spacing: 8) {
            if phase == .offline {
                Text("No connection").font(.title3.weight(.semibold))
                Text("We’ll try again when you’re back online.")
                    .font(.subheadline)
                    .foregroundStyle(Color(.ink).opacity(0.68))
            } else {
                Text("consens is unavailable").font(.title3.weight(.semibold))
            }
        }
        .accessibilityElement(children: .combine)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var retryButton: some View {
        Button(action: retry) {
            Text("Try again")
                .font(.headline)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 28)
                .padding(.vertical, 14)
                .frame(minWidth: 168, minHeight: 50)
                .opacity(retrying ? 0 : 1)
                .overlay {
                    if retrying { ProgressView().tint(Color(.ground)) }
                }
        }
        .buttonStyle(Filled())
        .disabled(retrying)
        .accessibilityLabel(retrying ? Text("Loading") : Text("Try again"))
        .accessibilityIdentifier("launch.retry")
    }
}

private struct Filled: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(Color(.ground))
            .background(Color(.ink).opacity(configuration.isPressed ? 0.8 : 1), in: .capsule)
            .contentShape(.capsule)
    }
}
