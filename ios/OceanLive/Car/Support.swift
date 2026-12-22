import CoreLocation
import Foundation
import UserNotifications

/// Files with the car's data in the app's private storage. A file that is there but can't be read right now (before
/// the first unlock since the iPhone started) is not an empty one, and must never be written over.
enum PrivateFile {
    enum Contents: Equatable { case missing, unreadable, data(Data) }

    static func url(_ name: String) -> URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent(name)
    }

    static func read(_ url: URL) -> Contents {
        guard FileManager.default.fileExists(atPath: url.path) else { return .missing }
        guard let data = try? Data(contentsOf: url) else { return .unreadable }
        return .data(data)
    }

    /// The decoded list, empty when there is no file, or nil when the file can't be read right now. A file that can
    /// be read but isn't a list is moved aside, never written over.
    static func list<T: Decodable>(_ type: T.Type, from url: URL) -> [T]? {
        switch read(url) {
        case .missing: return []
        case .unreadable: return nil
        case .data(let data):
            guard let list = try? JSONDecoder().decode([T].self, from: data) else { return moveAside(url) ? [] : nil }
            keepOutOfBackups(url) // a file from an older version isn't marked yet
            return list
        }
    }

    /// Renames a damaged file to "<name>.corrupt-<time>.<extension>". Returns whether that worked.
    static func moveAside(_ url: URL) -> Bool {
        let name = url.deletingPathExtension().lastPathComponent + ".corrupt-\(nowMs())." + url.pathExtension
        let aside = url.deletingLastPathComponent().appendingPathComponent(name)
        guard (try? FileManager.default.moveItem(at: url, to: aside)) != nil else { return false }
        keepOutOfBackups(aside)
        return true
    }

    /// Deletes the damaged copies of this file that were moved aside.
    static func removeAside(_ url: URL) {
        let start = url.deletingPathExtension().lastPathComponent + ".corrupt-"
        let files = (try? FileManager.default.contentsOfDirectory(at: url.deletingLastPathComponent(), includingPropertiesForKeys: nil)) ?? []
        for file in files where file.lastPathComponent.hasPrefix(start) { try? FileManager.default.removeItem(at: file) }
    }

    /// Replaces the file. The car's data stays on this iPhone, so it is kept out of backups (as on Android); every
    /// replaced file needs that mark again.
    static func write(_ data: Data, to url: URL) {
        guard (try? data.write(to: url, options: .atomic)) != nil else { return }
        keepOutOfBackups(url)
    }

    static func keepOutOfBackups(_ url: URL) {
        var url = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }
}

/// Drives and charging sessions, kept in a JSON file in the app's private storage.
enum HistoryStore {
    static let max = 1000

    private static var file: URL { PrivateFile.url("history.json") }

    /// Nil when the file is there but can't be read right now: don't save over it.
    static func load() -> [HistoryEntry]? { PrivateFile.list(HistoryEntry.self, from: file) }

    static func save(_ entries: [HistoryEntry]) {
        guard let data = try? JSONEncoder().encode(ChargeCurve.prune(Array(entries.suffix(max)))) else { return }
        PrivateFile.write(data, to: file)
    }

    /// Cost uses the current prices in settings.
    static func csv(_ entries: [HistoryEntry], settings: Settings = Settings()) -> String {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.dateFormat = "yyyy-MM-dd HH:mm"
        func date(_ ms: Int64) -> String { fmt.string(from: Date(timeIntervalSince1970: Double(ms) / 1000)) }
        func n(_ v: Double?, _ d: Int = 1) -> String { v.map { String(format: "%.\(d)f", $0) } ?? "" }
        var out = "type,start,end,minutes,soc_start,soc_end,kwh,distance_km,wh_per_km,peak_kw,dc_fast,cost\n"
        for e in entries {
            let fields = [
                e.kind.rawValue.lowercased(), date(e.start), date(e.end), String(e.minutes),
                n(e.socStart), n(e.socEnd), n(e.kwh, 2), n(e.distanceKm, 2), n(e.whPerKm, 0), n(e.peakKw),
                e.kind == .Charge ? String(e.fast) : "", n(chargeCost(e, settings), 2),
            ]
            out += fields.joined(separator: ",") + "\n"
        }
        return out
    }
}

/// The drive or charge in progress, saved about once a minute, so it isn't lost when iPhone ends the app.
enum OpenSessionStore {
    private static var file: URL { PrivateFile.url("open-session.json") }

    static func save(_ entries: [HistoryEntry]) {
        guard !entries.isEmpty else { return clear() }
        guard let data = try? JSONEncoder().encode(entries) else { return }
        PrivateFile.write(data, to: file)
    }

    static func clear() { try? FileManager.default.removeItem(at: file) }

    /// What an earlier run left open, or nil when the file can't be read right now.
    static func load() -> [HistoryEntry]? { PrivateFile.list(HistoryEntry.self, from: file) }

    /// Closes what was left open at its last reading and adds what is worth keeping. Never the same session twice.
    static func recovered(_ open: [HistoryEntry], into history: [HistoryEntry]) -> [HistoryEntry] {
        let known = Set(history.map(\.id))
        return open.filter { !known.contains($0.id) && Tracker.longEnough($0) && $0.worthSaving }
    }
}

/// Parked drain: the last reading before the app lost the car, and the last 30 measured periods.
/// Small, so it lives in UserDefaults.
enum ParkedStore {
    private static let anchorKey = "parked_anchor"
    private static let drainsKey = "parked_drains"

    static func loadAnchor() -> ParkedAnchor? {
        UserDefaults.standard.data(forKey: anchorKey).flatMap { try? JSONDecoder().decode(ParkedAnchor.self, from: $0) }
    }

    static func saveAnchor(_ a: ParkedAnchor) {
        if let data = try? JSONEncoder().encode(a) { UserDefaults.standard.set(data, forKey: anchorKey) }
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: anchorKey)
        UserDefaults.standard.removeObject(forKey: drainsKey)
    }

    static func loadDrains() -> [ParkedDrain] {
        UserDefaults.standard.data(forKey: drainsKey).flatMap { try? JSONDecoder().decode([ParkedDrain].self, from: $0) } ?? []
    }

    static func saveDrains(_ list: [ParkedDrain]) {
        if let data = try? JSONEncoder().encode(Array(list.suffix(ParkedDrain.keep))) { UserDefaults.standard.set(data, forKey: drainsKey) }
    }
}

/// Shows Ocean Live's notifications while the app is open too: a charge alert is most useful right then.
final class ForegroundNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = ForegroundNotifications()

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }
}

/// When "Charged to …" fires: once per charge that passes the level, and not again because the connection dropped.
/// Pure, so it can be unit tested.
struct ChargeTargetAlert {
    /// The charge has to fall this far below the level before the same level can fire again.
    static let rearmBelow = 3.0

    private var sent = false
    private var charging = false
    /// This charge was seen below the level, so reaching it still counts when that happens while the link is down.
    private var below = false

    mutating func check(soc: Double, mode: Mode, target: Int) -> Bool {
        let level = Double(target)
        if mode == .driving || soc < level - Self.rearmBelow { sent = false }
        if mode == .driving { below = false }
        guard mode == .charging else {
            charging = false
            return false
        }
        if soc < level { below = true }
        // A charge that starts at or above the level doesn't reach it.
        if !charging && soc >= level && !below { sent = true }
        charging = true
        guard soc >= level, !sent else { return false }
        sent = true
        below = false
        return true
    }
}

/// Charge and battery-health notifications. Decides when to fire; never repeats itself.
@MainActor
final class Alerts {
    private var target = ChargeTargetAlert()
    private var lowSent = false
    private var healthSent = Set<String>()

    static func requestPermission() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    /// Asks for permission when an alert is on and iPhone has never asked: the battery warnings are on from the start,
    /// so nobody taps a switch that would ask. Once answered, iPhone never asks again.
    static func requestIfNeeded(_ settings: Settings) {
        guard settings.alertsOn || settings.healthAlerts else { return }
        Task {
            let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
            if status == .notDetermined { requestPermission() }
        }
    }

    /// Notifications are turned off for Ocean Live in iPhone's Settings, so no alert can show.
    static func blocked() async -> Bool {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
    }

    func check(_ s: Snapshot, mode: Mode, settings: Settings) {
        if settings.alertsOn, let soc = s.soc {
            if target.check(soc: soc, mode: mode, target: settings.alertHigh) {
                let target = "\(settings.alertHigh)%"
                notify("high", String(localized: "Charged to \(target)"), String(localized: "Your Ocean reached the level you set."))
            }
            if soc <= Double(settings.alertLow) && !lowSent && mode != .charging {
                lowSent = true
                let level = "\(Int(soc.rounded()))%"
                notify("low", String(localized: "Charge is low"), String(localized: "The battery is at \(level)."))
            }
            if soc > Double(settings.alertLow + 3) { lowSent = false }
        }
        if settings.healthAlerts {
            if let v = s.aux12v, v < 11.8, mode != .driving {
                let volts = String(format: "%.2f", v)
                health("12v", String(localized: "12V battery is low"),
                       String(localized: "It reads \(volts) V. A weak 12V battery can stop the Ocean from waking up."))
            }
            if let spread = s.cellSpread, spread > 80 {
                let mv = Int(spread.rounded())
                health("cells", String(localized: "Cell voltages are uneven"), String(localized: "Highest and lowest cells differ by \(mv) mV."))
            }
            if let t = s.tempMax, t > 55 {
                let c = Int(t.rounded())
                health("temp", String(localized: "Battery is hot"), String(localized: "Hottest battery sensor reads \(c) °C."))
            }
        }
    }

    func chargingStopped(_ entry: HistoryEntry, settings: Settings) {
        guard settings.alertsOn, settings.alertStop else { return }
        let soc = entry.socEnd.map { s -> String in
            let level = "\(Int(s.rounded()))%"
            return String(localized: "Charge is at \(level).") + " "
        } ?? ""
        let kwh = String(format: "%.1f", entry.kwh)
        notify("stop", String(localized: "Charging stopped"), soc + String(localized: "Added \(kwh) kWh."))
    }

    /// Low 12V while the car sleeps. V12LowAlert decides when; this only sends it.
    func v12Low(_ volts: Double, veryLow: Bool) {
        let title = veryLow ? String(localized: "12V battery is very low") : String(localized: "12V battery is low")
        let reading = String(format: "%.2f", volts)
        let body = String(localized: "It reads \(reading) V while the car sleeps.") + " "
            + (veryLow ? String(localized: "The Ocean may not wake up. Drive it or charge the 12V soon.")
                       : String(localized: "Something may be drawing power while the car is parked."))
        notify("health-12v-asleep", title, body)
    }

    /// Called when a new connection starts (not after a short drop), so health warnings can fire again for a new day.
    func resetHealth() { healthSent.removeAll() }

    private func health(_ key: String, _ title: String, _ body: String) {
        if healthSent.insert(key).inserted { notify("health-\(key)", title, body) }
    }

    private func notify(_ id: String, _ title: String, _ body: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }
}

/// Sends live data to A Better Route Planner's generic telemetry API. Only runs
/// when the user has entered both their ABRP token and a telemetry API key.
enum Abrp {
    private static let endpoint = "https://api.iternio.com/1/tlm/send"
    /// Shown under the Live screen after a successful send.
    static var sentMessage: String { String(localized: "Sent to ABRP") }

    static func telemetry(_ s: Snapshot, mode: Mode, fast: Bool, settings: Settings, location: CLLocation?) -> [String: Any] {
        func r(_ v: Double, _ d: Int) -> Double { let f = pow(10.0, Double(d)); return (v * f).rounded() / f }
        var t: [String: Any] = ["utc": s.time / 1000]
        if let v = s.soc { t["soc"] = r(v, 1) }
        // ABRP wants power and current positive while using energy.
        if let v = s.powerKw { t["power"] = r(-v, 2) }
        if let v = s.packA { t["current"] = r(-v, 1) }
        if let v = s.packV { t["voltage"] = r(v, 1) }
        if let v = s.tempAvg { t["batt_temp"] = r(v, 1) }
        if let v = s.odometerKm { t["odometer"] = r(v, 1) }
        t["is_charging"] = mode == .charging ? 1 : 0
        if mode == .charging { t["is_dcfc"] = fast ? 1 : 0 }
        t["is_parked"] = mode == .driving ? 0 : 1
        if settings.usableKwh > 0 { t["capacity"] = settings.usableKwh }
        if let loc = location, Date().timeIntervalSince(loc.timestamp) < 120 {
            t["lat"] = loc.coordinate.latitude
            t["lon"] = loc.coordinate.longitude
            if loc.verticalAccuracy >= 0 { t["elevation"] = r(loc.altitude, 0) }
            if loc.speed >= 0 { t["speed"] = r(loc.speed * 3.6, 1) }
        }
        return t
    }

    enum Outcome: Equatable {
        case sent
        /// The token or key isn't accepted: sending again changes nothing until one of them does.
        case rejected(String)
        case failed(String)

        var message: String {
            switch self {
            case .sent: return Abrp.sentMessage
            case .rejected(let m), .failed(let m): return m
            }
        }
    }

    static func send(_ tlm: [String: Any], settings: Settings) async -> Outcome {
        var comps = URLComponents(string: endpoint)!
        comps.queryItems = [
            URLQueryItem(name: "token", value: settings.abrpToken.trimmingCharacters(in: .whitespaces)),
            URLQueryItem(name: "api_key", value: settings.abrpKey.trimmingCharacters(in: .whitespaces)),
        ]
        guard let url = comps.url, let json = try? JSONSerialization.data(withJSONObject: tlm) else {
            return .failed(String(localized: "Could not build the ABRP request"))
        }
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let body = "tlm=" + (String(decoding: json, as: UTF8.self).addingPercentEncoding(withAllowedCharacters: allowed) ?? "")
        var req = URLRequest(url: url, timeoutInterval: 8)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data(body.utf8)
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            let text = String(decoding: data, as: UTF8.self)
            if code == 401 || code == 403 { return .rejected(String(localized: "ABRP rejected the token or API key")) }
            if !(200...299).contains(code) { return .failed(String(localized: "ABRP error \(code)")) }
            if let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                if (o["status"] as? String) == "ok" { return .sent }
                if let e = o["error"] as? String, !e.isEmpty { return .failed(e) }
            }
            return text.contains("\"ok\"") ? .sent : .failed(String(localized: "ABRP did not accept the data"))
        } catch let e as URLError where e.code == .notConnectedToInternet || e.code == .cannotFindHost {
            return .failed(String(localized: "No internet"))
        } catch {
            return .failed(String(localized: "Could not reach ABRP"))
        }
    }
}

/// When to send to ABRP: one request at a time, longer waits after failures, and nothing more once ABRP has refused
/// the token or key until one of them changes or the next connection. Pure, so it can be unit tested.
struct AbrpPacing {
    static let maxWaitMs: Int64 = 5 * 60_000

    private(set) var sending = false
    private var lastAt: Int64 = 0
    private var failures = 0
    private var refused: [String]?

    /// Whether to send now. If so, `finished` has to be called when the request is done.
    mutating func start(now: Int64, everyMs: Int64, token: String, key: String) -> Bool {
        guard !sending, refused != [token, key] else { return false }
        let wait = failures == 0 ? everyMs : Swift.max(everyMs, Swift.min(everyMs << Swift.min(failures, 6), Self.maxWaitMs))
        guard now - lastAt >= wait else { return false }
        lastAt = now
        sending = true
        return true
    }

    /// A new connection to the car: a refused token or key gets one more try, so a passing refusal doesn't last and
    /// a lasting one shows again.
    mutating func newConnection() { refused = nil }

    mutating func finished(_ outcome: Abrp.Outcome, token: String, key: String) {
        sending = false
        switch outcome {
        case .sent:
            failures = 0
            refused = nil
        case .rejected:
            failures = 0
            refused = [token, key]
        case .failed:
            failures += 1
        }
    }
}

/// Phone location for ABRP, only while the user has turned location sharing on.
@MainActor
final class LocationFeed: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private(set) var latest: CLLocation?
    private var running = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    /// Asked when the setting is turned on, not at some later connection.
    func askPermission() { manager.requestWhenInUseAuthorization() }

    func setEnabled(_ on: Bool) {
        if on && !running {
            running = true
            manager.requestWhenInUseAuthorization()
            manager.startUpdatingLocation()
        } else if !on && running {
            running = false
            manager.stopUpdatingLocation()
            latest = nil
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        Task { @MainActor in self.latest = last }
    }
}
