import BackgroundTasks
import Foundation

/// The 12V log: one line per reading in a small text file in the app's private storage, last 90 days.
/// New readings are added to the end of the file, so saving one never rewrites the whole log.
enum V12Store {
    private static let alertKey = "v12_alert_level"

    private static var file: URL { PrivateFile.url("v12-log.csv") }

    struct Saved {
        var samples: [V12Sample]
        /// Readings from after now: not shown, but they stay in the file.
        var ahead: [V12Sample]
        /// The file still holds readings that are too old: save the list again.
        var needsTrim: Bool
    }

    /// Only reads the file, so it may run off the main thread. Nil when the file is there but can't be read right now
    /// (before the first unlock since the iPhone started): then nothing may be written over it.
    static func load(now: Int64 = nowMs()) -> Saved? {
        switch PrivateFile.read(file) {
        case .missing: return Saved(samples: [], ahead: [], needsTrim: false)
        case .unreadable: return nil
        case .data(let data):
            let all = V12Log.decode(String(decoding: data, as: UTF8.self))
            PrivateFile.keepOutOfBackups(file) // a file from an older version isn't marked yet
            return saved(all, now: now)
        }
    }

    static func saved(_ all: [V12Sample], now: Int64) -> Saved {
        let kept = V12Log.capped(all, now: now), ahead = V12Log.ahead(all, now: now)
        return Saved(samples: kept, ahead: ahead, needsTrim: kept.count + ahead.count != all.count)
    }

    static func save(_ samples: [V12Sample]) {
        PrivateFile.write(Data(V12Log.encode(samples).utf8), to: file)
    }

    static func append(_ sample: V12Sample) {
        let data = Data((V12Log.line(sample) + "\n").utf8)
        let url = file
        guard FileManager.default.fileExists(atPath: url.path) else {
            PrivateFile.write(data, to: url)
            return
        }
        // There but not writable right now: skip this reading rather than replace the whole log with it.
        guard let handle = try? FileHandle(forWritingTo: url) else { return }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: data)
    }

    static func loadAlertLevel() -> Int { UserDefaults.standard.integer(forKey: alertKey) }
    static func saveAlertLevel(_ level: Int) { UserDefaults.standard.set(level, forKey: alertKey) }

    private static let missedInRowKey = "v12_missed_in_row"
    private static let missedTotalKey = "v12_missed_total"
    private static let lastCheckKey = "v12_last_check"

    /// Quick checks that couldn't reach the adapter: in a row, and over the latest night.
    /// Kept so the count survives iPhone closing the app overnight.
    static func loadMissed() -> (inRow: Int, total: Int) {
        (UserDefaults.standard.integer(forKey: missedInRowKey), UserDefaults.standard.integer(forKey: missedTotalKey))
    }

    static func saveMissed(inRow: Int, total: Int) {
        UserDefaults.standard.set(inRow, forKey: missedInRowKey)
        UserDefaults.standard.set(total, forKey: missedTotalKey)
    }

    /// When the last watch check ran (whether or not it reached the adapter), or 0.
    static func loadLastCheck() -> Int64 { Int64(UserDefaults.standard.double(forKey: lastCheckKey)) }
    static func saveLastCheck(_ time: Int64) { UserDefaults.standard.set(Double(time), forKey: lastCheckKey) }

    private static let lastResumeKey = "v12_last_resume"

    /// When watching last started reading the car again by itself, kept so iPhone closing the app doesn't reset it.
    static func loadLastResume() -> Int64 { Int64(UserDefaults.standard.double(forKey: lastResumeKey)) }
    static func saveLastResume(_ time: Int64) { UserDefaults.standard.set(Double(time), forKey: lastResumeKey) }
}

/// iPhone gives an app in the background only occasional time. While the app is watching the 12V,
/// this asks iOS for a background refresh now and then. Each refresh does at most one check: connect the
/// Bluetooth link to the adapter, ask it for its voltage (ATRV) and disconnect again (or, with "Keep the
/// adapter connected" on, reopen the kept link if it dropped). It never talks to the car.
enum V12Background {
    static let id = "com.justice.OceanABRP.v12refresh"
    private static let activeKey = "v12_watch_active"

    /// True while watch mode is on, so a refresh after iPhone closed the app knows to carry on.
    static var active: Bool { UserDefaults.standard.bool(forKey: activeKey) }

    static func setActive(_ on: Bool, minutes: Int) {
        if !on && !active { return }
        UserDefaults.standard.set(on, forKey: activeKey)
        if on {
            schedule(minutes: minutes)
        } else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: id)
        }
    }

    static func schedule(minutes: Int) {
        let request = BGAppRefreshTaskRequest(identifier: id)
        request.earliestBeginDate = Date(timeIntervalSinceNow: Double(V12Watch.interval(minutes)) * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    /// Called once while the app launches.
    static func register() {
        _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: .main) { task in
            MainActor.assumeIsolated { Car.shared.handleV12Refresh(task) }
        }
    }
}

/// Makes sure a background task is marked finished exactly once.
@MainActor
final class BackgroundFinish {
    private let task: BGTask
    private var done = false

    init(_ task: BGTask) { self.task = task }

    func finish(_ success: Bool) {
        guard !done else { return }
        done = true
        task.setTaskCompleted(success: success)
    }
}
