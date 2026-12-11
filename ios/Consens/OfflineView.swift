import SwiftUI

/// What stands over the page until it has painted: the launch screen's
/// picture, the mark on the ground at the same place and size, so the
/// change from one to the other cannot be seen. When the page never
/// arrives the same picture says so, with the mark where it was.
struct Cover: View {
    enum State: Equatable {
        case starting
        case offline(retrying: Bool)
    }

    let state: State
    let retry: () -> Void

    /// The launch screen's mark: its asset is drawn at this width
    /// (scripts/render_brand_assets.py, LaunchMark), centred on the screen.
    static let markWidth: CGFloat = 56
    static let markHeight: CGFloat = markWidth * 200 / 279

    var body: some View {
        GeometryReader { screen in
            ZStack {
                Color(.ground)
                Image(.mark)
                    .resizable()
                    .frame(width: Self.markWidth, height: Self.markHeight)
                    .foregroundStyle(Color(.ink))
                    .accessibilityHidden(true)
                if case .offline(let retrying) = state {
                    Offline(
                        retrying: retrying, retry: retry, top: (screen.size.height + Self.markHeight) / 2 + 28,
                        bottom: screen.safeAreaInsets.bottom + 16
                    )
                    .transition(.opacity)
                }
            }
        }
        .ignoresSafeArea()
    }
}

/// The offline view's words under the mark and its one action at the
/// bottom, where the thumb is. `top` and `bottom` are measured on the whole
/// screen, as the mark is placed.
private struct Offline: View {
    let retrying: Bool
    let retry: () -> Void
    let top: CGFloat
    let bottom: CGFloat

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 6) {
                Text("No connection")
                    .font(.system(size: 17, weight: .semibold))
                Text("Check your connection and try again.")
                    .font(.system(size: 15))
                    .foregroundStyle(.secondary)
            }
            .multilineTextAlignment(.center)
            .padding(.top, top)
            .padding(.horizontal, 32)
            Spacer(minLength: 24)
            ZStack {
                if retrying {
                    ProgressView()
                        .accessibilityLabel(Text("Loading"))
                } else {
                    Button(action: retry) {
                        Text("Try again")
                            .font(.system(size: 17, weight: .semibold))
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .contentShape(.rect)
                    }
                    .buttonStyle(Filled())
                }
            }
            .frame(height: 50)
            .padding(.horizontal, 20)
            .padding(.bottom, bottom)
        }
        .ignoresSafeArea()
    }
}

/// Ink on the ground, inverted: the web app's one filled button (.btn),
/// pressed a shade lighter at once.
private struct Filled: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(Color(.ground))
            .background(Color(.ink).opacity(configuration.isPressed ? 0.8 : 1), in: .rect(cornerRadius: 10))
    }
}
