import Foundation

// "Plan a trip" for Driftwood: the pure part (no UI, no network), so the unit tests can check it.
// The same as the Android app's car/TripPlan.kt.
//
// The phone asks the gateway for the charging stops the car's own planner would pick
// (POST /api/maps/trip/suggest, a server port of Driftwood's StopPlanner), lets the owner swap, add or
// remove chargers (up to `TripPlan.maxStops`), and sends trip JSON v1 (POST /api/maps/trip). The car starts it
// by itself and works out how far to charge at each stop; the est_* numbers here are only the server's
// estimate, for showing. Same rules as the web page (hardware/public/plan/lib/stops.js and trip.js) and the
// server's validateTrip (hardware/src/trip.ts).

/// A place: a search result, the phone's location, or a saved trip's start or end.
struct TripPlace: Equatable {
    var name: String
    var lat: Double
    var lon: Double
    /// The phone's own location ("My location").
    var mine = false
}

/// A point on the route line.
struct TripPoint: Equatable {
    var lat: Double
    var lon: Double
}

/// A charging stop. The est_* numbers come from the server's planner and are only shown.
struct TripStop: Equatable {
    var chargerId: String?
    var name: String
    var lat: Double
    var lon: Double
    var kw: Double? = nil
    var kmFromStart: Double? = nil
    var estArrivePct: Int? = nil
    var estChargeToPct: Int? = nil
    var estChargeMin: Int? = nil
}

/// A DC charger along the route, for swapping and adding.
struct AlongCharger: Equatable {
    var chargerId: String?
    var name: String
    var operatorName: String?
    var lat: Double
    var lon: Double
    var kw: Double?
    var plannedKw: Double?
    var kmFromStart: Double?
    var offRouteKm: Double?
    /// False: slow, or its power isn't listed (the planner wouldn't pick it by itself).
    var usable: Bool
}

enum RouteProfile: String, Equatable {
    case fastest
    case eco

    var wire: String { rawValue }

    static func of(_ s: String?) -> RouteProfile { s == "eco" ? .eco : .fastest }
}

/// The suggester's answer.
struct TripSuggestion: Equatable {
    var profileUsed: RouteProfile
    var routeKm: Double
    var routeMin: Double
    var polyline: String
    var stops: [TripStop]
    var chargers: [AlongCharger]
    var feasible: Bool
    var estArrivalPct: Int?
    var estChargeMin: Int?
    var estTotalMin: Int?
    var notes: [String]
    var partial: Bool
}

enum TripStatus: String, Equatable, CaseIterable {
    case ready
    case pickedUp = "picked_up"
    case started
    case done
    case dismissed
    case replaced
    case unknown = ""

    var wire: String { rawValue }

    /// Nothing more will happen to it on its own: stop checking.
    var settled: Bool { self == .started || self == .done || self == .dismissed || self == .replaced }

    /// "Don't start it" still makes sense: no car has it yet (once a car has it, it is stopped on the car).
    var canDismiss: Bool { self == .ready }

    /// A car has it: the page says to stop it on the car.
    var stopOnCar: Bool { self == .pickedUp || self == .started }

    static func of(_ s: String?) -> TripStatus {
        guard let s, !s.isEmpty, let v = TripStatus(rawValue: s) else { return .unknown }
        return v
    }
}

/// A trip saved on the gateway (its {trip: {...}} wrapper), with trip JSON v1 read back.
struct SavedTrip: Equatable {
    var id: String
    var version: Int
    var status: TripStatus
    var created: Int64
    var updated: Int64
    var name: String
    var origin: TripPlace?
    var destination: TripPlace
    var profile: RouteProfile
    var stops: [TripStop]
    var startSocPct: Int?
    var reservePct: Int?
    var plannedKm: Double?
    var plannedMin: Double?

    var etag: String { TripPlan.etag(id, version) }

    /// The same trip, whatever its status or version: false once it was edited somewhere else.
    func sameContent(as other: SavedTrip) -> Bool {
        origin == other.origin && destination == other.destination && profile == other.profile && stops == other.stops
            && startSocPct == other.startSocPct && reservePct == other.reservePct
    }
}

/// Why a call failed, for plain words on screen. `message` is the server's own text, when it gave one.
struct TripError: Equatable {
    enum Kind: Equatable { case offline, signIn, notEnabled, conflict, limit, gone, invalid, other }

    var kind: Kind
    var code: Int
    var message: String? = nil
}

enum TripPlan {
    static let maxStops = 5
    static let maxName = 120
    static let defaultStartSoc = 80
    static let defaultReserve = 15

    /// The gateway's charger ids (the same rule as trip.ts CHARGER_ID).
    static func validChargerId(_ s: String?) -> Bool {
        guard let s, !s.isEmpty else { return false }
        return s.range(of: #"^(?:(?:node|way|relation)/[0-9]{1,15}|ocm/[0-9]{1,12})$"#, options: .regularExpression) != nil
    }

    /// Control, zero-width and direction-override characters, as the server removes them.
    private static func isBad(_ v: UInt32) -> Bool {
        (v <= 0x1F) || (0x7F...0x9F).contains(v) || (0x200B...0x200F).contains(v) || (0x202A...0x202E).contains(v)
            || (0x2060...0x2069).contains(v) || v == 0xFEFF
    }

    static func cleanName(_ v: String?, _ fallback: String) -> String {
        // Bad characters become spaces, runs of white space one space.
        var scalars = String.UnicodeScalarView()
        var lastSpace = true
        for u in (v ?? "").unicodeScalars {
            let space = isBad(u.value) || u.properties.isWhitespace
            if space {
                if !lastSpace { scalars.append(" ") }
                lastSpace = true
            } else {
                scalars.append(u)
                lastSpace = false
            }
        }
        var s = String(scalars).trimmingCharacters(in: .whitespacesAndNewlines)
        // At most maxName code points; an emoji is never split.
        if s.unicodeScalars.count > maxName {
            s = String(String.UnicodeScalarView(s.unicodeScalars.prefix(maxName)))
        }
        let cut = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return cut.isEmpty ? fallback : cut
    }

    private static func firstPart(_ s: String) -> String {
        (s.split(separator: ",", omittingEmptySubsequences: false).first.map(String.init) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// "Pullman to Othello", or "To Othello" when starting from the phone's location.
    static func tripName(_ origin: TripPlace?, _ destination: TripPlace) -> String {
        let to = firstPart(cleanName(destination.name, "Destination"))
        let from = (origin != nil && origin?.mine == false) ? firstPart(cleanName(origin?.name, "")) : ""
        return cleanName(from.isEmpty ? "To \(to)" : "\(from) to \(to)", "Trip")
    }

    static func etag(_ id: String, _ version: Int) -> String { "\"\(id).\(version)\"" }

    // MARK: Stop choices

    static func keyOf(_ chargerId: String?, _ lat: Double, _ lon: Double) -> String {
        if let chargerId, !chargerId.isEmpty { return chargerId }
        return String(format: "%.5f,%.5f", lat, lon)
    }

    static func keyOf(_ s: TripStop) -> String { keyOf(s.chargerId, s.lat, s.lon) }
    static func keyOf(_ c: AlongCharger) -> String { keyOf(c.chargerId, c.lat, c.lon) }

    /// Driving order: km from the start; stops without a km keep their order at the end.
    static func inOrder(_ stops: [TripStop]) -> [TripStop] {
        stops.enumerated().sorted { a, b in
            let ka = a.element.kmFromStart ?? .infinity
            let kb = b.element.kmFromStart ?? .infinity
            return ka != kb ? ka < kb : a.offset < b.offset
        }.map { $0.element }
    }

    /// The stop number (1...5) of a charger, or 0 when it isn't a stop.
    static func stopNumber(_ stops: [TripStop], _ c: AlongCharger) -> Int {
        let key = keyOf(c)
        return (stops.firstIndex { keyOf($0) == key } ?? -1) + 1
    }

    /// A charger as a stop. The estimates are cleared: the server works them out again.
    static func asStop(_ c: AlongCharger) -> TripStop {
        let name = c.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Charger" : c.name
        let kw = (c.kw.flatMap { $0 > 0 ? $0 : nil }) ?? (c.plannedKw.flatMap { $0 > 0 ? $0 : nil })
        return TripStop(chargerId: validChargerId(c.chargerId) ? c.chargerId : nil, name: name, lat: c.lat, lon: c.lon,
                        kw: kw, kmFromStart: c.kmFromStart)
    }

    enum Why: Equatable { case alreadyStop, tooMany, gone }

    enum Change: Equatable {
        case ok([TripStop])
        case refused(Why)
    }

    static func addStop(_ stops: [TripStop], _ c: AlongCharger) -> Change {
        if stopNumber(stops, c) > 0 { return .refused(.alreadyStop) }
        if stops.count >= maxStops { return .refused(.tooMany) }
        return .ok(inOrder(stops + [asStop(c)]))
    }

    static func removeStop(_ stops: [TripStop], _ i: Int) -> Change {
        guard stops.indices.contains(i) else { return .refused(.gone) }
        var out = stops
        out.remove(at: i)
        return .ok(out)
    }

    /// Puts charger `c` in place of stop `i`. A charger that is already another stop can't be used twice.
    static func swapStop(_ stops: [TripStop], _ i: Int, _ c: AlongCharger) -> Change {
        guard stops.indices.contains(i) else { return .refused(.gone) }
        let n = stopNumber(stops, c)
        if n > 0 && n != i + 1 { return .refused(.alreadyStop) }
        var out = stops
        out[i] = asStop(c)
        return .ok(inOrder(out))
    }

    static func sameStops(_ a: [TripStop], _ b: [TripStop]) -> Bool {
        a.count == b.count && a.indices.allSatisfy { keyOf(a[$0]) == keyOf(b[$0]) }
    }

    /// The chargers to list: fast ones only if asked, but always the ones that are stops. Each with its stop number (0: not a stop).
    static func chargerRows(_ chargers: [AlongCharger], _ stops: [TripStop], fastOnly: Bool) -> [(charger: AlongCharger, stop: Int)] {
        chargers.filter { !fastOnly || $0.usable || stopNumber(stops, $0) > 0 }.map { (charger: $0, stop: stopNumber(stops, $0)) }
    }

    // MARK: Requests

    private static func clamp(_ v: Int, _ lo: Int, _ hi: Int) -> Int { Swift.min(Swift.max(v, lo), hi) }
    private static func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double { Swift.min(Swift.max(v, lo), hi) }

    /// Rounds half up, as Kotlin's roundToInt does.
    static func roundInt(_ v: Double) -> Int { Int((v + 0.5).rounded(.down)) }

    private static func round1(_ v: Double) -> Double { Double(roundInt(v * 10)) / 10 }

    /// The suggester's request. With `stops` (not nil) the route goes through the owner's stops in their order
    /// instead of asking for suggestions. `includeChargers`: also list the chargers along the route (the default:
    /// only when asking for suggestions).
    static func suggestBody(origin: TripPlace, destination: TripPlace, profile: RouteProfile, startSoc: Int, reserve: Int,
                            stops: [TripStop]?, includeChargers: Bool? = nil) -> [String: Any] {
        var body: [String: Any] = [
            "origin": ["lat": origin.lat, "lon": origin.lon],
            "destination": ["lat": destination.lat, "lon": destination.lon],
            "profile": profile.wire,
            "start_soc_pct": clamp(startSoc, 1, 100),
            "reserve_pct": clamp(reserve, 0, 50),
        ]
        if let stops {
            body["stops"] = inOrder(stops).prefix(maxStops).map { s -> [String: Any] in
                var o: [String: Any] = ["lat": s.lat, "lon": s.lon, "name": s.name]
                if let id = s.chargerId { o["charger_id"] = id }
                if let kw = s.kw, kw.isFinite { o["kw"] = kw }
                return o
            }
            body["include_chargers"] = includeChargers ?? false
        } else {
            body["include_chargers"] = true
        }
        return body
    }

    /// Trip JSON v1. `profileUsed` is the route the phone showed (an Eco route much slower than the fastest one
    /// falls back to fastest on the server), so the car drives the same route. No charge-to %: the car decides.
    /// "My location" goes as no origin, which means wherever the car is: opened again later, it is a fresh position.
    static func buildTrip(origin: TripPlace?, destination: TripPlace, profileUsed: RouteProfile, stops: [TripStop],
                          startSoc: Int?, reserve: Int?, plannedKm: Double?, plannedMin: Double?) -> [String: Any] {
        func place(_ p: TripPlace, _ fallback: String) -> [String: Any] {
            ["name": cleanName(p.name, fallback), "lat": p.lat, "lon": p.lon]
        }
        func num(_ v: Any?) -> Any { v ?? NSNull() }
        let stopArr: [[String: Any]] = inOrder(stops).prefix(maxStops).enumerated().map { pair -> [String: Any] in
            let i = pair.offset
            let s = pair.element
            let kw = s.kw.flatMap { $0.isFinite && $0 >= 1 && $0 <= 1000 ? roundInt($0) : nil }
            let km = s.kmFromStart.flatMap { $0.isFinite && $0 >= 0 ? round1(Swift.min($0, 20000)) : nil }
            return [
                "name": cleanName(s.name, "Stop \(i + 1)"),
                "lat": s.lat, "lon": s.lon,
                "charger_id": num(validChargerId(s.chargerId) ? s.chargerId : nil),
                "kw": num(kw),
                "km_from_start": num(km),
                "est_arrive_pct": num(s.estArrivePct.map { clamp($0, -100, 100) }),
                "est_charge_to_pct": num(s.estChargeToPct.map { clamp($0, 10, 100) }),
            ]
        }
        var planned: Any = NSNull()
        if let km = plannedKm, let min = plannedMin, km.isFinite, min.isFinite {
            planned = ["km": round1(clamp(km, 0, 20000)), "min": roundInt(clamp(min, 0, 30000))] as [String: Any]
        }
        var start: Any = NSNull()
        if let origin, !origin.mine { start = place(origin, "Start") }
        return [
            "v": 1,
            "name": tripName(origin, destination),
            "origin": start,
            "destination": place(destination, "Destination"),
            "profile": profileUsed.wire,
            "stops": stopArr,
            "start_soc_pct": num(startSoc.map { clamp($0, 1, 100) }),
            "reserve_pct": num(reserve.map { clamp($0, 0, 50) }),
            "planned": planned,
        ]
    }

    // MARK: Answers

    private static func isBool(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }

    /// A finite number (or a numeric string), else nil. Booleans and null are not numbers.
    static func dbl(_ o: [String: Any], _ k: String) -> Double? {
        let found: Double?
        switch o[k] {
        case let n as NSNumber: found = isBool(n) ? nil : n.doubleValue
        case let s as String: found = Double(s.trimmingCharacters(in: .whitespaces))
        default: found = nil
        }
        guard let v = found, v.isFinite else { return nil }
        return v
    }

    static func int(_ o: [String: Any], _ k: String) -> Int? {
        guard let d = dbl(o, k), abs(d) < 1e15 else { return nil }
        return roundInt(d)
    }

    static func str(_ o: [String: Any], _ k: String) -> String? {
        switch o[k] {
        case let s as String: return s.isEmpty ? nil : s
        case let n as NSNumber: return isBool(n) ? (n.boolValue ? "true" : "false") : n.stringValue
        default: return nil
        }
    }

    static func bool(_ o: [String: Any], _ k: String, _ fallback: Bool) -> Bool {
        switch o[k] {
        case let n as NSNumber: return isBool(n) ? n.boolValue : fallback
        case let s as String:
            if s.lowercased() == "true" { return true }
            if s.lowercased() == "false" { return false }
            return fallback
        default: return fallback
        }
    }

    private static func int64(_ o: [String: Any], _ k: String) -> Int64 {
        guard let d = dbl(o, k), abs(d) < 9e15 else { return 0 }
        return Int64(d)
    }

    private static func place(_ o: [String: Any]?, _ fallback: String) -> TripPlace? {
        guard let o, let lat = dbl(o, "lat"), let lon = dbl(o, "lon") else { return nil }
        guard (-90...90).contains(lat), (-180...180).contains(lon) else { return nil }
        return TripPlace(name: cleanName(str(o, "name"), fallback), lat: lat, lon: lon)
    }

    static func parseStop(_ o: [String: Any]) -> TripStop? {
        guard let lat = dbl(o, "lat"), let lon = dbl(o, "lon") else { return nil }
        let id = str(o, "charger_id")
        return TripStop(chargerId: validChargerId(id) ? id : nil, name: cleanName(str(o, "name"), "Charger"),
                        lat: lat, lon: lon, kw: dbl(o, "kw"), kmFromStart: dbl(o, "km_from_start"),
                        estArrivePct: int(o, "est_arrive_pct"), estChargeToPct: int(o, "est_charge_to_pct"),
                        estChargeMin: int(o, "est_charge_min"))
    }

    static func parseCharger(_ o: [String: Any]) -> AlongCharger? {
        guard let lat = dbl(o, "lat"), let lon = dbl(o, "lon") else { return nil }
        let op = str(o, "operator").map { cleanName($0, "") }
        return AlongCharger(chargerId: str(o, "charger_id"), name: cleanName(str(o, "name"), "Charger"),
                            operatorName: (op?.isEmpty ?? true) ? nil : op, lat: lat, lon: lon,
                            kw: dbl(o, "kw"), plannedKw: dbl(o, "planned_kw"),
                            kmFromStart: dbl(o, "km_from_start"), offRouteKm: dbl(o, "off_route_km"),
                            usable: bool(o, "usable", true))
    }

    private static func list<T>(_ a: Any?, _ f: ([String: Any]) -> T?) -> [T] {
        guard let a = a as? [Any] else { return [] }
        return a.compactMap { ($0 as? [String: Any]).flatMap(f) }
    }

    static func parseSuggestion(_ o: [String: Any]) -> TripSuggestion? {
        guard let route = o["route"] as? [String: Any], let km = dbl(route, "km"), let min = dbl(route, "min") else { return nil }
        let notes = (o["notes"] as? [Any] ?? []).compactMap { $0 as? String }
            .filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return TripSuggestion(
            profileUsed: RouteProfile.of(str(o, "profile_used") ?? str(o, "profile")),
            routeKm: km, routeMin: min,
            polyline: route["polyline"] as? String ?? "",
            stops: list(o["stops"], parseStop),
            chargers: list(o["chargers"], parseCharger),
            feasible: bool(o, "feasible", true),
            estArrivalPct: int(o, "est_arrival_pct"),
            estChargeMin: int(o, "est_charge_min"),
            estTotalMin: int(o, "est_total_min"),
            notes: notes,
            partial: bool(o, "partial", false))
    }

    /// One saved trip: the {id, version, status, ..., trip: v1} object (the value of "trip" in a response).
    static func parseSaved(_ o: [String: Any]) -> SavedTrip? {
        guard let id = str(o, "id"), let t = o["trip"] as? [String: Any],
              let destination = place(t["destination"] as? [String: Any], "Destination"),
              let version = int(o, "version") else { return nil }
        let planned = t["planned"] as? [String: Any]
        return SavedTrip(
            id: id, version: version, status: TripStatus.of(str(o, "status")),
            created: int64(o, "created"), updated: int64(o, "updated"),
            name: cleanName(str(t, "name"), "Trip"),
            origin: place(t["origin"] as? [String: Any], "Start"),
            destination: destination,
            profile: RouteProfile.of(str(t, "profile")),
            stops: Array(list(t["stops"], parseStop).prefix(maxStops)),
            startSocPct: int(t, "start_soc_pct"),
            reservePct: int(t, "reserve_pct"),
            plannedKm: planned.flatMap { dbl($0, "km") },
            plannedMin: planned.flatMap { dbl($0, "min") })
    }

    static func parseSavedList(_ o: [String: Any]) -> [SavedTrip] { list(o["trips"], parseSaved) }

    /// Geocoder results ({results: [{name, label, address, lat, lon, km}]}) as places plus a detail line.
    static func parsePlaces(_ o: [String: Any]) -> [(place: TripPlace, detail: String?)] {
        list(o["results"]) { r -> (place: TripPlace, detail: String?)? in
            var src: [String: Any] = ["name": str(r, "name") ?? str(r, "label") ?? "Place"]
            src["lat"] = r["lat"]
            src["lon"] = r["lon"]
            guard let p = place(src, "Place") else { return nil }
            let label = str(r, "label")
            let raw = str(r, "address") ?? (label != p.name ? label : nil)
            let detail = raw.map { cleanName($0, "") }
            return (p, (detail?.isEmpty ?? true) ? nil : detail)
        }
    }

    /// Plain reasons for a failed call; `code` 0 means no connection.
    static func errorOf(_ code: Int, _ body: [String: Any]?) -> TripError {
        let c = body.flatMap { str($0, "code") }
        let msg = body.flatMap { str($0, "error") }
        let kind: TripError.Kind
        if code == 0 { kind = .offline }
        else if c == "not_enabled" { kind = .notEnabled }
        else if code == 401 { kind = .signIn }
        else if c == "version_conflict" { kind = .conflict }
        else if code == 429 { kind = .limit }
        else if code == 404 { kind = .gone }
        else if code == 400 || code == 422 { kind = .invalid }
        else { kind = .other }
        return TripError(kind: kind, code: code, message: msg)
    }

    // MARK: Map

    /// Decodes a 6-digit encoded polyline (Valhalla's) into points. Stops at the first bad value.
    static func decodePolyline6(_ s: String) -> [TripPoint] {
        let chars = Array(s.utf8)
        var out: [TripPoint] = []
        var i = 0
        var lat: Int64 = 0
        var lon: Int64 = 0
        func next() -> Int64? {
            var result: Int64 = 0
            var shift: Int64 = 0
            while true {
                if i >= chars.count || shift > 60 { return nil }
                let b = Int64(chars[i]) - 63
                i += 1
                if b < 0 || b > 63 { return nil }
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20 { break }
            }
            return (result & 1) != 0 ? ~(result >> 1) : (result >> 1)
        }
        while i < chars.count {
            guard let dLat = next(), let dLon = next() else { break }
            lat = lat &+ dLat
            lon = lon &+ dLon
            out.append(TripPoint(lat: Double(lat) / 1e6, lon: Double(lon) / 1e6))
        }
        return out
    }

    /// Every n-th point, so a long route stays light on the map (the ends are always kept).
    static func thin(_ points: [TripPoint], maxPoints: Int = 2000) -> [TripPoint] {
        guard points.count > maxPoints, maxPoints > 0, let last = points.last else { return points }
        let step = Swift.max(1, points.count / maxPoints)
        var out = points.enumerated().filter { $0.offset % step == 0 }.map { $0.element }
        if out.last != last { out.append(last) }
        return out
    }
}
