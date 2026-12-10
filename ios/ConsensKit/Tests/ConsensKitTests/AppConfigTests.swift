import Foundation
import Testing

@testable import ConsensKit

@Suite struct AppConfigTests {
    @Test func takesTheInfoPlistOrigin() throws {
        let config = try AppConfig.resolve(infoValue: "https://www.consens.io", override: nil)
        #expect(config.origin.absoluteString == "https://www.consens.io")
        #expect(config.home.absoluteString == "https://www.consens.io/app")
    }

    @Test func anOverrideWinsForALocalServer() throws {
        let config = try AppConfig.resolve(infoValue: "https://www.consens.io", override: "http://localhost:8000/")
        #expect(config.home.absoluteString == "http://localhost:8000/app")
    }

    @Test func anEmptyOverrideIsIgnored() throws {
        let config = try AppConfig.resolve(infoValue: "https://www.consens.io", override: "  ")
        #expect(config.origin.absoluteString == "https://www.consens.io")
    }

    @Test(arguments: [
        ("http://consens.io", AppConfig.Problem.insecure("http://consens.io")),
        ("https://www.consens.io/app", .notAnOrigin("https://www.consens.io/app")),
        ("https://www.consens.io?x=1", .notAnOrigin("https://www.consens.io?x=1")),
        ("https://user@consens.io", .notAnOrigin("https://user@consens.io")),
        ("consens.io", .notAnOrigin("consens.io")),
    ])
    func refusesWhatIsNotASafeOrigin(_ value: String, _ problem: AppConfig.Problem) {
        #expect(throws: problem) { try AppConfig.resolve(infoValue: value, override: nil) }
    }

    @Test func needsAnOrigin() {
        #expect(throws: AppConfig.Problem.missing) { try AppConfig.resolve(infoValue: nil, override: nil) }
    }
}

@Suite struct HostPolicyTests {
    let policy = HostPolicy(config: try! AppConfig(origin: URL(string: "https://www.consens.io")!))

    @Test(arguments: [
        ("https://www.consens.io/app", true, NavigationTarget.shell),
        ("https://WWW.CONSENS.io:443/s/abc", true, .shell),
        ("https://www.consens.io/__/auth/handler", true, .shell),
        ("about:blank", true, .shell),
        ("https://en.wikipedia.org/wiki/Consensus", true, .browser),
        ("http://consens.io/app", true, .browser),
        ("https://www.consens.io.evil.example/app", true, .browser),
        ("https://www.youtube-nocookie.com/embed/x", false, .shell),
        ("about:srcdoc", false, .shell),
        ("blob:https://www.consens.io/1234", true, .blocked),
        ("data:text/html,hi", true, .blocked),
        ("mailto:hello@consens.io", true, .system),
        ("tel:+4930123", true, .system),
        ("tel:+4930123", false, .blocked),
        ("javascript:alert(1)", true, .blocked),
        ("file:///etc/hosts", true, .blocked),
        ("itms-apps://apps.apple.com", true, .blocked),
    ])
    func sendsEachAddressWhereItBelongs(_ address: String, _ mainFrame: Bool, _ target: NavigationTarget) throws {
        #expect(policy.target(for: try #require(URL(string: address)), mainFrame: mainFrame) == target)
    }

    @Test(arguments: [
        ("https://www.consens.io/s/abc", NavigationTarget.browser),
        ("https://example.org/", .browser),
        ("about:blank", .blocked),
        ("blob:https://www.consens.io/1234", .blocked),
        ("mailto:hello@consens.io", .system),
    ])
    func aNewWindowNeverOpensInTheShell(_ address: String, _ target: NavigationTarget) throws {
        #expect(policy.target(for: try #require(URL(string: address)), mainFrame: true, newWindow: true) == target)
    }

    @Test func knowsItsOwnFrameOrigin() throws {
        #expect(policy.isOwnOrigin(scheme: "https", host: "www.consens.io", port: 0))
        #expect(policy.isOwnOrigin(scheme: "https", host: "www.consens.io", port: 443))
        #expect(!policy.isOwnOrigin(scheme: "https", host: "www.consens.io", port: 8443))
        #expect(!policy.isOwnOrigin(scheme: "http", host: "www.consens.io", port: 0))
        #expect(!policy.isOwnOrigin(scheme: "https", host: "pages.consens.io", port: 0))
        let local = HostPolicy(config: try AppConfig(origin: try #require(URL(string: "http://localhost:8000"))))
        #expect(local.isOwnOrigin(scheme: "http", host: "localhost", port: 8000))
        #expect(!local.isOwnOrigin(scheme: "http", host: "localhost", port: 0))
    }

    @Test func aLocalServerIsItsOwnOrigin() throws {
        let local = HostPolicy(config: try AppConfig(origin: try #require(URL(string: "http://localhost:8000"))))
        #expect(local.target(for: try #require(URL(string: "http://localhost:8000/app")), mainFrame: true) == .shell)
        #expect(local.target(for: try #require(URL(string: "http://localhost:9000/app")), mainFrame: true) == .browser)
        #expect(local.target(for: try #require(URL(string: "https://www.consens.io/app")), mainFrame: true) == .browser)
    }
}
