import ConsensKit
import SwiftUI

/// The waveform and time stay with the microphone in WebKit. Neither the
/// recording nor the stream of level updates needs to cross the bridge.
struct DictationButtons: View {
    let chat: ChatSession
    let voice: ChatControls.Voice

    var body: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 12) {
                Button {
                    chat.voiceAction(.voiceCancel, for: voice)
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 20, weight: .medium))
                        .frame(width: 56, height: 56)
                        .contentShape(.circle)
                }
                .accessibilityLabel(Text("Cancel dictation"))
                .accessibilityIdentifier("voice.cancel")
                .glassEffect(.regular.interactive(), in: .circle)
                if voice.canFinish {
                    Button {
                        chat.voiceAction(.voiceDraft, for: voice)
                    } label: {
                        Image(systemName: "pencil")
                            .font(.system(size: 23, weight: .medium))
                            .frame(width: 56, height: 56)
                            .contentShape(.circle)
                    }
                    .accessibilityLabel(Text("Edit before sending"))
                    .accessibilityIdentifier("voice.edit")
                    .glassEffect(.regular.interactive(), in: .circle)
                }
                if voice.canFinish || voice.phase == .retry {
                    Button {
                        chat.voiceAction(voice.phase == .retry ? .voiceRetry : .voiceSend, for: voice)
                    } label: {
                        HStack(spacing: 9) {
                            Image(
                                systemName: voice.phase == .recording
                                    ? "stop.fill"
                                    : voice.phase == .retry ? "arrow.clockwise" : "arrow.up"
                            )
                            .font(.system(size: 17, weight: .semibold))
                            .accessibilityHidden(true)
                            actionTitle
                                .font(.headline)
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                        }
                        .padding(.horizontal, 18)
                        .frame(minHeight: 56)
                        .foregroundStyle(Color(.ground))
                        .background(Color(.ink), in: .capsule)
                        .contentShape(.capsule)
                    }
                    .accessibilityIdentifier(voice.phase == .retry ? "voice.retry" : "voice.send")
                }
            }
            .foregroundStyle(Color(.ink))
            .buttonStyle(.plain)
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .padding(.horizontal, 12)
        .padding(.bottom, 28)
    }

    private var actionTitle: Text {
        if voice.phase == .retry { return Text("Try again") }
        if voice.phase == .paused { return Text("Send recording") }
        return Text("Stop & send")
    }
}
