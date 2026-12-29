import ConsensKit
import SwiftUI

struct ChatHeader: View {
    let chat: ChatSession
    let controls: ChatControls
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var explainTemporary = false

    var body: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 10) {
                HStack(spacing: 10) {
                    if controls.surface == .thread && controls.project == true {
                        Button {
                            chat.perform(.project)
                        } label: {
                            ViewThatFits(in: .horizontal) {
                                Label("Updates", systemImage: "chevron.backward")
                                    .font(.subheadline.weight(.semibold))
                                    .padding(.horizontal, 12)
                                    .fixedSize()
                                Image(systemName: "chevron.backward")
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(.capsule)
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .accessibilityLabel(Text("Project updates"))
                        .accessibilityIdentifier("chat.project")
                    }
                    if controls.surface != .start {
                        // Matched to the capsule, its icon would stand on the
                        // model's name until the capsule has moved aside.
                        circle("line.3.horizontal", Text("History"), id: "history") { chat.perform(.history) }
                            .glassEffectTransition(.materialize)
                    }
                    if controls.demoPreview == true {
                        // This is a local example. No answer was requested from the selected model.
                        Label("Demo", systemImage: "play.rectangle")
                            .font(.headline)
                            .frame(minHeight: 44)
                            .accessibilityAddTraits(.isHeader)
                    } else if !controls.model.isEmpty {
                        if controls.menus == true && !controls.guest {
                            modelLabel
                                .accessibilityHidden(true)
                                .overlay { ModelMenuButton(chat: chat, controls: controls) }
                                .glassEffect(.regular.interactive(), in: .capsule)
                        } else {
                            Button {
                                chat.perform(.model)
                            } label: {
                                modelLabel
                            }
                            .buttonStyle(.plain)
                            .glassEffect(.regular.interactive(), in: .capsule)
                            .accessibilityIdentifier("chat.model")
                            .accessibilityHint(Text("Choose model"))
                            .contextMenu {
                                if !controls.title.isEmpty {
                                    Button {
                                        chat.perform(.top)
                                    } label: {
                                        Label(controls.title, systemImage: "arrow.up.to.line")
                                    }
                                }
                            }
                        }
                    } else if controls.surface != .start && !controls.title.isEmpty {
                        Button {
                            chat.perform(.top)
                        } label: {
                            Text(verbatim: controls.title).font(.headline).lineLimit(1).frame(minHeight: 44)
                        }
                        .buttonStyle(.plain)
                    }
                }
                // Only this side. On Send the keyboard goes just before the
                // page's word, and an animated goodbye would show buttons of
                // the start that were not back on screen yet.
                .animation(move, value: controls.surface == .start)
                Spacer(minLength: 0)
                HStack(spacing: 10) {
                    if chat.editing {
                        circle(
                            "keyboard.chevron.compact.down", Text("Hide keyboard"), id: "done", action: chat.endEditing)
                    } else {
                        if controls.guest {
                            login
                        } else if let temporary = controls.temporary {
                            temporaryButton(active: temporary)
                        }
                        if controls.newChat {
                            circle("square.and.pencil", Text("New chat"), id: "new") { chat.perform(.new) }
                        }
                    }
                }
                .animation(move, value: controls.newChat)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 5)
        .foregroundStyle(Color(.ink))
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .environment(\.locale, Locale(identifier: controls.language.rawValue))
        .animation(move, value: chat.editing)
    }

    private var move: Animation? { reduceMotion ? nil : .snappy(duration: 0.26) }

    @ViewBuilder private var login: some View {
        if controls.surface != .start {
            circle("person.crop.circle", Text("Log in"), id: "login") { chat.perform(.login) }
        } else {
            Button {
                chat.perform(.login)
            } label: {
                Text("Log in").font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .capsule)
            .accessibilityIdentifier("chat.login")
            .accessibilityAction(named: Text("Sign up")) { chat.perform(.signup) }
        }
    }

    private var modelLabel: some View {
        HStack(spacing: 6) {
            Text(verbatim: controls.model)
                .font(.body.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            Image(systemName: "chevron.down")
                .font(.caption.weight(.bold))
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 15)
        .frame(minHeight: 44)
        .contentShape(.capsule)
    }

    private func temporaryButton(active: Bool) -> some View {
        Button {
            if active && controls.surface == .thread {
                explainTemporary = true
            } else {
                chat.perform(.temporary)
            }
        } label: {
            ZStack {
                // The dashed bubble is consens' temporary-chat mark.
                Circle().trim(from: 0, to: 0.9)
                    .stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round, dash: [4, 4.65], dashPhase: 6.3))
                    .rotationEffect(.degrees(151))
                    .frame(width: 18, height: 18)
                Path { path in
                    path.move(to: CGPoint(x: 6, y: 17.5))
                    path.addLine(to: CGPoint(x: 3, y: 18))
                    path.addLine(to: CGPoint(x: 3.6, y: 15))
                }
                .stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                .frame(width: 22, height: 22)
            }
            .foregroundStyle(active ? Color(.ground) : Color(.ink))
            .frame(width: 44, height: 44)
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(active ? Color(.ink) : nil).interactive(), in: .circle)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: active)
        .accessibilityLabel(Text("Temporary chat"))
        .accessibilityIdentifier("chat.temporary")
        .accessibilityAddTraits(active ? .isSelected : [])
        .alert(Text("Temporary chat"), isPresented: $explainTemporary) {
            Button("OK") {}
        } message: {
            Text("This chat disappears when you leave it.")
        }
    }

    private func circle(_ symbol: String, _ label: Text, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 19, weight: .medium))
                .frame(width: 44, height: 44)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityLabel(label)
        .accessibilityIdentifier("chat.\(id)")
        .accessibilityShowsLargeContentViewer {
            Label {
                label
            } icon: {
                Image(systemName: symbol)
            }
        }
    }
}
