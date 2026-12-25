import Testing

/// Counts its own looks instead of reading a clock: a CI simulator can hold
/// the whole app for minutes, and a deadline would be over before the test
/// has looked once more. Without such a pause it gives up after a minute.
func until(_ condition: () async throws -> Bool, sourceLocation: SourceLocation = #_sourceLocation) async throws {
    for _ in 0..<3_000 {
        if try await condition() { return }
        try await Task.sleep(for: .milliseconds(20))
    }
    try #require(try await condition(), sourceLocation: sourceLocation)
}
