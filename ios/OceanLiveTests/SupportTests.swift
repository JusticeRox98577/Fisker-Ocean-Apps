import XCTest
@testable import OceanLive

/// When "Charged to …" fires.
final class ChargeTargetAlertTests: XCTestCase {
    func testFiresOncePerCharge() {
        var a = ChargeTargetAlert()
        XCTAssertFalse(a.check(soc: 78, mode: .charging, target: 80))
        XCTAssertTrue(a.check(soc: 80, mode: .charging, target: 80))
        XCTAssertFalse(a.check(soc: 81, mode: .charging, target: 80))
        // The connection dropped and came back: the same charge.
        XCTAssertFalse(a.check(soc: 82, mode: .parked, target: 80))
        XCTAssertFalse(a.check(soc: 83, mode: .charging, target: 80))
    }

    func testFiresWhenTheLevelIsPassedWhileTheLinkIsDown() {
        var a = ChargeTargetAlert()
        XCTAssertFalse(a.check(soc: 79, mode: .charging, target: 80))
        // The link dropped. Back again, the car reads as parked until charging is certain.
        XCTAssertFalse(a.check(soc: 79, mode: .parked, target: 80))
        XCTAssertFalse(a.check(soc: 81, mode: .parked, target: 80))
        XCTAssertTrue(a.check(soc: 81, mode: .charging, target: 80))
        XCTAssertFalse(a.check(soc: 90, mode: .charging, target: 80))
        // Driven off below the level: the next charge starts above it.
        XCTAssertFalse(a.check(soc: 76, mode: .parked, target: 80))
        XCTAssertFalse(a.check(soc: 78, mode: .charging, target: 80))
        XCTAssertFalse(a.check(soc: 78, mode: .driving, target: 80))
        XCTAssertFalse(a.check(soc: 85, mode: .charging, target: 80))
    }

    func testNotForAChargeThatStartsAboveTheLevel() {
        var a = ChargeTargetAlert()
        XCTAssertFalse(a.check(soc: 85, mode: .charging, target: 80))
        XCTAssertFalse(a.check(soc: 90, mode: .charging, target: 80))
    }

    func testReadyAgainAfterADriveOrARealDrop() {
        var a = ChargeTargetAlert()
        _ = a.check(soc: 78, mode: .charging, target: 80)
        XCTAssertTrue(a.check(soc: 80, mode: .charging, target: 80))
        XCTAssertFalse(a.check(soc: 79, mode: .driving, target: 80))
        XCTAssertFalse(a.check(soc: 79, mode: .charging, target: 80))
        XCTAssertTrue(a.check(soc: 80, mode: .charging, target: 80))
        XCTAssertFalse(a.check(soc: 76.9, mode: .parked, target: 80))
        XCTAssertFalse(a.check(soc: 77, mode: .charging, target: 80))
        XCTAssertTrue(a.check(soc: 80, mode: .charging, target: 80))
    }
}

/// When the app sends to ABRP.
final class AbrpPacingTests: XCTestCase {
    private let t0: Int64 = 1_700_000_000_000

    func testOneRequestAtATime() {
        var p = AbrpPacing()
        XCTAssertTrue(p.start(now: t0, everyMs: 5000, token: "t", key: "k"))
        XCTAssertFalse(p.start(now: t0 + 60_000, everyMs: 5000, token: "t", key: "k"))
        p.finished(.sent, token: "t", key: "k")
        XCTAssertFalse(p.start(now: t0 + 4000, everyMs: 5000, token: "t", key: "k"))
        XCTAssertTrue(p.start(now: t0 + 5000, everyMs: 5000, token: "t", key: "k"))
    }

    func testWaitsLongerAfterFailures() {
        var p = AbrpPacing()
        var t = t0
        for wait: Int64 in [10_000, 20_000, 40_000] {
            XCTAssertTrue(p.start(now: t, everyMs: 5000, token: "t", key: "k"))
            p.finished(.failed("No internet"), token: "t", key: "k")
            XCTAssertFalse(p.start(now: t + wait - 1, everyMs: 5000, token: "t", key: "k"))
            t += wait
        }
        for _ in 0..<10 {
            XCTAssertTrue(p.start(now: t, everyMs: 5000, token: "t", key: "k"))
            p.finished(.failed("No internet"), token: "t", key: "k")
            t += AbrpPacing.maxWaitMs
        }
        XCTAssertTrue(p.start(now: t, everyMs: 5000, token: "t", key: "k"))
        p.finished(.sent, token: "t", key: "k")
        XCTAssertTrue(p.start(now: t + 5000, everyMs: 5000, token: "t", key: "k"))
    }

    func testStopsWhenTheTokenIsRefusedUntilItChanges() {
        var p = AbrpPacing()
        XCTAssertTrue(p.start(now: t0, everyMs: 5000, token: "t", key: "k"))
        p.finished(.rejected("ABRP rejected the token or API key"), token: "t", key: "k")
        XCTAssertFalse(p.start(now: t0 + 3_600_000, everyMs: 5000, token: "t", key: "k"))
        XCTAssertTrue(p.start(now: t0 + 3_600_000, everyMs: 5000, token: "new", key: "k"))
    }

    func testTriesARefusedTokenOnceMoreOnTheNextConnection() {
        var p = AbrpPacing()
        XCTAssertTrue(p.start(now: t0, everyMs: 5000, token: "t", key: "k"))
        // A connection that starts while a request is on its way doesn't send a second one.
        p.newConnection()
        XCTAssertFalse(p.start(now: t0 + 5000, everyMs: 5000, token: "t", key: "k"))
        p.finished(.rejected("ABRP rejected the token or API key"), token: "t", key: "k")
        XCTAssertFalse(p.start(now: t0 + 10_000, everyMs: 5000, token: "t", key: "k"))
        p.newConnection()
        XCTAssertTrue(p.start(now: t0 + 15_000, everyMs: 5000, token: "t", key: "k"))
    }
}

/// Files with the car's data, and what an earlier run left open.
final class PrivateFileTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("OceanLiveTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws { try FileManager.default.removeItem(at: dir) }

    func testMissingFileIsAnEmptyList() {
        let file = dir.appendingPathComponent("list.json")
        XCTAssertEqual(PrivateFile.read(file), .missing)
        XCTAssertEqual(PrivateFile.list(Int.self, from: file), [])
    }

    func testDamagedFileIsMovedAside() throws {
        let file = dir.appendingPathComponent("list.json")
        PrivateFile.write(Data("[1,2".utf8), to: file)
        XCTAssertEqual(PrivateFile.list(Int.self, from: file), [])
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        XCTAssertEqual(left.count, 1)
        XCTAssertTrue(left[0].hasPrefix("list.corrupt-"))
        XCTAssertTrue(left[0].hasSuffix(".json"))
        XCTAssertEqual(try Data(contentsOf: dir.appendingPathComponent(left[0])), Data("[1,2".utf8))
    }

    func testFilesStayOutOfBackups() throws {
        let file = dir.appendingPathComponent("list.json")
        for text in ["[1]", "[1,2]"] {
            PrivateFile.write(Data(text.utf8), to: file)
            // A new URL: the old one keeps the values it has read.
            let values = try URL(fileURLWithPath: file.path).resourceValues(forKeys: [.isExcludedFromBackupKey])
            XCTAssertEqual(values.isExcludedFromBackup, true)
        }
        XCTAssertEqual(PrivateFile.list(Int.self, from: file), [1, 2])
    }

    func testAnOlderVersionsFileLeavesBackupsOnceRead() throws {
        let file = dir.appendingPathComponent("list.json")
        try Data("[1]".utf8).write(to: file)
        XCTAssertEqual(PrivateFile.list(Int.self, from: file), [1])
        let values = try URL(fileURLWithPath: file.path).resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
    }

    func testDamagedCopiesAreDeletedWithTheRest() throws {
        for name in ["fault-scans.corrupt-1.json", "fault-scans.corrupt-2.json", "fault-scans.json", "business-log.corrupt-3.json"] {
            try Data("x".utf8).write(to: dir.appendingPathComponent(name))
        }
        PrivateFile.removeAside(dir.appendingPathComponent("fault-scans.json"))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted(), ["business-log.corrupt-3.json", "fault-scans.json"])
    }

    func testOpenSessionIsRecoveredOnce() {
        let drive = HistoryEntry(kind: .Drive, start: 0, end: 600_000, kwh: 2, distanceKm: 8)
        let short = HistoryEntry(kind: .Drive, start: 700_000, end: 710_000, kwh: 0.1, distanceKm: 0.4)
        XCTAssertEqual(OpenSessionStore.recovered([drive, short], into: []), [drive])
        XCTAssertEqual(OpenSessionStore.recovered([drive], into: [drive]), [])
    }
}

final class SecurityAccessSettingsTests: XCTestCase {
    func testAgreementIsAcceptedPerVersionAndAccount() throws {
        var s = Settings()
        XCTAssertFalse(s.eulaAccepted(version: "2026-12-17", account: "a"))
        s.eulaVersion = "2026-12-17"
        s.eulaAccount = "a"
        XCTAssertTrue(s.eulaAccepted(version: "2026-12-17", account: "a"))
        XCTAssertFalse(s.eulaAccepted(version: "2027-01-01", account: "a"))
        XCTAssertFalse(s.eulaAccepted(version: "2026-12-17", account: "b"))
        XCTAssertFalse(s.eulaAccepted(version: "2026-12-17", account: nil))
        let back = try JSONDecoder().decode(Settings.self, from: JSONEncoder().encode(s))
        XCTAssertTrue(back.eulaAccepted(version: "2026-12-17", account: "a"))
        // An older version only saved that some agreement was accepted: ask again.
        let old = try JSONDecoder().decode(Settings.self, from: Data(#"{"eulaAccepted":true}"#.utf8))
        XCTAssertFalse(old.eulaAccepted(version: "2026-12-17", account: "a"))
    }
}

/// What an earlier install left in the Keychain.
final class SecretLeftoversTests: XCTestCase {
    /// Stands in for the Keychain: what is in it can't be read or deleted before the first unlock.
    private final class Keychain {
        var items = [SecretStore.novaKeyAccount: "key", SecretStore.tokenAccount: "token"]
        var locked = false
        func read(_ account: String) -> String? { items[account].map { locked ? nil : $0 } ?? "" }
        func delete(_ account: String) -> Bool {
            if locked && items[account] != nil { return false }
            items[account] = nil
            return true
        }
    }

    private let suite = "OceanLiveTests.secrets"
    private var defaults: UserDefaults!
    private var keychain: Keychain!

    override func setUpWithError() throws {
        defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        keychain = Keychain()
    }

    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    /// One run of the app.
    private func launch() -> SecretLeftovers {
        SecretLeftovers(defaults: defaults, read: keychain.read, delete: keychain.delete)
    }

    func testAnUpdateKeepsTheKeychain() {
        defaults.set("adapter", forKey: "adapter_id")
        var update = launch()
        XCTAssertTrue(update.clear())
        // Settled: later launches look no further.
        defaults.removeObject(forKey: "adapter_id")
        var next = launch()
        XCTAssertTrue(next.clear())
        XCTAssertEqual(keychain.items.count, 2)
    }

    func testANewInstallDeletesWhatAnEarlierOneLeft() {
        var first = launch()
        XCTAssertTrue(first.clear())
        XCTAssertTrue(keychain.items.isEmpty)
        keychain.items = [SecretStore.tokenAccount: "new"]
        XCTAssertTrue(first.clear())
        var next = launch()
        XCTAssertTrue(next.clear())
        XCTAssertEqual(keychain.items, [SecretStore.tokenAccount: "new"])
    }

    /// Before the first unlock since the iPhone started, the settings read as empty as well: no sign of a new install.
    func testALaunchBeforeTheFirstUnlockDeletesNothing() {
        keychain.locked = true
        var early = launch()
        XCTAssertFalse(early.clear())
        XCTAssertFalse(early.clear())
        keychain.locked = false
        // The settings may still read as empty in this run.
        XCTAssertTrue(early.clear())
        XCTAssertEqual(keychain.items.count, 2)
        defaults.set(Data(), forKey: "settings")
        var next = launch()
        XCTAssertTrue(next.clear())
        XCTAssertEqual(keychain.items.count, 2)
    }
}
