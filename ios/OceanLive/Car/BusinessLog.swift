import Foundation

// The business use log: a private tool for the app's owner, to keep the records a tax deduction for a
// car needs. Everything stays in a file on this phone. Nothing here uses the network or talks to the car.
//
// Owner-only and English-only: its text is plain `String`s and `Text(verbatim:)`, never `String(localized:)`
// or a `LocalizedStringKey` literal, so it stays out of Localizable.xcstrings and gives translators no work.

/// What one line of the business use log records.
enum BusinessLogKind: String, Codable, CaseIterable, Identifiable {
    /// Work done on the parked car (testing the app or hardware against it).
    case testSession
    /// The car was driven for business.
    case businessTrip
    /// A plain odometer reading, e.g. on the first and last day of the year.
    case odometerReading

    var id: String { rawValue }

    var label: String {
        switch self {
        case .testSession: return "Test session"
        case .businessTrip: return "Business trip"
        case .odometerReading: return "Odometer reading"
        }
    }
}

/// One line of the business use log. Distances are kept in km, whatever unit the app shows.
struct BusinessLogEntry: Codable, Identifiable, Equatable {
    var id = UUID()
    /// Milliseconds since 1970, like the rest of the app.
    var time: Int64
    var kind: BusinessLogKind
    /// Trips: the odometer when the trip started. Test sessions and plain readings: the one reading.
    var startOdometerKm: Double? = nil
    /// Trips only: the odometer when the trip ended.
    var endOdometerKm: Double? = nil
    var purpose = ""
    var notes = ""
}

/// The numbers for one calendar year.
struct BusinessYearSummary: Equatable {
    /// The earliest and latest odometer readings seen in the year, from any entry.
    var firstOdometerKm: Double?
    var lastOdometerKm: Double?
    /// Last reading minus first, or nil with fewer than two readings.
    var totalKm: Double?
    /// The sum of the year's business trips.
    var businessKm = 0.0
    /// Business distance as a part of the total, 0...1, or nil when the total isn't known or is zero.
    var businessShare: Double?
    var testSessions = 0
    var trips = 0
}

/// Why the add/edit form can't be saved yet.
enum BusinessLogProblem: Error, Equatable {
    case badNumber, needsReading, needsStart, endBeforeStart, needsPurpose

    var message: String {
        switch self {
        case .badNumber: return "An odometer value isn't a number."
        case .needsReading: return "Enter the odometer reading."
        case .needsStart: return "Enter the odometer at the start of the trip."
        case .endBeforeStart: return "The end odometer can't be lower than the start."
        case .needsPurpose: return "Enter the business purpose."
        }
    }
}

enum BusinessLog {
    /// The owner's account. Anyone else needs the hidden unlock, and nobody gets it in an App Store build.
    static let ownerEmail = "justice@oceanlive.org"

    // MARK: Who sees it

    /// True only in a TestFlight or debug build, and then only for the owner's account or after the hidden unlock.
    /// Never true in an App Store build.
    static func available(isTestFlight: Bool, isDebug: Bool, email: String?, unlocked: Bool) -> Bool {
        guard isTestFlight || isDebug else { return false }
        let address = email?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return address == ownerEmail || unlocked
    }

    /// TestFlight builds carry a sandbox receipt; App Store installs carry a file named "receipt".
    /// Apple's App Review also runs in the sandbox, so the copy under review may count as TestFlight here.
    static var isTestFlight: Bool { Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" }

    static var isDebug: Bool {
        #if DEBUG
        return true
        #else
        return false
        #endif
    }

    /// This build could show the log at all (the hidden unlock is only offered then).
    static var buildAllows: Bool { isTestFlight || isDebug }

    // MARK: Numbers

    /// End minus start for a trip with both readings, the end not below the start. Otherwise 0.
    static func businessKm(_ entry: BusinessLogEntry) -> Double {
        guard entry.kind == .businessTrip, let start = entry.startOdometerKm, let end = entry.endOdometerKm,
              end >= start else { return 0 }
        return end - start
    }

    static func year(of entry: BusinessLogEntry, _ calendar: Calendar = .current) -> Int {
        calendar.component(.year, from: Format.date(entry.time))
    }

    /// The entries of one calendar year, oldest first.
    static func entries(_ entries: [BusinessLogEntry], in year: Int, _ calendar: Calendar = .current) -> [BusinessLogEntry] {
        entries.filter { self.year(of: $0, calendar) == year }.sorted { $0.time < $1.time }
    }

    /// The years to offer: every year with an entry plus the current one, newest first.
    static func years(_ entries: [BusinessLogEntry], now: Date = Date(), _ calendar: Calendar = .current) -> [Int] {
        var years = Set(entries.map { year(of: $0, calendar) })
        years.insert(calendar.component(.year, from: now))
        return years.sorted(by: >)
    }

    static func yearSummary(_ entries: [BusinessLogEntry], year: Int, calendar: Calendar = .current) -> BusinessYearSummary {
        let list = self.entries(entries, in: year, calendar)
        var summary = BusinessYearSummary()
        // Every odometer value of the year, in time order. Readings taken at the same moment go lowest first.
        var readings: [(time: Int64, km: Double)] = []
        for e in list {
            if let km = e.startOdometerKm { readings.append((e.time, km)) }
            if e.kind == .businessTrip {
                if let km = e.endOdometerKm { readings.append((e.time, km)) }
                summary.trips += 1
                summary.businessKm += businessKm(e)
            } else if e.kind == .testSession {
                summary.testSessions += 1
            }
        }
        readings.sort { $0.time != $1.time ? $0.time < $1.time : $0.km < $1.km }
        summary.firstOdometerKm = readings.first?.km
        summary.lastOdometerKm = readings.last?.km
        if readings.count >= 2, let first = readings.first, let last = readings.last {
            let total = last.km - first.km
            summary.totalKm = total
            if total > 0 { summary.businessShare = Swift.min(Swift.max(summary.businessKm / total, 0), 1) }
        }
        return summary
    }

    /// The latest odometer value in the log, to suggest as the start of the next trip.
    static func latestOdometerKm(_ entries: [BusinessLogEntry]) -> Double? {
        entries.sorted { $0.time < $1.time }.reversed().lazy.compactMap { $0.endOdometerKm ?? $0.startOdometerKm }.first
    }

    // MARK: Typed values

    /// A typed odometer value in the shown unit, as km. Nil when it is empty or not a sensible number.
    static func odometerKm(_ text: String, miles: Bool) -> Double? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
        guard let value = Double(t), value.isFinite, (0...2_000_000).contains(value) else { return nil }
        return miles ? value * Format.kmPerMi : value
    }

    /// A stored odometer value as text for the form, in the shown unit. Empty when there is none.
    static func odometerText(_ km: Double?, miles: Bool) -> String {
        guard let km else { return "" }
        return Format.n(miles ? km / Format.kmPerMi : km, 1)
    }

    // MARK: Export

    /// One CSV field (RFC 4180): quoted when it holds a comma, a quote or a line break, with quotes doubled.
    static func csvField(_ text: String) -> String {
        guard text.contains(where: { $0 == "," || $0 == "\"" || $0.isNewline }) else { return text }
        return "\"" + text.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }

    /// The log as CSV (RFC 4180, lines end in CRLF), oldest first. Times are ISO 8601 local time with the
    /// offset from UTC; distances are in the chosen unit, named in the header.
    static func csv(_ entries: [BusinessLogEntry], miles: Bool, timeZone: TimeZone = .current) -> String {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.calendar = Calendar(identifier: .gregorian)
        fmt.timeZone = timeZone
        fmt.dateFormat = "yyyy-MM-dd'T'HH:mm:ssXXX"
        let unit = miles ? "mi" : "km"
        func n(_ km: Double?) -> String { km.map { String(format: "%.1f", miles ? $0 / Format.kmPerMi : $0) } ?? "" }
        var out = "date_time,kind,start_odometer_\(unit),end_odometer_\(unit),business_\(unit),purpose,notes\r\n"
        for e in entries.sorted(by: { $0.time < $1.time }) {
            let trip = e.kind == .businessTrip
            let fields = [
                fmt.string(from: Format.date(e.time)), e.kind.label, n(e.startOdometerKm), trip ? n(e.endOdometerKm) : "",
                trip ? n(businessKm(e)) : "", e.purpose, e.notes,
            ]
            out += fields.map(csvField).joined(separator: ",") + "\r\n"
        }
        return out
    }

    // MARK: File

    static func encode(_ entries: [BusinessLogEntry]) -> Data? {
        let encoder = JSONEncoder()
        // Readable and stable, in case the file ever has to be opened by hand.
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try? encoder.encode(entries)
    }

    /// Nil when the data isn't a log this version can read.
    static func decode(_ data: Data) -> [BusinessLogEntry]? { try? JSONDecoder().decode([BusinessLogEntry].self, from: data) }
}

/// The add/edit form's fields as typed. Kept apart from the screen so the rules can be tested.
struct BusinessLogDraft: Identifiable, Equatable {
    let id: UUID
    let isNew: Bool
    let kind: BusinessLogKind
    var date: Date
    /// In the shown unit. Trips: the start. Test sessions and plain readings: the one reading.
    var startText: String
    var endText: String
    var purpose: String
    var notes: String
    // What the odometer fields showed when the form opened and the exact km behind it, so a field
    // left alone keeps its value instead of a rounded one.
    private let startShown: String
    private let endShown: String
    private let startKm: Double?
    private let endKm: Double?

    /// A new entry, with the odometer fields prefilled where a value is known.
    init(new kind: BusinessLogKind, now: Date = Date(), startKm: Double?, endKm: Double? = nil, miles: Bool) {
        id = UUID()
        isNew = true
        self.kind = kind
        date = now
        let end: Double? = kind == .businessTrip ? endKm : nil
        let startString = BusinessLog.odometerText(startKm, miles: miles)
        let endString = BusinessLog.odometerText(end, miles: miles)
        self.startKm = startKm
        self.endKm = end
        startShown = startString
        endShown = endString
        startText = startString
        endText = endString
        purpose = ""
        notes = ""
    }

    init(editing entry: BusinessLogEntry, miles: Bool) {
        id = entry.id
        isNew = false
        kind = entry.kind
        date = Format.date(entry.time)
        let startString = BusinessLog.odometerText(entry.startOdometerKm, miles: miles)
        let endString = BusinessLog.odometerText(entry.endOdometerKm, miles: miles)
        startKm = entry.startOdometerKm
        endKm = entry.endOdometerKm
        startShown = startString
        endShown = endString
        startText = startString
        endText = endString
        purpose = entry.purpose
        notes = entry.notes
    }

    /// The entry to save, or what is still wrong with the form.
    func build(miles: Bool) -> Result<BusinessLogEntry, BusinessLogProblem> {
        func value(_ text: String, _ shown: String, _ km: Double?) -> Result<Double?, BusinessLogProblem> {
            let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { return .success(nil) }
            if t == shown, let km { return .success(km) }
            guard let typed = BusinessLog.odometerKm(t, miles: miles) else { return .failure(.badNumber) }
            return .success(typed)
        }
        let start: Double?
        var end: Double? = nil
        switch value(startText, startShown, startKm) {
        case .success(let v): start = v
        case .failure(let p): return .failure(p)
        }
        if kind == .businessTrip {
            switch value(endText, endShown, endKm) {
            case .success(let v): end = v
            case .failure(let p): return .failure(p)
            }
        }
        let why = purpose.trimmingCharacters(in: .whitespacesAndNewlines)
        switch kind {
        case .odometerReading:
            if start == nil { return .failure(.needsReading) }
        case .testSession:
            if why.isEmpty { return .failure(.needsPurpose) }
        case .businessTrip:
            guard let start else { return .failure(.needsStart) }
            if let end, end < start { return .failure(.endBeforeStart) }
            if why.isEmpty { return .failure(.needsPurpose) }
        }
        return .success(BusinessLogEntry(id: id, time: Int64((date.timeIntervalSince1970 * 1000).rounded()), kind: kind,
                                         startOdometerKm: start, endOdometerKm: end, purpose: why,
                                         notes: notes.trimmingCharacters(in: .whitespacesAndNewlines)))
    }
}

/// The business use log, kept in a JSON file in the app's private storage, and the hidden unlock flag.
/// The file is only read once the screen is opened, so builds and accounts that never see it do nothing.
@MainActor
final class BusinessLogStore: ObservableObject {
    static let shared = BusinessLogStore()

    private static let unlockedKey = "business_log_unlocked"
    private static let fileName = "business-log.json"

    /// Oldest first.
    @Published private(set) var entries: [BusinessLogEntry] = []
    /// The owner turned the log on by hand (long press on the version text in Settings).
    @Published private(set) var unlocked: Bool

    private let customFile: URL?
    private let defaults: UserDefaults
    /// False until the file has been read (or found missing). While false nothing is written, so a file
    /// that can't be read right now is never replaced by an empty log.
    private var loaded = false

    /// `file` and `defaults` are only passed by tests.
    init(file: URL? = nil, defaults: UserDefaults = .standard) {
        customFile = file
        self.defaults = defaults
        unlocked = defaults.bool(forKey: Self.unlockedKey)
    }

    private var file: URL {
        if let customFile { return customFile }
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return dir.appendingPathComponent(Self.fileName)
    }

    func setUnlocked(_ on: Bool) {
        defaults.set(on, forKey: Self.unlockedKey)
        unlocked = on
    }

    /// Reads the file the first time it is needed. A file that isn't a readable log is moved aside
    /// (business-log.corrupt-<time>.json) and the log starts empty; it never crashes and never deletes it.
    func loadIfNeeded() {
        guard !loaded else { return }
        let url = file
        guard FileManager.default.fileExists(atPath: url.path) else {
            loaded = true
            return
        }
        // There but unreadable for now (e.g. before the first unlock): try again next time.
        guard let data = try? Data(contentsOf: url) else { return }
        if let list = BusinessLog.decode(data) {
            entries = list.sorted { $0.time < $1.time }
            loaded = true
            return
        }
        let aside = url.deletingLastPathComponent().appendingPathComponent("business-log.corrupt-\(nowMs()).json")
        guard (try? FileManager.default.moveItem(at: url, to: aside)) != nil else { return }
        entries = []
        loaded = true
    }

    /// False when the entry couldn't be saved; the log is then unchanged.
    @discardableResult
    func add(_ entry: BusinessLogEntry) -> Bool {
        change { $0.append(entry) }
    }

    @discardableResult
    func update(_ entry: BusinessLogEntry) -> Bool {
        guard entries.contains(where: { $0.id == entry.id }) else { return false }
        return change { list in
            if let i = list.firstIndex(where: { $0.id == entry.id }) { list[i] = entry }
        }
    }

    @discardableResult
    func delete(_ id: UUID) -> Bool {
        change { $0.removeAll { $0.id == id } }
    }

    /// Writes first and only then shows the change, so what is on screen is always what is in the file.
    private func change(_ edit: (inout [BusinessLogEntry]) -> Void) -> Bool {
        loadIfNeeded()
        guard loaded else { return false }
        var next = entries
        edit(&next)
        next.sort { $0.time < $1.time }
        guard save(next) else { return false }
        entries = next
        return true
    }

    private func save(_ list: [BusinessLogEntry]) -> Bool {
        guard let data = BusinessLog.encode(list) else { return false }
        let url = file
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
            return true
        } catch {
            return false
        }
    }
}
