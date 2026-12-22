import XCTest
@testable import OceanLive

/// Records what TripAPI sends and answers with `reply`. Nothing goes over the network.
private final class FakeTripTransport: TripTransport {
    var sent: [TripRequest] = []
    var reply: (TripRequest) -> TripResponse = { _ in TripResponse(code: 200, json: [:], etag: nil) }

    func send(_ request: TripRequest) async -> TripResponse {
        sent.append(request)
        return reply(request)
    }
}

/// The gateway calls behind "Plan a trip": the same cases as the Android app's TripApiTest.
final class TripAPITests: XCTestCase {
    private var fake = FakeTripTransport()
    private var api: TripAPI { TripAPI(token: "test-token", transport: fake) }

    override func setUp() {
        super.setUp()
        fake = FakeTripTransport()
    }

    private func object(_ s: String) -> [String: Any] {
        try! JSONSerialization.jsonObject(with: Data(s.utf8)) as! [String: Any]
    }

    private func savedJson(_ version: Int, _ status: String) -> [String: Any] {
        object(#"""
        {"trip":{"id":"AAAAAAAAAAAAAAAAAAAAAA","version":\#(version),"status":"\#(status)","created":1,"updated":2,
           "trip":{"v":1,"name":"To Othello","origin":null,"destination":{"name":"Othello","lat":46.83,"lon":-119.17},
           "profile":"fastest","stops":[],"start_soc_pct":80,"reserve_pct":15,"planned":null}}}
        """#)
    }

    private let id = "AAAAAAAAAAAAAAAAAAAAAA"

    func testSendsTheSessionAsBearerAndTheTripAsJson() async throws {
        let saved = savedJson(1, "ready")
        fake.reply = { _ in TripResponse(code: 201, json: saved, etag: "\"AAAAAAAAAAAAAAAAAAAAAA.1\"") }
        let trip = TripPlan.buildTrip(origin: nil, destination: TripPlace(name: "Othello", lat: 46.83, lon: -119.17), profileUsed: .fastest,
                                      stops: [], startSoc: 80, reserve: 15, plannedKm: nil, plannedMin: nil)
        guard case .ok(let t, let etag) = await api.send(trip) else { return XCTFail("not sent") }
        XCTAssertEqual(t.status, .ready)
        XCTAssertEqual(etag, "\"AAAAAAAAAAAAAAAAAAAAAA.1\"")
        XCTAssertEqual(fake.sent.count, 1)
        let req = try XCTUnwrap(fake.sent.first)
        XCTAssertEqual(req.method, "POST")
        XCTAssertEqual(req.path, "/api/maps/trip")
        XCTAssertEqual(req.headers["Authorization"], "Bearer test-token")
        XCTAssertTrue(req.headers["Content-Type"]?.hasPrefix("application/json") ?? false)
        XCTAssertEqual((req.json?["destination"] as? [String: Any])?["name"] as? String, "Othello")
    }

    func testEditsUseIfMatchAndAConflictBringsTheServersCopy() async throws {
        var body: [String: Any] = ["code": "version_conflict", "error": "changed"]
        body["trip"] = savedJson(4, "started")["trip"]
        let answer = body
        fake.reply = { _ in TripResponse(code: 409, json: answer, etag: nil) }
        guard case .failed(let error, let errorBody) = await api.update(id, ifMatch: "\"AAAAAAAAAAAAAAAAAAAAAA.2\"", trip: [:]) else {
            return XCTFail("not refused")
        }
        XCTAssertEqual(error.kind, .conflict)
        XCTAssertEqual(TripAPI.conflictCopy(errorBody)?.version, 4)
        let req = try XCTUnwrap(fake.sent.first)
        XCTAssertEqual(fake.sent.count, 1)
        XCTAssertEqual(req.method, "PUT")
        XCTAssertEqual(req.path, "/api/maps/trip/AAAAAAAAAAAAAAAAAAAAAA")
        XCTAssertEqual(req.headers["If-Match"], "\"AAAAAAAAAAAAAAAAAAAAAA.2\"")
    }

    func testStatusChecksUseIfNoneMatch() async {
        fake.reply = { _ in TripResponse(code: 304, json: nil, etag: "\"AAAAAAAAAAAAAAAAAAAAAA.1\"") }
        guard case .notModified = await api.get(id, ifNoneMatch: "\"AAAAAAAAAAAAAAAAAAAAAA.1\"") else { return XCTFail("not 304") }
        XCTAssertEqual(fake.sent.count, 1)
        XCTAssertEqual(fake.sent.first?.headers["If-None-Match"], "\"AAAAAAAAAAAAAAAAAAAAAA.1\"")
        XCTAssertEqual(fake.sent.first?.method, "GET")
    }

    func testDismissPostsTheState() async throws {
        let saved = savedJson(2, "dismissed")
        fake.reply = { _ in TripResponse(code: 200, json: saved, etag: nil) }
        guard case .ok(let t, _) = await api.dismiss(id, ifMatch: "\"AAAAAAAAAAAAAAAAAAAAAA.1\"") else { return XCTFail("not dismissed") }
        XCTAssertEqual(t.status, .dismissed)
        let req = try XCTUnwrap(fake.sent.first)
        XCTAssertEqual(req.method, "POST")
        XCTAssertEqual(req.path, "/api/maps/trip/AAAAAAAAAAAAAAAAAAAAAA/state")
        XCTAssertEqual(req.json?["state"] as? String, "dismissed")
        XCTAssertEqual(req.json?["device"] as? String, "phone")
        XCTAssertEqual(req.headers["If-Match"], "\"AAAAAAAAAAAAAAAAAAAAAA.1\"")
    }

    func testSearchEncodesTheTextAndSendsNear() async {
        fake.reply = { _ in TripResponse(code: 200, json: ["results": [Any]()], etag: nil) }
        _ = await api.search(" Othello & Co ", near: TripPlace(name: "x", lat: 46.731234, lon: -117.179876))
        XCTAssertEqual(fake.sent.first?.path, "/api/maps/geocode?q=Othello+%26+Co&limit=5&near=46.7312,-117.1799")
        XCTAssertNil(fake.sent.first?.body)
    }

    func testSuggestWaitsLongerThanOtherCalls() async {
        fake.reply = { _ in TripResponse(code: 200, json: ["route": ["km": 1, "min": 2, "polyline": ""] as [String: Any]], etag: nil) }
        guard case .ok = await api.suggest([:]) else { return XCTFail("no suggestion") }
        XCTAssertGreaterThanOrEqual(fake.sent.first?.timeout ?? 0, 60)
        XCTAssertEqual(fake.sent.first?.path, "/api/maps/trip/suggest")
        _ = await api.recent()
        XCTAssertLessThan(fake.sent.last?.timeout ?? 0, 60)
    }

    func testDeleteSendsIfMatchWhenKnown() async {
        fake.reply = { _ in TripResponse(code: 200, json: ["ok": true], etag: nil) }
        guard case .ok = await api.delete(id, ifMatch: nil) else { return XCTFail("not deleted") }
        XCTAssertNil(fake.sent.first?.headers["If-Match"])
        XCTAssertEqual(fake.sent.first?.method, "DELETE")
        _ = await api.delete(id, ifMatch: "\"AAAAAAAAAAAAAAAAAAAAAA.3\"")
        XCTAssertEqual(fake.sent.last?.headers["If-Match"], "\"AAAAAAAAAAAAAAAAAAAAAA.3\"")
    }

    func testDeletingTheAccountDeletesItsTripsFirst() async throws {
        let saved = try XCTUnwrap(savedJson(3, "ready")["trip"] as? [String: Any])
        let list = TripResponse(code: 200, json: ["trips": [saved]], etag: nil)
        fake.reply = { $0.method == "GET" ? list : TripResponse(code: 200, json: ["ok": true], etag: nil) }
        let done = await Accounts.deleteTrips(api)
        XCTAssertNil(done)
        XCTAssertEqual(fake.sent.map(\.method), ["GET", "DELETE"])
        XCTAssertTrue(fake.sent.last?.path.contains(id) ?? false)

        // A trip that couldn't be deleted keeps the account.
        fake.reply = { $0.method == "GET" ? list : TripResponse(code: 500, json: [:], etag: nil) }
        let failed = await Accounts.deleteTrips(api)
        XCTAssertEqual(failed, .failed)
        fake.reply = { _ in TripResponse(code: 0, json: nil, etag: nil) }
        let offline = await Accounts.deleteTrips(api)
        XCTAssertEqual(offline, .network)
        // Trips not turned on for this account: nothing to delete.
        fake.reply = { _ in TripResponse(code: 403, json: ["code": "not_enabled"], etag: nil) }
        let none = await Accounts.deleteTrips(api)
        XCTAssertNil(none)
    }

    func testSignedOutSendsNothing() async {
        let none = TripAPI(token: nil, transport: fake)
        guard case .failed(let error, _) = await none.recent() else { return XCTFail("not refused") }
        XCTAssertEqual(error.kind, .signIn)
        XCTAssertTrue(fake.sent.isEmpty)
        guard case .failed(let empty, _) = await TripAPI(token: "", transport: fake).recent() else { return XCTFail("not refused") }
        XCTAssertEqual(empty.kind, .signIn)
        XCTAssertTrue(fake.sent.isEmpty)
    }

    func testNoConnectionAndBadAnswers() async {
        fake.reply = { _ in TripResponse(code: 0, json: nil, etag: nil) }
        guard case .failed(let offline, _) = await api.recent() else { return XCTFail() }
        XCTAssertEqual(offline.kind, .offline)
        fake.reply = { _ in TripResponse(code: 200, json: nil, etag: nil) }
        guard case .failed(let other, _) = await api.suggest([:]) else { return XCTFail() }
        XCTAssertEqual(other.kind, .other)
        fake.reply = { _ in TripResponse(code: 403, json: ["code": "not_enabled"], etag: nil) }
        guard case .failed(let notEnabled, _) = await api.recent() else { return XCTFail() }
        XCTAssertEqual(notEnabled.kind, .notEnabled)
    }

    func testQueryEncodingMatchesAForm() {
        XCTAssertEqual(TripAPI.q("a b+c/d&e=f"), "a+b%2Bc%2Fd%26e%3Df")
        XCTAssertEqual(TripAPI.q("Zürich"), "Z%C3%BCrich")
        XCTAssertEqual(TripAPI.q("A-z_0.9*~"), "A-z_0.9*%7E")
    }
}
