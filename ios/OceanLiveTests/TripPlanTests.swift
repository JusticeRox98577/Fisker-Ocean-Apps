import XCTest
@testable import OceanLive

/// "Plan a trip": the same cases as the Android app's TripPlanTest, so both apps keep the same stop rules,
/// trip JSON v1 and readers.
final class TripPlanTests: XCTestCase {
    private func object(_ s: String) -> [String: Any] {
        try! JSONSerialization.jsonObject(with: Data(s.utf8)) as! [String: Any]
    }

    private func charger(_ id: String, _ km: Double, usable: Bool = true, kw: Double? = 150) -> AlongCharger {
        AlongCharger(chargerId: id, name: "Charger \(id)", operatorName: nil, lat: 46.0 + km / 100, lon: -118.0,
                     kw: kw, plannedKw: kw ?? 50, kmFromStart: km, offRouteKm: 0.4, usable: usable)
    }

    private lazy var a = charger("node/1", 40)
    private lazy var b = charger("node/2", 90)
    private lazy var c = charger("way/3", 140)
    private lazy var d = charger("ocm/4", 190)
    private lazy var e = charger("relation/5", 240)
    private lazy var f = charger("node/6", 290)

    private func ok(_ change: TripPlan.Change, file: StaticString = #filePath, line: UInt = #line) -> [TripStop] {
        guard case .ok(let stops) = change else {
            XCTFail("refused: \(change)", file: file, line: line)
            return []
        }
        return stops
    }

    private let from = TripPlace(name: "Pullman, WA", lat: 46.73, lon: -117.18)
    private let to = TripPlace(name: "Othello, Adams County", lat: 46.83, lon: -119.17)

    // MARK: Map

    func testPolylineMatchesTheWebPagesEncoder() {
        // made by hardware/public/plan/lib/polyline6.js encode()
        let pts = TripPlan.decodePolyline6("c}fcxAf}ao~E{{_Ev}mxBf{m|xC_qsubO")
        XCTAssertEqual(pts.count, 3)
        XCTAssertEqual(pts[0].lat, 46.731234, accuracy: 1e-9)
        XCTAssertEqual(pts[0].lon, -117.179876, accuracy: 1e-9)
        XCTAssertEqual(pts[1].lat, 46.83, accuracy: 1e-9)
        XCTAssertEqual(pts[1].lon, -119.17, accuracy: 1e-9)
        XCTAssertEqual(pts[2].lat, -33.86882, accuracy: 1e-9)
        XCTAssertEqual(pts[2].lon, 151.209296, accuracy: 1e-9)
    }

    func testPolylineStopsAtBadInput() {
        XCTAssertTrue(TripPlan.decodePolyline6("").isEmpty)
        // a cut-off value (continuation bit set, then nothing) and a character below "?"
        XCTAssertEqual(TripPlan.decodePolyline6("c}fcxAf}ao~E{{").count, 1)
        XCTAssertTrue(TripPlan.decodePolyline6(" !").isEmpty)
    }

    func testThinKeepsTheEnds() {
        let pts = (0..<10_001).map { TripPoint(lat: Double($0), lon: 0) }
        let t = TripPlan.thin(pts, maxPoints: 2000)
        XCTAssertLessThanOrEqual(t.count, 2001)
        XCTAssertEqual(t.first, pts.first)
        XCTAssertEqual(t.last, pts.last)
        XCTAssertEqual(TripPlan.thin(Array(pts.prefix(10))), Array(pts.prefix(10)))
    }

    // MARK: Stops

    func testStopsStayInDrivingOrderAndCapAtFive() {
        var stops = ok(TripPlan.addStop([], c))
        stops = ok(TripPlan.addStop(stops, a))
        XCTAssertEqual(stops.map(\.chargerId), ["node/1", "way/3"])
        stops = ok(TripPlan.addStop(stops, e))
        stops = ok(TripPlan.addStop(stops, b))
        stops = ok(TripPlan.addStop(stops, d))
        XCTAssertEqual(stops.count, 5)
        XCTAssertEqual(stops.map(\.kmFromStart), [40, 90, 140, 190, 240])
        XCTAssertEqual(TripPlan.addStop(stops, f), .refused(.tooMany))
        XCTAssertEqual(TripPlan.addStop(Array(stops.prefix(2)), a), .refused(.alreadyStop))
        XCTAssertEqual(TripPlan.stopNumber(stops, c), 3)
        XCTAssertEqual(TripPlan.stopNumber(stops, f), 0)
    }

    func testSwapAndRemove() {
        let stops = ok(TripPlan.addStop(ok(TripPlan.addStop([], a)), c))
        let swapped = ok(TripPlan.swapStop(stops, 0, d))
        // the new charger goes to its place along the route
        XCTAssertEqual(swapped.map(\.chargerId), ["way/3", "ocm/4"])
        XCTAssertEqual(TripPlan.swapStop(stops, 0, c), .refused(.alreadyStop))
        // swapping a stop for itself is fine
        guard case .ok = TripPlan.swapStop(stops, 1, c) else { return XCTFail("swap for itself refused") }
        XCTAssertEqual(TripPlan.swapStop(stops, 5, b), .refused(.gone))
        XCTAssertEqual(ok(TripPlan.removeStop(stops, 0)).map(\.chargerId), ["way/3"])
        XCTAssertEqual(TripPlan.removeStop(stops, 2), .refused(.gone))
        XCTAssertEqual(TripPlan.removeStop(stops, -1), .refused(.gone))
        XCTAssertTrue(TripPlan.sameStops(stops, stops))
        XCTAssertFalse(TripPlan.sameStops(stops, swapped))
    }

    /// The planner can suggest more stops than a trip holds: after a change they are refused, never cut to the first five.
    @MainActor
    func testMoreThanFiveStopsAreRefusedNotCut() {
        let m = TripPlanModel()
        m.fromMine = false
        m.origin = from
        m.destination = to
        let stops = (1...6).map { TripStop(chargerId: "node/\($0)", name: "Stop \($0)", lat: 46, lon: -118, kmFromStart: Double($0) * 40) }
        m.stopsChanged(.ok(stops))
        XCTAssertFalse(m.planning)
        XCTAssertEqual(m.stops, stops)
        XCTAssertEqual(m.message, TripPlanModel.refusedText(.tooMany))
    }

    func testStopsWithoutKmKeepTheirOrderAtTheEnd() {
        let x = TripStop(chargerId: "node/8", name: "X", lat: 1, lon: 1)
        let y = TripStop(chargerId: "node/9", name: "Y", lat: 2, lon: 2)
        let z = TripStop(chargerId: "node/10", name: "Z", lat: 3, lon: 3, kmFromStart: 50)
        XCTAssertEqual(TripPlan.inOrder([x, y, z]).map(\.name), ["Z", "X", "Y"])
    }

    func testAsStopClearsTheEstimatesAndBadIds() {
        let s = TripPlan.asStop(AlongCharger(chargerId: "osm:node/1", name: "", operatorName: nil, lat: 1, lon: 2, kw: nil,
                                             plannedKw: 62.5, kmFromStart: 10, offRouteKm: 0, usable: false))
        XCTAssertNil(s.chargerId)
        XCTAssertEqual(s.name, "Charger")
        XCTAssertEqual(s.kw ?? 0, 62.5, accuracy: 0)
        XCTAssertNil(s.estArrivePct)
    }

    func testChargerRowsHideSlowOnesButNotStops() {
        let slow = charger("node/9", 100, usable: false, kw: nil)
        let stops = ok(TripPlan.addStop([], slow))
        XCTAssertEqual(TripPlan.chargerRows([a, slow], stops, fastOnly: true).map { $0.charger }, [a, slow])
        XCTAssertEqual(TripPlan.chargerRows([a, slow], [], fastOnly: true).map { $0.charger }, [a])
        XCTAssertEqual(TripPlan.chargerRows([a, slow], stops, fastOnly: false)[1].stop, 1)
    }

    func testKeyWithoutAChargerIdIsThePosition() {
        XCTAssertEqual(TripPlan.keyOf(nil, 46.123456, -118.5), "46.12346,-118.50000")
        XCTAssertEqual(TripPlan.keyOf("", 1, 2), "1.00000,2.00000")
        XCTAssertEqual(TripPlan.keyOf("node/1", 1, 2), "node/1")
    }

    // MARK: Requests

    func testSuggestBody() {
        let sug = TripPlan.suggestBody(origin: from, destination: to, profile: .eco, startSoc: 150, reserve: -3, stops: nil)
        XCTAssertEqual(sug["profile"] as? String, "eco")
        XCTAssertEqual(sug["start_soc_pct"] as? Int, 100)
        XCTAssertEqual(sug["reserve_pct"] as? Int, 0)
        XCTAssertEqual(sug["include_chargers"] as? Bool, true)
        XCTAssertNil(sug["stops"])
        XCTAssertEqual((sug["origin"] as? [String: Any])?["lat"] as? Double, 46.73)

        let stops = ok(TripPlan.addStop(ok(TripPlan.addStop([], c)), a))
        let through = TripPlan.suggestBody(origin: from, destination: to, profile: .fastest, startSoc: 80, reserve: 15, stops: stops)
        XCTAssertEqual(through["profile"] as? String, "fastest")
        XCTAssertEqual(through["include_chargers"] as? Bool, false)
        let arr = through["stops"] as? [[String: Any]] ?? []
        XCTAssertEqual(arr.count, 2)
        XCTAssertEqual(arr.first?["charger_id"] as? String, "node/1")
        XCTAssertEqual(arr.last?["charger_id"] as? String, "way/3")
        let with = TripPlan.suggestBody(origin: from, destination: to, profile: .fastest, startSoc: 80, reserve: 15,
                                        stops: stops, includeChargers: true)
        XCTAssertEqual(with["include_chargers"] as? Bool, true)
        // the body goes out as JSON
        XCTAssertNoThrow(try JSONSerialization.data(withJSONObject: with))
    }

    func testBuildTripIsTripJsonV1() throws {
        let stop = TripStop(chargerId: "node/1", name: "Big\u{202E}one\u{0007} charger", lat: 46.5, lon: -118.0, kw: 149.6,
                            kmFromStart: 84.26, estArrivePct: 22, estChargeToPct: 5, estChargeMin: 18)
        let t = TripPlan.buildTrip(origin: from, destination: to, profileUsed: .fastest, stops: [stop], startSoc: 72, reserve: 10,
                                   plannedKm: 180.44, plannedMin: 151.6)
        XCTAssertEqual(t["v"] as? Int, 1)
        XCTAssertEqual(t["name"] as? String, "Pullman to Othello")
        XCTAssertEqual(t["profile"] as? String, "fastest")
        XCTAssertEqual(t["start_soc_pct"] as? Int, 72)
        XCTAssertEqual(t["reserve_pct"] as? Int, 10)
        let planned = try XCTUnwrap(t["planned"] as? [String: Any])
        XCTAssertEqual(planned["km"] as? Double ?? 0, 180.4, accuracy: 1e-9)
        XCTAssertEqual(planned["min"] as? Int, 152)
        let s = try XCTUnwrap((t["stops"] as? [[String: Any]])?.first)
        XCTAssertEqual(s["name"] as? String, "Big one charger")
        XCTAssertEqual(s["kw"] as? Int, 150)
        XCTAssertEqual(s["km_from_start"] as? Double ?? 0, 84.3, accuracy: 1e-9)
        XCTAssertEqual(s["est_arrive_pct"] as? Int, 22)
        XCTAssertEqual(s["est_charge_to_pct"] as? Int, 10)
        // no charge-to setting: the car decides
        XCTAssertNil(s["charge_to_pct"])
        XCTAssertNil(s["est_charge_min"])
        // exactly the keys validateTrip keeps
        XCTAssertEqual(Set(t.keys), ["v", "name", "origin", "destination", "profile", "stops", "start_soc_pct", "reserve_pct", "planned"])
        XCTAssertNoThrow(try JSONSerialization.data(withJSONObject: t))
    }

    func testBuildTripFromMyLocationAndWithoutPlan() {
        let mine = TripPlace(name: "My location", lat: 46.7, lon: -117.2, mine: true)
        let t = TripPlan.buildTrip(origin: mine, destination: to, profileUsed: .eco, stops: [], startSoc: nil, reserve: nil,
                                   plannedKm: nil, plannedMin: nil)
        XCTAssertEqual(t["name"] as? String, "To Othello")
        // The car starts from where it is, so the phone's position isn't sent.
        XCTAssertTrue(t["origin"] is NSNull)
        XCTAssertTrue(t["planned"] is NSNull)
        XCTAssertTrue(t["start_soc_pct"] is NSNull)
        XCTAssertEqual((t["stops"] as? [[String: Any]])?.count, 0)
        let noOrigin = TripPlan.buildTrip(origin: nil, destination: to, profileUsed: .eco, stops: [], startSoc: nil, reserve: nil,
                                          plannedKm: nil, plannedMin: nil)
        XCTAssertTrue(noOrigin["origin"] is NSNull)
        XCTAssertNoThrow(try JSONSerialization.data(withJSONObject: noOrigin))
    }

    func testNamesAreCleanedAndCut() {
        XCTAssertEqual(TripPlan.cleanName(" a\u{0000}\u{200B}  b ", "x"), "a b")
        XCTAssertEqual(TripPlan.cleanName("\u{202E}\u{2066}", "x"), "x")
        XCTAssertEqual(TripPlan.cleanName(nil, "x"), "x")
        XCTAssertEqual(TripPlan.cleanName(String(repeating: "\u{00E9}", count: 300), "x").unicodeScalars.count, TripPlan.maxName)
        // emoji are counted as one and never split
        let cut = TripPlan.cleanName(String(repeating: "\u{1F697}", count: 130), "x")
        XCTAssertEqual(cut.unicodeScalars.count, TripPlan.maxName)
        XCTAssertEqual(cut, String(repeating: "\u{1F697}", count: TripPlan.maxName))
    }

    func testChargerIds() {
        XCTAssertTrue(TripPlan.validChargerId("node/1"))
        XCTAssertTrue(TripPlan.validChargerId("ocm/123456789012"))
        XCTAssertFalse(TripPlan.validChargerId("ocm/1234567890123"))
        XCTAssertFalse(TripPlan.validChargerId("osm:node/1"))
        XCTAssertFalse(TripPlan.validChargerId("node/1 "))
        XCTAssertFalse(TripPlan.validChargerId(nil))
    }

    // MARK: Answers

    func testReadsTheSuggesterAnswer() throws {
        let json = object(#"""
        {"profile":"eco","profile_used":"fastest","route":{"km":231.4,"min":152,"polyline":"c}fcxAf}ao~E","legs":[]},
        "feasible":false,"est_arrival_pct":8,"est_charge_min":22,"est_total_min":180,
        "stops":[{"name":"Stop A","lat":46.9,"lon":-118.4,"charger_id":"node/7","kw":150,"km_from_start":120.5,"est_arrive_pct":21,"est_charge_to_pct":64,"est_charge_min":22}],
        "chargers":[{"charger_id":"node/7","name":"Stop A","operator":"Op","lat":46.9,"lon":-118.4,"kw":150,"planned_kw":150,"km_from_start":120.5,"off_route_km":0.3,"usable":true},
                    {"charger_id":"ocm/8","name":"Slow","operator":null,"lat":46.95,"lon":-118.5,"kw":null,"planned_kw":50,"km_from_start":130,"off_route_km":2.1,"usable":false},
                    {"name":"No position"}],
        "notes":["Eco was much slower, so this is the fastest route.",""],"partial":true}
        """#)
        let s = try XCTUnwrap(TripPlan.parseSuggestion(json))
        XCTAssertEqual(s.profileUsed, .fastest)
        XCTAssertEqual(s.routeKm, 231.4, accuracy: 0)
        XCTAssertFalse(s.feasible)
        XCTAssertEqual(s.estArrivalPct, 8)
        XCTAssertEqual(s.stops.count, 1)
        XCTAssertEqual(s.stops[0].estChargeToPct, 64)
        XCTAssertEqual(s.chargers.count, 2)
        XCTAssertFalse(s.chargers[1].usable)
        XCTAssertNil(s.chargers[1].operatorName)
        XCTAssertNil(s.chargers[1].kw)
        XCTAssertEqual(s.notes, ["Eco was much slower, so this is the fastest route."])
        XCTAssertTrue(s.partial)
        XCTAssertNil(TripPlan.parseSuggestion([:]))
    }

    func testReadsSavedTrips() throws {
        let json = object(#"""
        {"trips":[{"id":"AAAAAAAAAAAAAAAAAAAAAA","version":3,"status":"picked_up","taken_by":"car","created":1,"updated":2,
          "trip":{"v":1,"name":"Pullman to Othello","origin":null,"destination":{"name":"Othello","lat":46.83,"lon":-119.17},
          "profile":"eco","stops":[{"name":"S","lat":46.9,"lon":-118.4,"charger_id":"bad id","kw":null,"km_from_start":null,"est_arrive_pct":null,"est_charge_to_pct":null}],
          "start_soc_pct":80,"reserve_pct":15,"planned":{"km":231.4,"min":152}}},
          {"id":"BBBBBBBBBBBBBBBBBBBBBB","version":1,"status":"ready","trip":{"v":1,"destination":{"name":"x","lat":999,"lon":0}}}]}
        """#)
        let list = TripPlan.parseSavedList(json)
        XCTAssertEqual(list.count, 1)
        let t = try XCTUnwrap(list.first)
        XCTAssertEqual(t.etag, "\"AAAAAAAAAAAAAAAAAAAAAA.3\"")
        XCTAssertEqual(t.status, .pickedUp)
        XCTAssertNil(t.origin)
        XCTAssertEqual(t.profile, .eco)
        XCTAssertNil(t.stops[0].chargerId)
        XCTAssertNil(t.stops[0].kw)
        XCTAssertEqual(t.plannedMin ?? 0, 152, accuracy: 0)
        XCTAssertEqual(t.updated, 2)
    }

    func testAnEditElsewhereChangesTheContent() throws {
        let json = object(#"""
        {"trips":[{"id":"AAAAAAAAAAAAAAAAAAAAAA","version":1,"status":"ready","created":1,"updated":2,
          "trip":{"v":1,"name":"To Othello","origin":null,"destination":{"name":"Othello","lat":46.83,"lon":-119.17},
          "profile":"eco","stops":[],"start_soc_pct":80,"reserve_pct":15,"planned":null}}]}
        """#)
        let trip = try XCTUnwrap(TripPlan.parseSavedList(json).first)
        var taken = trip
        taken.version = 2
        taken.status = .pickedUp
        XCTAssertTrue(trip.sameContent(as: taken))
        taken.reservePct = 20
        XCTAssertFalse(trip.sameContent(as: taken))
    }

    func testStatusRules() {
        XCTAssertEqual(TripStatus.of("taken"), .unknown)
        XCTAssertEqual(TripStatus.of(""), .unknown)
        XCTAssertEqual(TripStatus.of(nil), .unknown)
        XCTAssertEqual(TripStatus.of("picked_up"), .pickedUp)
        XCTAssertTrue(TripStatus.ready.canDismiss)
        XCTAssertFalse(TripStatus.pickedUp.canDismiss || TripStatus.started.canDismiss)
        XCTAssertTrue(TripStatus.pickedUp.stopOnCar && TripStatus.started.stopOnCar)
        XCTAssertFalse(TripStatus.ready.stopOnCar)
        XCTAssertTrue(TripStatus.started.settled && TripStatus.replaced.settled && TripStatus.dismissed.settled && TripStatus.done.settled)
        XCTAssertFalse(TripStatus.ready.settled || TripStatus.pickedUp.settled)
    }

    func testReadsPlaces() {
        let r = TripPlan.parsePlaces(object(#"""
        {"results":[{"name":"Othello","label":"Othello, WA","lat":46.83,"lon":-119.17,"km":200},
          {"label":"Only a label","lat":1,"lon":2},{"name":"Broken","lat":"x"}]}
        """#))
        XCTAssertEqual(r.count, 2)
        XCTAssertEqual(r[0].place.name, "Othello")
        XCTAssertEqual(r[0].detail, "Othello, WA")
        XCTAssertEqual(r[1].place.name, "Only a label")
        XCTAssertNil(r[1].detail)
    }

    func testErrorsInPlainKinds() {
        XCTAssertEqual(TripPlan.errorOf(0, nil).kind, .offline)
        XCTAssertEqual(TripPlan.errorOf(403, object(#"{"code":"not_enabled","error":"x"}"#)).kind, .notEnabled)
        XCTAssertEqual(TripPlan.errorOf(401, object(#"{"code":"signin_required"}"#)).kind, .signIn)
        XCTAssertEqual(TripPlan.errorOf(409, object(#"{"code":"version_conflict"}"#)).kind, .conflict)
        XCTAssertEqual(TripPlan.errorOf(429, [:]).kind, .limit)
        XCTAssertEqual(TripPlan.errorOf(404, nil).kind, .gone)
        let bad = TripPlan.errorOf(400, object(#"{"error":"Pick a destination."}"#))
        XCTAssertEqual(bad.kind, .invalid)
        XCTAssertEqual(bad.message, "Pick a destination.")
        XCTAssertEqual(TripPlan.errorOf(409, object(#"{"code":"bad_state"}"#)).kind, .other)
    }

    // MARK: Words

    func testPlanWording() {
        // The planner's wording comes from Localizable.xcstrings; spot checks of the English.
        guard Locale.preferredLanguages.first?.hasPrefix("en") ?? false else { return }
        XCTAssertEqual(TripPlanModel.refusedText(.tooMany), "A trip can have up to 5 charging stops. Remove one first.")
        XCTAssertEqual(TripPlanModel.errorText(TripError(kind: .other, code: 502)), "Something went wrong (502). Try again.")
        XCTAssertEqual(TripPlanModel.errorText(TripError(kind: .invalid, code: 400, message: "Pick a destination.")), "Pick a destination.")
        let count = 2
        XCTAssertEqual(String(localized: "\(count) charging stops"), "2 charging stops")
    }
}
