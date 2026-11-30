import XCTest
@testable import OceanLive

/// The owner's business use log: distances, the year summary, the CSV export, who sees it, and the saved file.
final class BusinessLogTests: XCTestCase {
    private let utc = TimeZone(secondsFromGMT: 0)!

    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = utc
        return c
    }

    /// Milliseconds since 1970 for a UTC date and time.
    private func ms(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12, _ minute: Int = 0, _ second: Int = 0) -> Int64 {
        let parts = DateComponents(year: year, month: month, day: day, hour: hour, minute: minute, second: second)
        return Int64(calendar.date(from: parts)!.timeIntervalSince1970 * 1000)
    }

    private func trip(_ time: Int64, _ start: Double?, _ end: Double?, purpose: String = "Client visit") -> BusinessLogEntry {
        BusinessLogEntry(time: time, kind: .businessTrip, startOdometerKm: start, endOdometerKm: end, purpose: purpose)
    }

    private func reading(_ time: Int64, _ km: Double) -> BusinessLogEntry {
        BusinessLogEntry(time: time, kind: .odometerReading, startOdometerKm: km)
    }

    private func session(_ time: Int64, _ km: Double? = nil) -> BusinessLogEntry {
        BusinessLogEntry(time: time, kind: .testSession, startOdometerKm: km, purpose: "Firmware test")
    }

    // MARK: businessKm

    func testBusinessKmIsEndMinusStartForTrips() {
        XCTAssertEqual(BusinessLog.businessKm(trip(0, 1000, 1042.5)), 42.5, accuracy: 0.0001)
        XCTAssertEqual(BusinessLog.businessKm(trip(0, 1000, 1000)), 0)
    }

    func testBusinessKmIsZeroWithoutBothReadingsOrWhenEndIsLower() {
        XCTAssertEqual(BusinessLog.businessKm(trip(0, 1000, nil)), 0)
        XCTAssertEqual(BusinessLog.businessKm(trip(0, nil, 1000)), 0)
        XCTAssertEqual(BusinessLog.businessKm(trip(0, 1000, 990)), 0)
    }

    func testBusinessKmIsZeroForOtherKinds() {
        var e = session(0, 1000)
        e.endOdometerKm = 1100
        XCTAssertEqual(BusinessLog.businessKm(e), 0)
        var r = reading(0, 1000)
        r.endOdometerKm = 1100
        XCTAssertEqual(BusinessLog.businessKm(r), 0)
    }

    // MARK: yearSummary

    func testYearSummaryKeepsToTheYear() {
        let entries = [
            reading(ms(2027, 1, 1, 0, 0, 0), 9200),
            reading(ms(2026, 12, 31, 23, 59, 59), 9100),
            trip(ms(2026, 6, 1), 5000, 5100),
            session(ms(2026, 3, 1)),
            reading(ms(2026, 1, 1, 0, 0, 0), 1100),
            reading(ms(2025, 12, 31, 23, 59, 59), 1000),
            trip(ms(2025, 5, 1), 100, 900),
        ]
        let s = BusinessLog.yearSummary(entries, year: 2026, calendar: calendar)
        XCTAssertEqual(s.firstOdometerKm, 1100)
        XCTAssertEqual(s.lastOdometerKm, 9100)
        XCTAssertEqual(s.totalKm, 8000)
        XCTAssertEqual(s.businessKm, 100)
        XCTAssertEqual(s.businessShare ?? -1, 0.0125, accuracy: 0.000001)
        XCTAssertEqual(s.trips, 1)
        XCTAssertEqual(s.testSessions, 1)

        let before = BusinessLog.yearSummary(entries, year: 2025, calendar: calendar)
        XCTAssertEqual(before.firstOdometerKm, 100)
        XCTAssertEqual(before.lastOdometerKm, 1000)
        XCTAssertEqual(before.totalKm, 900)
        XCTAssertEqual(before.businessKm, 800)
        XCTAssertEqual(before.trips, 1)
        XCTAssertEqual(before.testSessions, 0)
    }

    func testYearFollowsTheCalendarsTimeZone() {
        // 23:30 UTC on 31 December is already next year two hours east.
        let e = reading(ms(2026, 12, 31, 23, 30), 5000)
        var east = Calendar(identifier: .gregorian)
        east.timeZone = TimeZone(secondsFromGMT: 2 * 3600)!
        XCTAssertEqual(BusinessLog.year(of: e, calendar), 2026)
        XCTAssertEqual(BusinessLog.year(of: e, east), 2027)
        XCTAssertNil(BusinessLog.yearSummary([e], year: 2026, calendar: east).firstOdometerKm)
    }

    func testYearSummaryWithFewerThanTwoReadings() {
        let none = BusinessLog.yearSummary([], year: 2026, calendar: calendar)
        XCTAssertEqual(none, BusinessYearSummary())
        XCTAssertNil(none.totalKm)
        XCTAssertNil(none.businessShare)

        let one = BusinessLog.yearSummary([reading(ms(2026, 1, 1), 1100), session(ms(2026, 2, 1))], year: 2026, calendar: calendar)
        XCTAssertEqual(one.firstOdometerKm, 1100)
        XCTAssertEqual(one.lastOdometerKm, 1100)
        XCTAssertNil(one.totalKm)
        XCTAssertNil(one.businessShare)
        XCTAssertEqual(one.testSessions, 1)
    }

    func testATripAloneCountsAsTwoReadings() {
        let s = BusinessLog.yearSummary([trip(ms(2026, 4, 1), 2000, 2050)], year: 2026, calendar: calendar)
        XCTAssertEqual(s.firstOdometerKm, 2000)
        XCTAssertEqual(s.lastOdometerKm, 2050)
        XCTAssertEqual(s.totalKm, 50)
        XCTAssertEqual(s.businessShare, 1)
    }

    func testTestSessionReadingsCount() {
        let s = BusinessLog.yearSummary([session(ms(2026, 1, 5), 300), session(ms(2026, 9, 5), 700)], year: 2026, calendar: calendar)
        XCTAssertEqual(s.totalKm, 400)
        XCTAssertEqual(s.businessKm, 0)
        XCTAssertEqual(s.businessShare, 0)
        XCTAssertEqual(s.testSessions, 2)
    }

    func testBusinessShareIsClampedToOne() {
        // Readings that don't add up: 300 km of trips between readings 100 km apart.
        let entries = [reading(ms(2026, 1, 1), 100), trip(ms(2026, 2, 1), 100, 400), reading(ms(2026, 3, 1), 200)]
        let s = BusinessLog.yearSummary(entries, year: 2026, calendar: calendar)
        XCTAssertEqual(s.totalKm, 100)
        XCTAssertEqual(s.businessKm, 300)
        XCTAssertEqual(s.businessShare, 1)
    }

    func testNoShareWhenTheTotalIsZeroOrNegative() {
        let same = BusinessLog.yearSummary([reading(ms(2026, 1, 1), 500), reading(ms(2026, 2, 1), 500)], year: 2026, calendar: calendar)
        XCTAssertEqual(same.totalKm, 0)
        XCTAssertNil(same.businessShare)
        let backwards = BusinessLog.yearSummary([reading(ms(2026, 1, 1), 500), reading(ms(2026, 2, 1), 400)], year: 2026, calendar: calendar)
        XCTAssertEqual(backwards.totalKm, -100)
        XCTAssertNil(backwards.businessShare)
    }

    func testYearsIncludeTheCurrentOneNewestFirst() {
        let now = Format.date(ms(2026, 11, 30))
        XCTAssertEqual(BusinessLog.years([], now: now, calendar), [2026])
        XCTAssertEqual(BusinessLog.years([reading(ms(2024, 5, 1), 1), reading(ms(2027, 1, 1), 2)], now: now, calendar), [2027, 2026, 2024])
    }

    func testLatestOdometerPrefersATripsEnd() {
        XCTAssertNil(BusinessLog.latestOdometerKm([session(ms(2026, 1, 1))]))
        let entries = [trip(ms(2026, 2, 1), 100, 180), reading(ms(2026, 1, 1), 90), session(ms(2026, 3, 1))]
        XCTAssertEqual(BusinessLog.latestOdometerKm(entries), 180)
    }

    // MARK: CSV

    func testCsvFieldQuoting() {
        XCTAssertEqual(BusinessLog.csvField("plain text"), "plain text")
        XCTAssertEqual(BusinessLog.csvField(""), "")
        XCTAssertEqual(BusinessLog.csvField("a,b"), "\"a,b\"")
        XCTAssertEqual(BusinessLog.csvField("say \"hi\""), "\"say \"\"hi\"\"\"")
        XCTAssertEqual(BusinessLog.csvField("line1\nline2"), "\"line1\nline2\"")
        XCTAssertEqual(BusinessLog.csvField("line1\r\nline2"), "\"line1\r\nline2\"")
    }

    func testCsvInKmOldestFirst() {
        var t = trip(ms(2026, 3, 5, 14, 30), 1000, 1160.9344, purpose: "Client visit, \"Acme\"")
        t.notes = "line1\nline2"
        let entries = [t, reading(ms(2026, 1, 1, 8, 0), 500), session(ms(2026, 2, 1, 9, 15), 800)]
        let expected = [
            "date_time,kind,start_odometer_km,end_odometer_km,business_km,purpose,notes",
            "2026-01-01T08:00:00Z,Odometer reading,500.0,,,,",
            "2026-02-01T09:15:00Z,Test session,800.0,,,Firmware test,",
            "2026-03-05T14:30:00Z,Business trip,1000.0,1160.9,160.9,\"Client visit, \"\"Acme\"\"\",\"line1\nline2\"",
            "",
        ].joined(separator: "\r\n")
        XCTAssertEqual(BusinessLog.csv(entries, miles: false, timeZone: utc), expected)
    }

    func testCsvInMilesWithLocalTime() {
        let entries = [trip(ms(2026, 3, 5, 14, 30), 1000, 1160.9344, purpose: "Supplier")]
        let expected = "date_time,kind,start_odometer_mi,end_odometer_mi,business_mi,purpose,notes\r\n"
            + "2026-03-05T15:30:00+01:00,Business trip,621.4,721.4,100.0,Supplier,\r\n"
        XCTAssertEqual(BusinessLog.csv(entries, miles: true, timeZone: TimeZone(secondsFromGMT: 3600)!), expected)
    }

    func testCsvOfAnEmptyLogIsJustTheHeader() {
        XCTAssertEqual(BusinessLog.csv([], miles: false, timeZone: utc),
                       "date_time,kind,start_odometer_km,end_odometer_km,business_km,purpose,notes\r\n")
    }

    func testCsvTripWithoutAnEndShowsZeroBusinessDistance() {
        let text = BusinessLog.csv([trip(ms(2026, 3, 5, 14, 30), 1000, nil, purpose: "Supplier")], miles: false, timeZone: utc)
        XCTAssertTrue(text.contains("2026-03-05T14:30:00Z,Business trip,1000.0,,0.0,Supplier,\r\n"), text)
    }

    // MARK: Who sees it

    func testGateTruthTable() {
        let owner = "justice@oceanlive.org"
        for testFlight in [false, true] {
            for debug in [false, true] {
                for email in [owner, "someone@example.com", nil] {
                    for unlocked in [false, true] {
                        let expected = (testFlight || debug) && (email == owner || unlocked)
                        XCTAssertEqual(BusinessLog.available(isTestFlight: testFlight, isDebug: debug, email: email, unlocked: unlocked),
                                       expected, "testFlight \(testFlight) debug \(debug) email \(email ?? "nil") unlocked \(unlocked)")
                    }
                }
            }
        }
    }

    func testNeverInAnAppStoreBuild() {
        XCTAssertFalse(BusinessLog.available(isTestFlight: false, isDebug: false, email: "justice@oceanlive.org", unlocked: true))
    }

    func testOwnerEmailIsTrimmedAndCaseInsensitive() {
        XCTAssertTrue(BusinessLog.available(isTestFlight: true, isDebug: false, email: "  Justice@OceanLive.org \n", unlocked: false))
        XCTAssertFalse(BusinessLog.available(isTestFlight: true, isDebug: false, email: "justice@oceanlive.org.example.com", unlocked: false))
        XCTAssertFalse(BusinessLog.available(isTestFlight: true, isDebug: false, email: "notjustice@oceanlive.org", unlocked: false))
        XCTAssertFalse(BusinessLog.available(isTestFlight: true, isDebug: false, email: "", unlocked: false))
        XCTAssertFalse(BusinessLog.available(isTestFlight: true, isDebug: false, email: nil, unlocked: false))
    }

    // MARK: Codable

    func testCodableRoundTrip() throws {
        var t = trip(ms(2026, 3, 5, 14, 30), 1000.25, 1160.75, purpose: "Client visit, \"Acme\"")
        t.notes = "line1\nline2 ✓"
        let entries = [t, reading(ms(2026, 1, 1), 500), session(ms(2026, 2, 1))]
        let data = try XCTUnwrap(BusinessLog.encode(entries))
        XCTAssertEqual(BusinessLog.decode(data), entries)
        // Plain JSONEncoder output reads back the same too.
        XCTAssertEqual(BusinessLog.decode(try JSONEncoder().encode(entries)), entries)
    }

    func testDecodesAnEntryWithoutOdometerValues() throws {
        let json = #"[{"id":"6F9619FF-8B86-D011-B42D-00C04FC964FF","time":1767268800000,"kind":"testSession","purpose":"Bench test","notes":""}]"#
        let list = try XCTUnwrap(BusinessLog.decode(Data(json.utf8)))
        XCTAssertEqual(list.count, 1)
        XCTAssertEqual(list[0].id, UUID(uuidString: "6F9619FF-8B86-D011-B42D-00C04FC964FF"))
        XCTAssertEqual(list[0].kind, .testSession)
        XCTAssertNil(list[0].startOdometerKm)
        XCTAssertNil(list[0].endOdometerKm)
        XCTAssertEqual(list[0].purpose, "Bench test")
    }

    func testCorruptDataDecodesAsNil() {
        XCTAssertNil(BusinessLog.decode(Data("not json".utf8)))
        XCTAssertNil(BusinessLog.decode(Data()))
        XCTAssertNil(BusinessLog.decode(Data(#"{"entries":[]}"#.utf8)))
        XCTAssertEqual(BusinessLog.decode(Data("[]".utf8)), [])
    }

    // MARK: The form

    func testTypedOdometer() {
        XCTAssertEqual(BusinessLog.odometerKm("12345.6", miles: false), 12345.6)
        XCTAssertEqual(BusinessLog.odometerKm(" 12345,6 ", miles: false), 12345.6)
        XCTAssertEqual(BusinessLog.odometerKm("100", miles: true) ?? 0, 160.9344, accuracy: 0.0001)
        XCTAssertEqual(BusinessLog.odometerKm("0", miles: false), 0)
        XCTAssertNil(BusinessLog.odometerKm("", miles: false))
        XCTAssertNil(BusinessLog.odometerKm("abc", miles: false))
        XCTAssertNil(BusinessLog.odometerKm("-5", miles: false))
        XCTAssertNil(BusinessLog.odometerKm("nan", miles: false))
        XCTAssertNil(BusinessLog.odometerKm("inf", miles: false))
        XCTAssertEqual(BusinessLog.odometerText(nil, miles: true), "")
    }

    func testDraftBuildsATripInMiles() throws {
        var d = BusinessLogDraft(new: .businessTrip, now: Format.date(ms(2026, 3, 5, 14, 30)), startKm: nil, miles: true)
        XCTAssertTrue(d.isNew)
        XCTAssertEqual(d.startText, "")
        d.startText = "100"
        d.endText = "110"
        d.purpose = "  Supplier visit "
        d.notes = " parking 4.50 \n"
        let e = try d.build(miles: true).get()
        XCTAssertEqual(e.id, d.id)
        XCTAssertEqual(e.time, ms(2026, 3, 5, 14, 30))
        XCTAssertEqual(e.kind, .businessTrip)
        XCTAssertEqual(e.startOdometerKm ?? 0, 160.9344, accuracy: 0.0001)
        XCTAssertEqual(e.endOdometerKm ?? 0, 177.02784, accuracy: 0.0001)
        XCTAssertEqual(BusinessLog.businessKm(e), 16.09344, accuracy: 0.0001)
        XCTAssertEqual(e.purpose, "Supplier visit")
        XCTAssertEqual(e.notes, "parking 4.50")
    }

    func testDraftValidation() {
        var d = BusinessLogDraft(new: .businessTrip, startKm: nil, miles: false)
        XCTAssertEqual(d.build(miles: false), .failure(.needsStart))
        d.startText = "200"
        d.endText = "150"
        XCTAssertEqual(d.build(miles: false), .failure(.endBeforeStart))
        d.endText = "200"
        XCTAssertEqual(d.build(miles: false), .failure(.needsPurpose))
        d.purpose = "Client"
        d.endText = "x"
        XCTAssertEqual(d.build(miles: false), .failure(.badNumber))
        // A trip can be saved before it ends; the end is added later.
        d.endText = ""
        XCTAssertNil(try? d.build(miles: false).get().endOdometerKm)
        XCTAssertEqual(try? d.build(miles: false).get().startOdometerKm, 200)

        var r = BusinessLogDraft(new: .odometerReading, startKm: nil, miles: false)
        XCTAssertEqual(r.build(miles: false), .failure(.needsReading))
        r.startText = "12,5"
        XCTAssertEqual(try? r.build(miles: false).get().startOdometerKm, 12.5)

        var s = BusinessLogDraft(new: .testSession, startKm: nil, miles: false)
        XCTAssertEqual(s.build(miles: false), .failure(.needsPurpose))
        s.purpose = "Bench test"
        XCTAssertNotNil(try? s.build(miles: false).get())
        XCTAssertNil(try? s.build(miles: false).get().startOdometerKm)
    }

    func testOnlyTripsKeepAnEndOdometer() throws {
        var d = BusinessLogDraft(new: .odometerReading, startKm: 500, endKm: 900, miles: false)
        XCTAssertEqual(d.endText, "")
        d.endText = "900"
        let e = try d.build(miles: false).get()
        XCTAssertEqual(e.startOdometerKm, 500)
        XCTAssertNil(e.endOdometerKm)
    }

    func testEditingWithoutChangesKeepsTheExactValues() throws {
        // 12345.678 km shows as about 7671.2 mi; leaving the field alone must not round the saved value.
        var original = trip(ms(2026, 3, 5, 14, 30), 12345.678, 12400.123)
        original.notes = "toll road"
        var d = BusinessLogDraft(editing: original, miles: true)
        XCTAssertFalse(d.isNew)
        XCTAssertEqual(try d.build(miles: true).get(), original)
        d.purpose = "Other client"
        let e = try d.build(miles: true).get()
        XCTAssertEqual(e.id, original.id)
        XCTAssertEqual(e.startOdometerKm, 12345.678)
        XCTAssertEqual(e.endOdometerKm, 12400.123)
        XCTAssertEqual(e.purpose, "Other client")
    }

    // MARK: The file

    private func tempDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("business-log-tests-" + UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        return dir
    }

    private func defaults() throws -> UserDefaults {
        let name = "business-log-tests-" + UUID().uuidString
        let d = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        return d
    }

    @MainActor
    func testStoreSavesAndReadsBack() throws {
        // The folder doesn't exist yet: saving creates it.
        let file = try tempDir().appendingPathComponent("nested").appendingPathComponent("business-log.json")
        let d = try defaults()
        let store = BusinessLogStore(file: file, defaults: d)
        XCTAssertEqual(store.entries, [])
        let later = trip(ms(2026, 6, 1), 5000, 5100)
        let earlier = reading(ms(2026, 1, 1), 1100)
        XCTAssertTrue(store.add(later))
        XCTAssertTrue(store.add(earlier))
        XCTAssertEqual(store.entries, [earlier, later])

        var changed = later
        changed.endOdometerKm = 5200
        XCTAssertTrue(store.update(changed))
        XCTAssertFalse(store.update(session(ms(2026, 2, 1))))

        let again = BusinessLogStore(file: file, defaults: d)
        again.loadIfNeeded()
        XCTAssertEqual(again.entries, [earlier, changed])
        XCTAssertTrue(again.delete(earlier.id))
        XCTAssertEqual(again.entries, [changed])

        let third = BusinessLogStore(file: file, defaults: d)
        third.loadIfNeeded()
        XCTAssertEqual(third.entries, [changed])
    }

    @MainActor
    func testCorruptFileIsKeptAsideAndTheLogStartsEmpty() throws {
        let dir = try tempDir()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("business-log.json")
        try Data("{ this is not a log".utf8).write(to: file)

        let store = BusinessLogStore(file: file, defaults: try defaults())
        store.loadIfNeeded()
        XCTAssertEqual(store.entries, [])
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        let aside = try XCTUnwrap(names.first { $0.hasPrefix("business-log.corrupt-") })
        XCTAssertEqual(try String(contentsOf: dir.appendingPathComponent(aside), encoding: .utf8), "{ this is not a log")
        XCTAssertFalse(names.contains("business-log.json"))

        // The log works again, and the bad file is still there.
        let e = reading(ms(2026, 1, 1), 1100)
        XCTAssertTrue(store.add(e))
        let again = BusinessLogStore(file: file, defaults: try defaults())
        again.loadIfNeeded()
        XCTAssertEqual(again.entries, [e])
        XCTAssertTrue(FileManager.default.fileExists(atPath: dir.appendingPathComponent(aside).path))
    }

    @MainActor
    func testUnlockedFlagIsRemembered() throws {
        let d = try defaults()
        let file = try tempDir().appendingPathComponent("business-log.json")
        let store = BusinessLogStore(file: file, defaults: d)
        XCTAssertFalse(store.unlocked)
        store.setUnlocked(true)
        XCTAssertTrue(store.unlocked)
        XCTAssertTrue(BusinessLogStore(file: file, defaults: d).unlocked)
        store.setUnlocked(false)
        XCTAssertFalse(BusinessLogStore(file: file, defaults: d).unlocked)
    }
}
