// The app the test with a real simulator builds and uses (tests/connect/simulator.real.mjs).
import SwiftUI

@main
struct Sample: App {
    var body: some Scene { WindowGroup { Drinks() } }
}

struct Drinks: View {
    @State private var name = ""
    @State private var cups = 3
    @State private var list = ["Espresso", "Flat White", "Matcha Latte"]

    var body: some View {
        NavigationStack {
            List {
                Section("Today") {
                    HStack {
                        Text("Cups")
                        Spacer()
                        Text("\(cups)").monospacedDigit().foregroundStyle(.secondary).accessibilityIdentifier("cups")
                    }
                    Button("Add a cup") {
                        cups += 1
                        print("cups: \(cups)")
                    }
                }
                Section("Favourites") {
                    ForEach(list, id: \.self) { Text($0) }
                    TextField("New drink", text: $name).onSubmit {
                        list.append(name)
                        name = ""
                    }
                }
                Section { Button("Crash", role: .destructive) { fatalError("Out of beans") } }
            }
            .navigationTitle("Coffee")
        }
        .tint(.brown)
    }
}
