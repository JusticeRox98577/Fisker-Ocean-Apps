import Foundation

/// One fault code as saved in the scan history.
struct SavedCode: Codable, Hashable {
    /// Module code, e.g. "BMS".
    let ecu: String
    let code: String
    let status: Int

    init(ecu: String, code: String, status: Int) {
        self.ecu = ecu
        self.code = code
        self.status = status
    }

    init(_ dtc: Dtc) { self.init(ecu: dtc.ecu.code, code: dtc.code, status: dtc.status) }

    /// Same as `Dtc.id`.
    var key: String { ecu + code }
    var dtc: Dtc { Dtc(code: code, status: status, ecu: Ecus.byCode(ecu)) }
}

/// A finished fault scan, kept so the next scan can show what is new and what went away.
struct SavedScan: Codable, Hashable, Identifiable {
    let time: Int64
    let vin: String?
    /// Module code to what happened: "ok", "no answer", "incomplete", ...
    let modules: [String: String]
    let codes: [SavedCode]
    var versions: [ModuleVersion]? = nil

    var id: Int64 { time }
    var dtcs: [Dtc] { codes.map(\.dtc) }
    var active: Int { codes.filter { Dtcs.state($0.status) == .active }.count }
    var stored: Int { codes.count - active }
    /// Modules that gave their codes. With none, the scan says nothing about the car.
    var answered: Int { modules.values.filter { FaultHistory.answered($0) }.count }
}

/// What changed since the last scan of the same car.
struct ScanChanges: Equatable {
    /// `Dtc.id` of codes that weren't there last time.
    var newIds: Set<String> = []
    /// Codes from last time that a module now answering in full no longer reports.
    var cleared: [SavedCode] = []
    /// When the scan it was compared to finished, or nil if there was none.
    var since: Int64? = nil
    /// Some modules couldn't be compared in full: silent or incomplete now, or never read in full before.
    var partial = false
}

enum FaultHistory {
    static let max = 50

    static func answered(_ status: String?) -> Bool { status == "ok" || status == "incomplete" }

    /// Every saved scan of this car, oldest first. Scans without a VIN match any car.
    static func earlier(for vin: String?, in scans: [SavedScan]) -> [SavedScan] {
        scans.filter { vin == nil || $0.vin == nil || $0.vin == vin }
    }

    /// The latest saved scan of this car.
    static func previous(for vin: String?, in scans: [SavedScan]) -> SavedScan? { earlier(for: vin, in: scans).last }

    static func compare(_ scan: SavedScan, to previous: SavedScan?) -> ScanChanges {
        compare(scan, with: previous.map { [$0] } ?? [])
    }

    /// Compares each module with the latest earlier scan (oldest first in `earlier`) in which that module answered,
    /// so one scan that missed a module doesn't lose what was known about it. New codes only count for modules read
    /// in full before, and cleared ones only for modules that gave a complete list this time, so a module that was
    /// silent doesn't make its codes look new or cleared.
    static func compare(_ scan: SavedScan, with earlier: [SavedScan]) -> ScanChanges {
        guard let last = earlier.last else { return ScanChanges() }
        var changes = ScanChanges(since: last.time)
        var since = last.time
        for ecu in scan.modules.keys.sorted() {
            let status = scan.modules[ecu]
            let codes = scan.codes.filter { $0.ecu == ecu }
            if let before = earlier.last(where: { answered($0.modules[ecu]) }) {
                if status != "ok" { changes.partial = true }
                let now = Set(codes.map(\.key))
                let gone = status == "ok" ? before.codes.filter { $0.ecu == ecu && !now.contains($0.key) } : []
                changes.cleared += gone
                if !gone.isEmpty { since = Swift.min(since, before.time) }
            }
            guard answered(status) else { continue }
            guard let full = earlier.lastIndex(where: { $0.modules[ecu] == "ok" }) else {
                changes.partial = true
                continue
            }
            // An incomplete list read since then may have shown a code already.
            let known = Set(earlier[full...].flatMap(\.codes).filter { $0.ecu == ecu }.map(\.key))
            let added = codes.filter { !known.contains($0.key) }.map(\.key)
            changes.newIds.formUnion(added)
            if !added.isEmpty { since = Swift.min(since, earlier[full].time) }
        }
        changes.since = since
        return changes
    }

    /// Adds a scan, keeping the latest `max`.
    static func appending(_ scan: SavedScan, to scans: [SavedScan]) -> [SavedScan] {
        Array((scans + [scan]).suffix(max))
    }

    static func encode(_ scans: [SavedScan]) -> Data? { try? JSONEncoder().encode(scans) }

    static func decode(_ data: Data) -> [SavedScan] { (try? JSONDecoder().decode([SavedScan].self, from: data)) ?? [] }
}

/// Past fault scans, kept in a JSON file in the app's private storage.
enum FaultHistoryStore {
    private static var file: URL { PrivateFile.url("fault-scans.json") }

    /// Nil when the file is there but can't be read right now: don't save over it.
    static func load() -> [SavedScan]? { PrivateFile.list(SavedScan.self, from: file) }

    static func save(_ scans: [SavedScan]) {
        guard let data = FaultHistory.encode(Array(scans.suffix(FaultHistory.max))) else { return }
        PrivateFile.write(data, to: file)
    }
}
