import Foundation

/// One call to the gateway, as the transport sends it.
struct TripRequest {
    var method: String
    var path: String
    var body: Data?
    var headers: [String: String]
    var timeout: TimeInterval

    /// The body as JSON (for tests and logs), or nil.
    var json: [String: Any]? { body.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] } }
}

/// The gateway's answer. `code` 0 means no connection.
struct TripResponse {
    var code: Int
    var json: [String: Any]?
    var etag: String?

    var ok: Bool { (200...299).contains(code) }
}

/// Sends one request and never throws. Swapped for a fake in the unit tests.
protocol TripTransport {
    func send(_ request: TripRequest) async -> TripResponse
}

enum TripResult<T> {
    case ok(T, etag: String?)
    case failed(TripError, body: [String: Any]?)
    /// 304: nothing new since the given ETag.
    case notModified
}

/// The gateway calls behind "Plan a trip" (hardware.oceanlive.org, the same API as the /plan web page). The same
/// as the Android app's car/TripApi.kt. Signed in with the app's own Ocean Live session (`Accounts.token`), sent
/// as a Bearer token; the gateway checks it with the same account server.
///
/// Calls never throw; no connection is code 0. Signed out (no token), nothing is sent.
struct TripAPI {
    static let base = "https://hardware.oceanlive.org"
    static let defaultTimeout: TimeInterval = 20
    /// The suggester can take up to a minute on a long route (route plus chargers in pieces).
    static let suggestTimeout: TimeInterval = 90

    let token: String?
    var transport: TripTransport = HTTPTripTransport()

    init(token: String?, transport: TripTransport = HTTPTripTransport()) {
        self.token = token
        self.transport = transport
    }

    private func call(_ method: String, _ path: String, body: [String: Any]? = nil, headers: [String: String] = [:],
                      timeout: TimeInterval = TripAPI.defaultTimeout) async -> TripResponse {
        guard let token, !token.isEmpty else { return TripResponse(code: 401, json: ["code": "signin_required"], etag: nil) }
        var h: [String: String] = [
            "Authorization": "Bearer \(token)",
            "Accept": "application/json",
            "Accept-Language": Locale.preferredLanguages.first ?? "en",
        ]
        var data: Data?
        if let body {
            h["Content-Type"] = "application/json; charset=utf-8"
            data = try? JSONSerialization.data(withJSONObject: body)
        }
        for (k, v) in headers { h[k] = v }
        return await transport.send(TripRequest(method: method, path: path, body: data, headers: h, timeout: timeout))
    }

    private func result<T>(_ r: TripResponse, _ parse: ([String: Any]) -> T?) -> TripResult<T> {
        if r.code == 304 { return .notModified }
        if !r.ok { return .failed(TripPlan.errorOf(r.code, r.json), body: r.json) }
        guard let json = r.json, let v = parse(json) else {
            return .failed(TripError(kind: .other, code: r.code), body: r.json)
        }
        return .ok(v, etag: r.etag)
    }

    /// As a URL query value, the way a form (and Android's URLEncoder) encodes it: spaces as "+".
    static func q(_ s: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._* ")
        return (s.addingPercentEncoding(withAllowedCharacters: allowed) ?? "").replacingOccurrences(of: " ", with: "+")
    }

    private static func saved(_ o: [String: Any]) -> SavedTrip? { (o["trip"] as? [String: Any]).flatMap(TripPlan.parseSaved) }

    /// The server's copy in a 409 version_conflict answer, if it sent one.
    static func conflictCopy(_ body: [String: Any]?) -> SavedTrip? { body.flatMap(saved) }

    /// Places for a typed name or address, nearest to `near` first.
    func search(_ text: String, near: TripPlace?) async -> TripResult<[(place: TripPlace, detail: String?)]> {
        let n = near.map { String(format: "&near=%.4f,%.4f", $0.lat, $0.lon) } ?? ""
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return result(await call("GET", "/api/maps/geocode?q=\(Self.q(text))&limit=5\(n)")) { TripPlan.parsePlaces($0) }
    }

    func suggest(_ body: [String: Any]) async -> TripResult<TripSuggestion> {
        result(await call("POST", "/api/maps/trip/suggest", body: body, timeout: Self.suggestTimeout)) { TripPlan.parseSuggestion($0) }
    }

    func recent() async -> TripResult<[SavedTrip]> {
        result(await call("GET", "/api/maps/trips")) { TripPlan.parseSavedList($0) }
    }

    /// One trip; with `ifNoneMatch`, a 304 when it hasn't changed.
    func get(_ id: String, ifNoneMatch: String? = nil) async -> TripResult<SavedTrip> {
        let h = ifNoneMatch.map { ["If-None-Match": $0] } ?? [:]
        return result(await call("GET", "/api/maps/trip/\(Self.q(id))", headers: h)) { Self.saved($0) }
    }

    func send(_ trip: [String: Any]) async -> TripResult<SavedTrip> {
        result(await call("POST", "/api/maps/trip", body: trip)) { Self.saved($0) }
    }

    /// A changed trip, sent again (the car picks up the new version). A stale `ifMatch` gets Conflict with the server's copy.
    func update(_ id: String, ifMatch: String, trip: [String: Any]) async -> TripResult<SavedTrip> {
        result(await call("PUT", "/api/maps/trip/\(Self.q(id))", body: trip, headers: ["If-Match": ifMatch])) { Self.saved($0) }
    }

    /// "Don't start it": the car won't start a dismissed trip.
    func dismiss(_ id: String, ifMatch: String) async -> TripResult<SavedTrip> {
        result(await call("POST", "/api/maps/trip/\(Self.q(id))/state", body: ["state": "dismissed", "device": "phone"],
                          headers: ["If-Match": ifMatch])) { Self.saved($0) }
    }

    func delete(_ id: String, ifMatch: String?) async -> TripResult<Void> {
        let h = ifMatch.map { ["If-Match": $0] } ?? [:]
        return result(await call("DELETE", "/api/maps/trip/\(Self.q(id))", headers: h)) { _ in () }
    }
}

/// URLSession to the gateway: no cache (the ETags are handled here), no redirects.
struct HTTPTripTransport: TripTransport {
    var base = TripAPI.base

    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    func send(_ req: TripRequest) async -> TripResponse {
        guard let url = URL(string: base + req.path) else { return TripResponse(code: 0, json: nil, etag: nil) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: req.timeout)
        request.httpMethod = req.method
        for (k, v) in req.headers { request.setValue(v, forHTTPHeaderField: k) }
        request.httpBody = req.body
        do {
            let (data, response) = try await Self.session.data(for: request, delegate: NoRedirects())
            guard let http = response as? HTTPURLResponse else { return TripResponse(code: 0, json: nil, etag: nil) }
            let code = http.statusCode
            let json = (code == 204 || code == 304 || data.isEmpty) ? nil
                : (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            return TripResponse(code: code, json: json, etag: http.value(forHTTPHeaderField: "ETag"))
        } catch {
            return TripResponse(code: 0, json: nil, etag: nil)
        }
    }
}
