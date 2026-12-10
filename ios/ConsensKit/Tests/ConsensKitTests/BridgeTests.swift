import Foundation
import Testing
import UniformTypeIdentifiers

@testable import ConsensKit

/// The bridge fixtures are shared with tests/js/native-bridge.test.mjs: what
/// the web posts there is what is decoded here.
@Suite struct BridgeTests {
    @Test func manifestMatchesTheFixture() throws {
        let fixture = try Fixture.json("manifest")
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder.canonical.encode(BridgeManifest.current))
        #expect(encoded as? NSDictionary == fixture as? NSDictionary)
    }

    @Test func injectionScriptCarriesTheManifest() throws {
        let script = try BridgeManifest.current.injectionScript()
        #expect(
            script.contains(
                #"{"capabilities":["appearance","open-external","save-file","sign-in.google"],"version":1}"#))
        #expect(script.contains(#"Object.defineProperty(window, "consensNative""#))
    }

    @Test func saveFileDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("save-file") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        let command = try BridgeRequest.decode(request).get()
        #expect(
            command
                == .saveFile(
                    SharedFile(
                        name: try #require(expected["name"]), mime: try #require(expected["mime"]),
                        data: Data(try #require(expected["text"]).utf8))))
    }

    @Test func openExternalDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("open-external") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(request).get() == .openExternal(try #require(URL(string: expected["url"]!))))
    }

    @Test func appearanceDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("appearance") as? [String: Any])
        let expected = try #require(fixture["expected"] as? [String: String])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        let scheme = try #require(expected["scheme"].flatMap(Appearance.init(rawValue:)))
        #expect(try BridgeRequest.decode(request).get() == .appearance(scheme))
    }

    @Test func signInWithGoogleDecodesAsTheFixtureExpects() throws {
        let fixture = try #require(try Fixture.json("sign-in-google") as? [String: Any])
        let request = try JSONSerialization.data(withJSONObject: try #require(fixture["request"]))
        #expect(try BridgeRequest.decode(request).get() == .signInWithGoogle)
    }

    @Test(arguments: try Fixture.refusals())
    func refusesWhatItCannotDo(_ refusal: Refusal) {
        #expect(BridgeRequest.decode(refusal.request) == .failure(refusal.failure), "\(refusal.why)")
    }

    @Test func refusesAFileLargerThanTheLimit() throws {
        let data = String(repeating: "A", count: (Bridge.maxFileBytes / 3 + 2) * 4)
        let request = try JSONSerialization.data(withJSONObject: [
            "v": 1, "type": "save-file",
            "payload": ["name": "big.bin", "mime": "application/octet-stream", "data": data],
        ])
        #expect(BridgeRequest.decode(request) == .failure(.tooLarge))
    }

    @Test func repliesEncodeAsTheFixturesSay() throws {
        let fixture = try #require(try Fixture.json("replies") as? [String: NSDictionary])
        var replies: [String: BridgeReply] = [
            "done": .done(), "completed": .done(completed: true), "dismissed": .done(completed: false),
            "refused": .refused(.tooLarge), "cancelled": .refused(.cancelled),
        ]
        let token = try #require(fixture["signedIn"]?["idToken"] as? String)
        replies["signedIn"] = .signedIn(idToken: token)
        #expect(Set(replies.keys) == Set(fixture.keys))
        for (name, reply) in replies {
            let encoded = try JSONSerialization.jsonObject(with: reply.json()) as? NSDictionary
            #expect(encoded == fixture[name], "\(name)")
        }
    }
}

@Suite struct SharedFileTests {
    @Test(arguments: [
        ("notes", "text/markdown", "notes.md"),
        ("Bericht", "application/pdf", "Bericht.pdf"),
        ("table.csv", "text/plain", "table.csv"),
        ("data", "application/x-unknown-thing", "data"),
    ])
    func namesTheFileSoTheShareSheetKnowsIt(_ name: String, _ mime: String, _ fileName: String) {
        #expect(SharedFile(name: name, mime: mime, data: Data()).fileName == fileName)
    }
}

@Suite struct FileNameTests {
    @Test(arguments: [
        ("report.pdf", "report.pdf"),
        ("../../etc/passwd", "-..-etc-passwd"),
        ("Q3: Umsatz/Kosten.csv", "Q3- Umsatz-Kosten.csv"),
        ("  .hidden  ", "hidden"),
        ("line\nbreak.txt", "linebreak.txt"),
        ("", FileName.fallback),
        ("...", FileName.fallback),
    ])
    func makesNamesSafe(_ name: String, _ safe: String) {
        #expect(FileName.safe(name) == safe)
    }

    @Test func keepsTheExtensionOfALongName() {
        let safe = FileName.safe(String(repeating: "a", count: 300) + ".docx")
        #expect(safe.count == FileName.maxLength)
        #expect(safe.hasSuffix(".docx"))
    }

    @Test(arguments: [
        (String?("IMG_0001"), UTType.jpeg, "IMG_0001.jpeg"),
        ("IMG_0001.HEIC", .jpeg, "IMG_0001.jpeg"),
        ("photo.JPG", .jpeg, "photo.JPG"),
        ("Screenshot 2026-12-10.png", .png, "Screenshot 2026-12-10.png"),
        ("Album/Strand", .png, "Album-Strand.png"),
        (nil, .jpeg, "photo.jpeg"),
    ])
    func namesAPickedPhotoByItsType(_ suggested: String?, _ type: UTType, _ name: String) {
        #expect(FileName.picked(suggested: suggested, as: type) == name)
    }
}

struct Refusal: CustomTestStringConvertible, Sendable {
    let why: String
    let request: Data
    let failure: BridgeFailure

    var testDescription: String { why }
}

enum Fixture {
    static func json(_ name: String) throws -> Any {
        let url = try #require(
            Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures/bridge"))
        return try JSONSerialization.jsonObject(with: Data(contentsOf: url))
    }

    static func refusals() throws -> [Refusal] {
        let list = try #require(try json("refused") as? [[String: Any]])
        return try list.map { item in
            let why = try #require(item["why"] as? String)
            let request = try #require(item["request"])
            let failure = try #require((item["failure"] as? String).flatMap(BridgeFailure.init(rawValue:)))
            return Refusal(why: why, request: try JSONSerialization.data(withJSONObject: request), failure: failure)
        }
    }
}
