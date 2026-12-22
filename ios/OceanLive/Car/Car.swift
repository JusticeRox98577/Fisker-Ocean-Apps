import BackgroundTasks
import Foundation
import UIKit

struct CarState: Equatable {
    var status: Status = .idle
    var message: String?
    var adapterName: String?
    var snapshot = Snapshot()
    var mode: Mode = .parked
    var currentCharge: HistoryEntry?
    var currentDrive: HistoryEntry?
    var vin: String?
    var abrpStatus: String?
    var lastUpdate: Int64?
    /// Charge lost while parked, measured when this connection started.
    var parked: ParkedDrain?
    /// Why the app stopped reading on its own (the car went to sleep, or it sat parked with the app
    /// in the background). Nil while connected, and after the user disconnects.
    var stopped: String?
    /// The car is asleep and the app only asks the adapter for the 12V now and then.
    var watching = false
    /// When the next 12V check is due while watching.
    var nextWatch: Int64?
    /// Quick checks couldn't reach the adapter twice in a row or more (it has probably turned its Bluetooth off).
    var watchUnreachable = false
    /// An adapter with the saved name, found at a new Bluetooth identifier after the saved one couldn't be reached.
    /// Only offered on the start card: the app never connects to it by itself.
    var movedAdapter: FoundAdapter?

    var connected: Bool { status == .live }
    /// The status line while watching the 12V.
    var watchStatus: String { V12Watch.status(unreachable: watchUnreachable) }
}

struct FaultScan: Equatable {
    var running = false
    /// Cancel was tapped: the scan ends once the module being asked has answered.
    var stopping = false
    var progress = 0
    var total = Ecus.scanList.count
    var current: String?
    var codes: [Dtc] = []
    /// Module code to what happened: "ok", "no answer", "incomplete", ...
    var modules: [String: String] = [:]
    var finishedAt: Int64?
    var error: String?
    /// What changed since the last scan of this car.
    var changes = ScanChanges()
}

/// Reading software versions and part numbers from the modules. Read-only.
struct VersionRead {
    var running = false
    var progress = 0
    var total = 0
    var current: String?
    var list: [ModuleVersion] = []
    var finishedAt: Int64?
    var error: String?
}

enum CarAction {
    case clear, restart

    var label: String { self == .clear ? String(localized: "Clear codes") : String(localized: "Restart") }
}

struct ActionOutcome: Identifiable {
    let ecu: Ecu
    let action: CarAction
    let result: UdsResult
    /// Codes the module still reports after the action, or nil if the re-check got no answer.
    let remaining: Int?

    var id: String { ecu.code }
}

struct ActionRun {
    var running = false
    var action: CarAction?
    var current: String?
    var done = 0
    var total = 0
    var outcomes: [ActionOutcome] = []
    /// Why the action didn't start, or stopped part way, when the safety check failed.
    var stopReason: String?
}

/// One request at a time on the adapter, across the poll loop, the fault scan and actions.
@MainActor
final class AsyncLock {
    private var locked = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func lock() async {
        if !locked { locked = true; return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func unlock() {
        if waiters.isEmpty { locked = false } else { waiters.removeFirst().resume() }
    }
}

/// The one connection to the car, shared by every screen.
@MainActor
final class Car: ObservableObject {
    /// One connection shared by the phone screens and CarPlay.
    static let shared = Car()

    @Published private(set) var state = CarState()
    @Published private(set) var found: [FoundAdapter] = []
    /// The look for adapters has run its time: the list stays, but nothing is added any more.
    @Published private(set) var scanEnded = false
    @Published private(set) var history: [HistoryEntry] = []
    @Published private(set) var settings: Settings
    @Published private(set) var faults = FaultScan()
    @Published private(set) var action = ActionRun()
    @Published private(set) var importedCount = 0
    @Published private(set) var pastScans: [SavedScan] = []
    @Published private(set) var versions = VersionRead()
    /// The last 30 parked periods, oldest first.
    @Published private(set) var drains: [ParkedDrain] = []
    /// Saved 12V readings, last 90 days, oldest first.
    @Published private(set) var v12: [V12Sample] = []
    /// Saved readings from after now (a clock was wrong): not shown, but kept in the file.
    private var v12Ahead: [V12Sample] = []
    /// Quick checks that couldn't reach the adapter during the latest night of watching.
    @Published private(set) var v12Missed = 0
    #if SECURITY_ACCESS
    /// Live state of a Security Access (UDS 0x27) unlock attempt.
    @Published private(set) var security = SecurityState()
    #endif

    private let transport = ElmTransport()
    private let bus = AsyncLock()
    private let tracker = Tracker()
    private let alerts = Alerts()
    private let location = LocationFeed()
    /// Charging Live Activity and home-screen widget. Display only.
    private let liveActivity = LiveActivityController()
    /// Latest reading for the Apple Watch app. Display only.
    private let watchLink = WatchLink()
    private var task: Task<Void, Never>?
    private var wantConnected = false
    /// When each adapter in the list was last updated.
    private var foundAt: [UUID: Int64] = [:]
    private var selectedEcu: Ecu?
    /// Commands in a row the adapter itself didn't answer. It answers straight away even when the car is silent
    /// (NO DATA), so a few of these mean the adapter is gone.
    private var silentReplies = 0
    private static let maxSilentReplies = 3
    private var abrp = AbrpPacing()
    /// The VIN read last, to notice a different car on the next connection.
    private var lastVin: String?
    /// Compare the first reading of a connection with the saved anchor.
    private var parkedCheckPending = false
    private var parkedCheckStarted: Int64 = 0
    private var latestAnchor: ParkedAnchor?
    private var anchorSavedAt: Int64 = 0
    /// Readings from this connection that show the car is standing still and not charging, for clear and restart.
    private var changeGuard = ChangeGuard()

    private var carPlayConnected = false
    /// The user tapped Disconnect: don't connect again just because the app came back on screen.
    private var userStopped = false
    /// When to stop reading so the car can sleep.
    private var sleepPolicy = SleepPolicy()
    /// Reconnect attempts since the adapter dropped. Back to 0 once the car answers.
    private var adapterRetries = 0
    /// The look for the saved adapter at a new Bluetooth identifier while its scan runs, so a late end of it
    /// never stops a newer scan.
    private var movedToken: UUID?

    /// The next 12V reading of this connection is its first.
    private var v12FirstOfConnection = true
    private var v12Alert = V12LowAlert(level: V12Store.loadAlertLevel())
    /// Watching the 12V while the car sleeps, or nil.
    private var watch: V12Watch?
    private var watchNextAt: Int64 = 0
    private var watchLastAt: Int64 = 0
    private var watchBusy = false
    /// The quick check in progress, so its time limit and its disconnect never touch a later connection.
    private var quickToken: UUID?
    /// Extra time asked of iPhone for the quick check in progress, so the app isn't paused with the link open.
    private var quickBackgroundTask: UIBackgroundTaskIdentifier = .invalid
    /// The adapter whose 12V was being watched when the owner started a scan or a connect, so watching carries on
    /// when that comes to nothing.
    private var watchedAdapter: String?

    /// Which saved lists have been read. One that can't be read yet (iPhone not unlocked since it started) is read
    /// again when the app comes on screen, and nothing is saved over it until then.
    private var historyLoaded = false
    private var openSessionLoaded = false
    private var scansLoaded = false
    private var v12Loaded = false
    private var v12Loading = false
    private var descriptionsLoaded = false
    private var descriptionsLoading = false
    /// When the drive or charge in progress was last saved, and whether the file holds one.
    private var openSavedAt: Int64 = 0
    private var openSaved = false

    /// Seconds between readings: every second while CarPlay is showing, every two otherwise.
    private var pollInterval: Double { carPlayConnected ? 1 : 2 }

    func setCarPlayConnected(_ on: Bool) { carPlayConnected = on }

    /// The phone app went off screen or came back. Coming back connects again if auto-connect is on,
    /// unless the user disconnected. Nothing reconnects while the app stays in the background.
    func setInBackground(_ on: Bool) {
        guard !on else { return }
        // On screen means unlocked: read what was still locked away at launch, the ABRP token and key included.
        _ = settings.retrySecrets()
        loadSaved()
        // While watching the 12V, coming back on screen only asks the adapter for the 12V, so the car stays asleep.
        if watch != nil {
            if watchCheckDue {
                watchSoon()
            } else if task == nil {
                // iPhone closed the app since the last check: just wait for the next one.
                task = Task { await runWatch() }
            }
        } else if !userStopped {
            autoStart()
        }
    }

    /// Whether the phone app is on screen. Asked of the scenes themselves, not remembered, so a launch
    /// that only brings up CarPlay (no phone screen at all) counts as the background once CarPlay goes.
    private var phoneOnScreen: Bool {
        UIApplication.shared.connectedScenes.contains {
            $0.session.role == .windowApplication && $0.activationState == .foregroundActive
        }
    }

    init() {
        settings = Settings.load()
        state.adapterName = settings.adapterName
        drains = ParkedStore.loadDrains()
        loadSaved()
        transport.onDisconnected = { [weak self] in self?.adapterDropped() }
        v12Missed = V12Store.loadMissed().total
        watchLastAt = V12Store.loadLastCheck()
        // iPhone ended the app while it was watching the 12V: carry on, without connecting until it gets time.
        if settings.v12Watch && V12Background.active && settings.adapterId != nil {
            beginWatch(carStoppedAnswering: true, at: nowMs() - V12Watch.settleMs, fresh: false)
        }
    }

    /// Reads the saved lists that aren't loaded yet, and puts what this run already added after them.
    private func loadSaved() {
        if !historyLoaded, let saved = HistoryStore.load() {
            historyLoaded = true
            let added = !history.isEmpty
            history = saved + history
            if added { saveHistory() }
        }
        // A drive or charge that was still going when iPhone ended the app.
        if historyLoaded, !openSessionLoaded, let open = OpenSessionStore.load() {
            openSessionLoaded = true
            let lost = OpenSessionStore.recovered(open, into: history)
            if !lost.isEmpty {
                history = (history + lost).sorted { $0.start < $1.start }
                saveHistory()
            }
            if !open.isEmpty { OpenSessionStore.clear() }
        }
        if !scansLoaded, let saved = FaultHistoryStore.load() {
            scansLoaded = true
            let added = !pastScans.isEmpty
            pastScans = Array((saved + pastScans).suffix(FaultHistory.max))
            if added { savePastScans() }
        }
        loadV12()
        loadDescriptions()
    }

    private func saveHistory() {
        if historyLoaded { HistoryStore.save(history) }
    }

    private func savePastScans() {
        if scansLoaded { FaultHistoryStore.save(pastScans) }
    }

    /// The 12V log can hold months of readings, so it is read off the main thread. Readings taken meanwhile are
    /// only kept in memory, and added to the file here.
    private func loadV12() {
        guard !v12Loaded, !v12Loading else { return }
        v12Loading = true
        Task {
            let saved = await Task.detached(priority: .userInitiated) { V12Store.load() }.value
            v12Loading = false
            // Nil: not readable yet. Loaded: the owner cleared the log meanwhile.
            guard let saved, !v12Loaded else { return }
            v12Loaded = true
            let added = v12
            v12 = saved.samples + added
            v12Ahead = saved.ahead
            if saved.needsTrim {
                V12Store.save(v12 + v12Ahead)
            } else {
                added.forEach { V12Store.append($0) }
            }
        }
    }

    /// Location is only used while connected to the car, for ABRP.
    private func updateLocation() {
        location.setEnabled(settings.abrpEnabled && settings.abrpLocation && wantConnected)
    }

    func updateSettings(_ change: (inout Settings) -> Void) {
        // Read the Keychain first if it was locked at launch, so its token and key aren't taken for empty edits.
        _ = settings.retrySecrets()
        let before = settings
        var next = settings
        change(&next)
        settings = next
        next.save()
        if next.abrpEnabled && next.abrpLocation && !(before.abrpEnabled && before.abrpLocation) { location.askPermission() }
        updateLocation()
        updateScreenLock()
        if !next.v12Watch && watch != nil {
            // Turned off while watching: let go of the adapter, as before this setting existed.
            stopTask()
            transport.disconnect()
            endWatch()
            state.stopped = SleepPolicy.asleepMessage
        } else if watch != nil && next.v12WatchKeepConnected != before.v12WatchKeepConnected {
            state.watchUnreachable = !next.v12WatchKeepConnected && (watch?.adapterUnreachable ?? false)
            state.stopped = state.watchStatus
            if next.v12WatchKeepConnected {
                // Open the link now and keep it, as the user asked.
                watchSoon()
            } else if !watchBusy {
                // Back to quick checks: let go of the link so the adapter can sleep until the next check.
                transport.disconnect()
            }
        }
        if watch != nil && next.v12WatchMinutes != before.v12WatchMinutes {
            // The new interval counts from the last check, not only from the next one on.
            watchNextAt = Swift.max(nowMs(), watchLastAt + Int64(V12Watch.interval(next.v12WatchMinutes)) * 60_000)
            state.nextWatch = watchNextAt
            V12Background.schedule(minutes: next.v12WatchMinutes)
            if !watchBusy {
                task?.cancel()
                task = Task { await runWatch() }
            }
        }
    }

    // MARK: Connection

    /// How long a look for adapters lasts: it uses the battery, and anything in reach has shown up by then.
    static let scanSeconds = 60.0

    func scan() {
        stopTask()
        rememberWatch()
        endWatch()
        transport.disconnect()
        found = []
        foundAt = [:]
        scanEnded = false
        state.status = .scanning
        state.message = nil
        state.stopped = nil
        task = Task {
            do {
                try await transport.startScan { [weak self] adapter in self?.foundAdapter(adapter) }
                try await Task.sleep(nanoseconds: UInt64(Self.scanSeconds * 1_000_000_000))
                transport.stopScan()
                scanEnded = true
            } catch {
                // Cancelled: whatever took over (Cancel, a connect) says what happens next.
                if Task.isCancelled { return }
                state.status = .error
                state.message = error.localizedDescription
                resumeWatch()
            }
        }
    }

    /// Adapters send several times a second. Only a new one, a new name or a clear change in signal, at most once a
    /// second each, redraws the list.
    private func foundAdapter(_ adapter: FoundAdapter) {
        let now = nowMs()
        if let known = found.first(where: { $0.id == adapter.id }), known.name == adapter.name,
           abs(known.rssi - adapter.rssi) < 6 || now - (foundAt[adapter.id] ?? 0) < 1000 { return }
        foundAt[adapter.id] = now
        var list = found.filter { $0.id != adapter.id }
        list.append(adapter)
        found = list.sorted { a, b in
            let la = Self.looksLikeObd(a.name), lb = Self.looksLikeObd(b.name)
            return la != lb ? la : a.rssi > b.rssi
        }
    }

    func cancelScan() {
        stopTask()
        state.status = .idle
        resumeWatch()
    }

    /// The app left the screen with the adapter list still open. If the list interrupted watching the 12V, watching
    /// carries on: nobody may come back to close the list before morning. Otherwise the list stays.
    func leaveScan() {
        if state.status == .scanning && watchedAdapter != nil { cancelScan() }
    }

    /// Before a scan or a connect ends watch mode: remember which adapter was being watched.
    private func rememberWatch() {
        if watch != nil { watchedAdapter = settings.adapterId }
    }

    /// A scan or a connect came to nothing: go back to watching the 12V if that is what it interrupted. What went
    /// wrong stays on screen.
    private func resumeWatch() {
        guard let id = watchedAdapter else { return }
        watchedAdapter = nil
        guard settings.v12Watch, settings.adapterId == id, watch == nil else { return }
        let status = state.status, message = state.message
        beginWatch(carStoppedAnswering: true, at: nowMs() - V12Watch.settleMs, fresh: false)
        if status == .error {
            state.status = .error
            state.message = message
        }
        task = Task { await runWatch() }
    }

    func connect(_ adapter: FoundAdapter) { connect(id: adapter.id, name: adapter.name) }

    /// `lookForMoved`: the saved adapter was asked for (auto-connect, CarPlay or its Connect button). If it can't
    /// be reached, one short scan looks for it at a new Bluetooth identifier.
    func connect(id: UUID, name: String, lookForMoved: Bool = false) {
        stopTask()
        rememberWatch()
        endWatch()
        wantConnected = true
        userStopped = false
        updateSettings { $0.adapterId = id.uuidString; $0.adapterName = name }
        state.status = .connecting
        state.message = nil
        state.stopped = nil
        state.adapterName = name
        task = Task { await runSession(id: id, firstAttempt: true, lookForMoved: lookForMoved) }
    }

    func connectSaved() {
        guard let raw = settings.adapterId, let id = UUID(uuidString: raw) else { return }
        connect(id: id, name: settings.adapterName ?? String(localized: "Adapter"), lookForMoved: true)
    }

    /// "Use it": the owner says the adapter found at a new Bluetooth identifier is theirs. Connects to it and saves
    /// it, as picking it from the list does. Only ever called from the button.
    func useMovedAdapter() {
        guard let moved = state.movedAdapter else { return }
        connect(id: moved.id, name: settings.adapterName ?? moved.name)
    }

    /// "Not now": the offer goes until the next connect that can't reach the adapter.
    func dismissMovedAdapter() {
        if movedToken != nil { transport.stopScan() }
        endMovedCheck()
    }

    func disconnect() {
        wantConnected = false
        userStopped = true
        stopTask()
        endWatch()
        watchedAdapter = nil
        transport.disconnect()
        endSessions()
        state.status = .idle
        state.message = nil
        state.stopped = nil
        state.abrpStatus = nil
        updateScreenLock()
        updateLocation()
    }

    /// Stops reading and lets go of the adapter so the car can sleep. No timer brings it back:
    /// the next connection waits for the user to open the app, CarPlay to connect, or a tap on Connect.
    private func stopReading(_ reason: String) {
        wantConnected = false
        task = nil // called from the session itself, as its last step
        transport.disconnect()
        endSessions() // saves the parked anchor, like a disconnect
        sleepPolicy.reset()
        adapterRetries = 0
        state.status = .idle
        state.message = nil
        state.stopped = reason
        state.abrpStatus = nil
        updateScreenLock()
        updateLocation()
    }

    func forgetAdapter() {
        disconnect()
        updateSettings { $0.adapterId = nil; $0.adapterName = nil }
        state.adapterName = nil
    }

    /// Auto-connect when the app opens or comes back on screen, or CarPlay connects. Never on a timer.
    func autoStart() {
        let notReading = state.status == .idle || state.status == .error
        if settings.autoStart && settings.adapterId != nil && notReading { connectSaved() }
    }

    private func stopTask() {
        task?.cancel()
        task = nil
        transport.stopScan()
        // A look for the adapter at a new identifier runs in the task: it ends too, and its offer goes.
        endMovedCheck()
    }

    private func runSession(id: UUID, firstAttempt: Bool, lookForMoved: Bool = false) async {
        var first = firstAttempt
        adapterRetries = 0
        sleepPolicy.reset()
        while wantConnected && !Task.isCancelled {
            // The Bluetooth link is open and the adapter is being set up.
            var linkUp = false
            do {
                // Watch mode may have kept the link to this adapter open.
                if transport.connectedId != id {
                    transport.disconnect()
                    try await transport.connect(id: id)
                }
                linkUp = true
                await bus.lock()
                do {
                    try await transport.initialize()
                    selectedEcu = nil
                    silentReplies = 0
                    bus.unlock()
                } catch {
                    bus.unlock()
                    throw error
                }
                if first {
                    // Not after a short drop, or a 12V or battery warning would come again with every reconnect.
                    alerts.resetHealth()
                    abrp.newConnection()
                    Alerts.requestIfNeeded(settings)
                }
                parkedCheckPending = true
                parkedCheckStarted = nowMs()
                v12FirstOfConnection = true
                // Nothing seen on an earlier connection counts towards clearing codes or restarting a module.
                changeGuard.reset()
                first = false
                watchedAdapter = nil
                state.status = .live
                state.message = nil
                updateScreenLock()
                // Always read again: the adapter may be in another car now.
                state.vin = nil
                try await readVin()
                try await poll()
            } catch {
                if Task.isCancelled || !wantConnected { return }
                if let stop = error as? CarError {
                    if settings.v12Watch {
                        // Stop reading the car, but keep the adapter and ask it alone for the 12V now and then.
                        enterWatch(carStoppedAnswering: stop == .asleep)
                        return
                    }
                    // The car went quiet, or sat parked long enough: stop for good so it can sleep.
                    stopReading(stop.message)
                    return
                }
                transport.disconnect()
                endSessions()
                if first {
                    // A first attempt that fails is usually the adapter asleep or held by another app, the wrong
                    // adapter or the car being off. No second try: say what failed and what helps.
                    wantConnected = false
                    let failure = FirstConnect.failure(error, linkUp: linkUp)
                    state.status = .error
                    state.message = FirstConnect.message(failure, error: error, adapterName: settings.adapterName)
                    updateScreenLock()
                    updateLocation()
                    if failure == .unreachable && lookForMoved { await lookForMovedAdapter(savedId: id) }
                    if !Task.isCancelled { resumeWatch() }
                    return
                }
                // The adapter dropped while the car was answering: a few short tries, then stop.
                adapterRetries += 1
                guard let delay = SleepPolicy.retryDelay(attempt: adapterRetries) else {
                    if settings.v12Watch {
                        // Watch mode tries the adapter again at most once per check interval, and only asks it for the 12V.
                        enterWatch(carStoppedAnswering: true)
                        return
                    }
                    stopReading(SleepPolicy.adapterLostMessage)
                    return
                }
                state.status = .reconnecting
                state.message = error.localizedDescription
                updateScreenLock()
                try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            }
        }
    }

    /// After the saved adapter couldn't be reached: one Bluetooth scan of at most 8 s for an adapter with the same
    /// name at a new identifier (a vLinker MC+ gets a new one each time it's plugged in). A scan only listens, so
    /// it never reaches the car. A match is only offered: another Ocean's adapter with the same name may be parked
    /// next to you. Runs in the session task, so a connect, a scan or a disconnect ends it.
    private func lookForMovedAdapter(savedId: UUID) async {
        let savedName = settings.adapterName
        // Bluetooth off or not allowed: skip it quietly, the message already says what to try.
        guard MovedAdapter.canLookFor(savedName), transport.poweredOn, !Task.isCancelled else { return }
        let token = UUID()
        movedToken = token
        do {
            try await transport.startScan { [weak self] adapter in
                guard let self, self.movedToken == token else { return }
                if adapter.id == savedId {
                    // Awake at its saved identifier after all: nothing to offer.
                    self.endMovedScan(token)
                } else if MovedAdapter.matches(name: adapter.name, id: adapter.id, savedName: savedName, savedId: savedId) {
                    self.endMovedScan(token)
                    self.state.movedAdapter = adapter
                }
            }
        } catch {
            if movedToken == token { movedToken = nil }
            return
        }
        try? await Task.sleep(nanoseconds: UInt64(MovedAdapter.scanSeconds * 1_000_000_000))
        endMovedScan(token)
    }

    /// Stops the look's scan, unless something newer (a connect, the adapter list) has taken over since.
    private func endMovedScan(_ token: UUID) {
        guard movedToken == token else { return }
        movedToken = nil
        transport.stopScan()
    }

    /// Forgets a running look (its caller stops the scan) and takes the offer off the start card.
    private func endMovedCheck() {
        movedToken = nil
        if state.movedAdapter != nil { state.movedAdapter = nil }
    }

    private func adapterDropped() {
        if watch != nil {
            // A kept link: try it again, no more than once per check interval. Quick checks let go of the link
            // on purpose, and a drop during one only fails that check.
            if settings.v12WatchKeepConnected { watchSoon() }
            return
        }
        onLost(String(localized: "Adapter disconnected."))
    }

    private func onLost(_ reason: String) {
        guard wantConnected, state.status == .live else { return }
        state.status = .reconnecting
        state.message = reason
    }

    private func updateScreenLock() {
        UIApplication.shared.isIdleTimerDisabled = state.status == .live && settings.keepScreenOn
    }

    // MARK: Polling

    /// One command; nil when the adapter timed out. Other errors (disconnects) are thrown.
    private func query(_ command: String, timeout: Double = 4) async throws -> String? {
        do {
            let reply = try await transport.send(command, timeout: timeout)
            silentReplies = 0
            return reply
        } catch ElmError.timeout {
            silentReplies += 1
            return nil
        }
    }

    /// Throws once the adapter has been silent for a few commands in a row, so reading every module in turn doesn't
    /// wait out minutes of time limits on a dead link.
    private func checkAdapterAnswers() throws {
        if silentReplies >= Self.maxSilentReplies { throw ElmError.timeout }
    }

    /// Points the adapter at one module. False when it didn't confirm both where requests go and which replies it
    /// lets through: anything sent then could reach another module, or show another module's answer as this one's.
    private func selectEcu(_ ecu: Ecu) async throws -> Bool {
        if selectedEcu == ecu { return true }
        selectedEcu = nil
        let header = try await query("ATSH" + ecu.request)
        guard Elm.accepted(header) else { return false }
        let filter = try await query("ATCRA" + ecu.response)
        guard Elm.accepted(filter) else { return false }
        selectedEcu = ecu
        return true
    }

    /// Whether the car answered (a "NO DATA" from the adapter doesn't count), and the value.
    private func read(_ did: Did) async throws -> (Bool, Double?) {
        guard try await selectEcu(did.ecu), let reply = try await query(did.command) else { return (false, nil) }
        return (Elm.carAnswered(reply), Elm.read(reply, did))
    }

    private func poll() async throws {
        var misses = 0
        var cycle = 0
        // Slow values are kept between their reads, but only ones read on this connection.
        var kept = state.snapshot.withoutSlowValues
        while wantConnected && !Task.isCancelled {
            let cycleStart = Date()
            var answered = false
            var snap = kept
            var fresh12v: (volts: Double, source: String)?
            var freshOdometer: Double?
            // When each guard reading came back; snap.time is only set after the whole cycle.
            var packVTime: Int64?
            var odometerTime: Int64?
            let flip = settings.flipCurrent
            await bus.lock()
            do {
                var dids = Pids.fast
                if cycle % 5 == 0 { dids += Pids.slow.filter { $0 != Pids.aux12v } + [Pids.odometer] }
                for did in dids {
                    let (got, value) = try await read(did)
                    try checkAdapterAnswers()
                    if got { answered = true }
                    let v = (did == Pids.packA && flip) ? value.map { -$0 } : value
                    if did == Pids.packV, v != nil { packVTime = nowMs() }
                    if did == Pids.odometer { freshOdometer = v; if v != nil { odometerTime = nowMs() } }
                    // Keep slow values between their reads; fast ones go blank if the car stops answering.
                    if v != nil || Pids.fast.contains(did) { snap = snap.with(did.key, v) }
                }
                if cycle % 5 == 0 {
                    // 12V: the BMS's own reading of the 12V terminal, else the adapter's supply voltage (OBD pin 16).
                    if let bms = try await read(Pids.aux12v).1 {
                        snap.aux12v = bms
                        snap.aux12vSource = V12Source.bms
                        fresh12v = (bms, V12Source.bms)
                    } else {
                        // The adapter answers this itself, so it says nothing about whether the car is awake.
                        let reply = try await query("ATRV")
                        let v = reply.flatMap { Elm.adapterVoltage($0) }
                        snap.aux12v = v
                        snap.aux12vSource = v == nil ? nil : V12Source.port
                        if let v { fresh12v = (v, V12Source.port) }
                    }
                }
                bus.unlock()
            } catch {
                bus.unlock()
                throw error
            }
            snap.time = nowMs()

            if answered {
                misses = 0
                adapterRetries = 0
                // Only readings taken in this cycle: fast values go blank when not answered, slow ones are kept.
                // Power is stamped with the older of its two reads (packV comes before packA).
                if let kw = snap.powerKw, let t = packVTime { changeGuard.addPower(kw, at: t) }
                if let km = freshOdometer, let t = odometerTime { changeGuard.addOdometer(km, at: t) }
                kept = snap
                onReading(snap)
                // Saves a reading the poll took anyway; never asks the car for anything extra.
                if let r = fresh12v { recordV12(r.volts, source: r.source, mode: V12Sample.Kind(tracker.mode)) }
            } else {
                misses += 1
            }
            switch sleepPolicy.afterPoll(misses: misses, retrying: adapterRetries > 0, mode: tracker.mode,
                                         background: !phoneOnScreen, carScreen: carPlayConnected, now: nowMs()) {
            case .keepReading: break
            case .carAsleep: throw CarError.asleep
            case .parkedIdle: throw CarError.parkedIdle
            }
            cycle += 1
            // Wait out the rest of the interval, so a reading lands every second (or two) no matter how long the adapter took.
            let wait = Swift.max(pollInterval - Date().timeIntervalSince(cycleStart), 0.05)
            try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
        }
    }

    private func onReading(_ snap: Snapshot) {
        let finished = tracker.update(snap)
        state.snapshot = snap
        state.lastUpdate = snap.time
        state.mode = tracker.mode
        state.currentCharge = tracker.currentCharge
        state.currentDrive = tracker.currentDrive
        finished.forEach(addHistory)
        // Only a charge seen to stop: losing the connection says nothing about it.
        for charge in finished where charge.kind == .Charge { alerts.chargingStopped(charge, settings: settings) }
        if !finished.isEmpty || snap.time - openSavedAt >= 60_000 { saveOpenSession() }
        alerts.check(snap, mode: tracker.mode, settings: settings)
        trackParked(snap)
        maybeSendAbrp(snap)
        liveActivity.onReading(state, settings: settings, history: history)
        watchLink.onReading(state, settings: settings, history: history)
    }

    // MARK: 12V log

    /// Saves a 12V reading: about once a minute, plus any change of 0.05 V or more.
    private func recordV12(_ volts: Double, source: String, mode: V12Sample.Kind, method: V12Method = .keptOpen) {
        let now = nowMs()
        let first = v12FirstOfConnection
        v12FirstOfConnection = false
        let resting = V12Log.isResting(volts: volts, mode: mode, firstOfConnection: first, now: now, in: v12)
        let sample = V12Sample(time: now, volts: volts, source: source, mode: mode, resting: resting, method: method)
        // Readings while the car is awake only re-arm the low-12V warning.
        checkV12Alert(volts, asleep: mode == .asleep)
        guard V12Log.shouldKeep(sample, after: v12.last) else { return }
        var list = v12
        list.append(sample)
        if v12Loaded {
            if let oldest = list.first, now - oldest.time > V12Log.keepMs + 86_400_000 {
                // Trim the file about once a day.
                v12Ahead += V12Log.ahead(list, now: now)
                list = V12Log.capped(list, now: now)
                V12Store.save(list + v12Ahead)
            } else {
                V12Store.append(sample)
            }
        }
        v12 = list
    }

    private func checkV12Alert(_ volts: Double, asleep: Bool) {
        let before = v12Alert.level
        var next = v12Alert
        let fire = next.check(volts, asleep: asleep)
        // With the warnings off it may only re-arm: a warning nobody got must still come once they are on.
        guard settings.healthAlerts || next.level < before else { return }
        v12Alert = next
        if next.level != before { V12Store.saveAlertLevel(next.level) }
        if fire != .none { alerts.v12Low(volts, veryLow: fire == .veryLow) }
    }

    // MARK: Watching the 12V while the car sleeps

    /// Called from the session instead of stopReading when the setting is on. Reading the car stops
    /// exactly as before. Normally the app then lets go of the adapter and only connects for a quick check
    /// now and then; with "Keep the adapter connected" on, the Bluetooth link stays open instead.
    private func enterWatch(carStoppedAnswering: Bool) {
        wantConnected = false
        endSessions()
        sleepPolicy.reset()
        adapterRetries = 0
        state.abrpStatus = nil
        beginWatch(carStoppedAnswering: carStoppedAnswering, at: nowMs(), fresh: true)
        // A first reading straight away marks when the car went to sleep. A quick check uses the link that is
        // still open for it, then lets go.
        watchNextAt = nowMs()
        task = Task { await runWatch() } // replaces the session, which ends right after this
        updateScreenLock()
        updateLocation()
    }

    /// `fresh` starts a new night of watching; otherwise it carries on one iPhone interrupted by closing the app.
    private func beginWatch(carStoppedAnswering: Bool, at time: Int64, fresh: Bool) {
        var missed = V12Store.loadMissed()
        if fresh {
            missed = (0, 0)
            V12Store.saveMissed(inRow: 0, total: 0)
        }
        let w = V12Watch(startedAt: time, carStoppedAnswering: carStoppedAnswering,
                         missedInRow: missed.inRow, missedTotal: missed.total)
        watch = w
        v12Missed = w.missedTotal
        let intervalMs = Int64(V12Watch.interval(settings.v12WatchMinutes)) * 60_000
        watchNextAt = !fresh && watchLastAt > 0 ? watchLastAt + intervalMs : nowMs() + intervalMs
        state.status = .idle
        state.message = nil
        state.watchUnreachable = !settings.v12WatchKeepConnected && w.adapterUnreachable
        state.stopped = state.watchStatus
        state.watching = true
        state.nextWatch = watchNextAt
        V12Background.setActive(true, minutes: settings.v12WatchMinutes)
    }

    /// Leaves watch mode. Doesn't touch the adapter link: the caller decides.
    private func endWatch() {
        guard watch != nil || state.watching else { return }
        watch = nil
        quickToken = nil
        state.watching = false
        state.nextWatch = nil
        if state.stopped == V12Watch.statusText || state.stopped == V12Watch.unreachableText { state.stopped = nil }
        state.watchUnreachable = false
        V12Background.setActive(false, minutes: settings.v12WatchMinutes)
    }

    /// Whether iPhone giving the app a moment (a background refresh, or the app coming on screen) should check now.
    private var watchCheckDue: Bool {
        if settings.v12WatchKeepConnected { return nowMs() - watchLastAt >= 60_000 }
        // Also due when the planned check has come, such as the quick re-check after a first high reading.
        if watchNextAt > 0 && nowMs() >= watchNextAt { return true }
        return V12Watch.checkDue(now: nowMs(), lastCheck: watchLastAt, intervalMinutes: settings.v12WatchMinutes)
    }

    /// Takes a 12V reading now if one is due, or tries the link again (no more than V12Watch allows).
    private func watchSoon() {
        guard watch != nil else { return }
        watchNextAt = Swift.min(watchNextAt, nowMs())
        task?.cancel()
        task = Task { await runWatch() }
    }

    private func runWatch() async {
        while watch != nil && !Task.isCancelled {
            let wait = watchNextAt - nowMs()
            if wait > 0 || watchBusy {
                try? await Task.sleep(nanoseconds: UInt64(Swift.max(wait, 1000)) * 1_000_000)
                continue
            }
            await watchReading()
        }
    }

    /// One check, either a quick one (the normal way) or over the kept link. Only adapter commands either way.
    private func watchReading() async {
        guard watch != nil, !watchBusy else { return }
        watchBusy = true
        defer { watchBusy = false }
        guard let raw = settings.adapterId, let id = UUID(uuidString: raw) else {
            endWatch()
            return
        }
        switch V12Watch.method(keepConnected: settings.v12WatchKeepConnected) {
        case .keptOpen:
            await keptOpenReading(id: id)
            // Switched back to quick checks during this one: let go of the link so the adapter can sleep.
            if watch != nil && !settings.v12WatchKeepConnected { transport.disconnect() }
        case .quick:
            await quickCheck(id: id)
        }
    }

    private func endQuickBackgroundTask() {
        guard quickBackgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(quickBackgroundTask)
        quickBackgroundTask = .invalid
    }

    private func markChecked(_ time: Int64) {
        watchLastAt = time
        V12Store.saveLastCheck(time)
    }

    /// A quick check: connect over Bluetooth, turn echo and spaces off, ask the adapter for its voltage (ATRV),
    /// then disconnect straight away so the adapter can sleep until the next one. ATE0, ATS0 and ATRV are
    /// answered by the adapter itself; nothing reaches the car's network. The whole check gives up after about 15 s.
    private func quickCheck(id: UUID) async {
        let token = UUID()
        quickToken = token
        // Ask iPhone for time to finish, even if the app leaves the screen meanwhile, so it is never paused
        // halfway with the link still open (which would keep the adapter awake). Out of time: let go now.
        endQuickBackgroundTask()
        quickBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "12V check") { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.quickToken == token { self.transport.abandon() }
                self.endQuickBackgroundTask()
            }
        }
        defer { endQuickBackgroundTask() }
        let deadline = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(V12Watch.quickCheckTimeoutMs) * 1_000_000)
            guard let self, !Task.isCancelled, self.quickToken == token else { return }
            // Letting go of the link ends a connect or a command still waiting.
            self.transport.abandon()
        }
        var volts: Double?
        do {
            // Right after the car went to sleep the link from reading it is still open: use it once.
            let alreadyOpen = transport.connectedId == id
            if !alreadyOpen {
                transport.disconnect()
                try await transport.connect(id: id)
            }
            await bus.lock()
            do {
                if !alreadyOpen { try await transport.initialize(Elm.quickCheckCommands) }
                let reply = try await transport.send(Elm.voltageCommand, timeout: 4)
                volts = Elm.adapterVoltage(reply)
                bus.unlock()
            } catch {
                bus.unlock()
                throw error
            }
        } catch {
            // Not reachable this time, or no answer in time: counted below.
        }
        deadline.cancel()
        // The user connected or stopped watching meanwhile: leave the link to them.
        guard quickToken == token, watch != nil else { return }
        quickToken = nil
        // Let go straight away so the adapter can sleep until the next check.
        transport.disconnect()
        guard var w = watch else { return }
        let now = nowMs()
        markChecked(now)
        guard let reading = volts else {
            // Keep trying at the chosen interval, with Bluetooth connect attempts only. Never switches to a kept link.
            let unreachable = w.quickCheckFailed()
            watch = w
            V12Store.saveMissed(inRow: w.missedInRow, total: w.missedTotal)
            v12Missed = w.missedTotal
            state.watchUnreachable = unreachable
            state.stopped = state.watchStatus
            watchNextAt = now + Int64(V12Watch.interval(settings.v12WatchMinutes)) * 60_000
            state.nextWatch = watchNextAt
            return
        }
        if w.missedInRow > 0 {
            w.quickCheckWorked()
            V12Store.saveMissed(inRow: w.missedInRow, total: w.missedTotal)
        }
        watch = w
        state.watchUnreachable = false
        state.stopped = state.watchStatus
        afterWatchReading(reading, method: .quick, id: id, now: now)
    }

    /// A check over the kept link: open it if it dropped (at most once per interval), then ATRV and nothing else.
    /// ATRV is answered by the adapter itself from OBD pin 16; it puts nothing on the car's network.
    private func keptOpenReading(id: UUID) async {
        let minutes = settings.v12WatchMinutes
        let intervalMs = Int64(V12Watch.interval(minutes)) * 60_000
        if transport.connectedId != id {
            guard var w = watch else { return }
            let allowed = w.mayReconnect(now: nowMs(), intervalMinutes: minutes)
            watch = w
            guard allowed else {
                watchNextAt = (w.lastReconnect ?? nowMs()) + intervalMs
                state.nextWatch = watchNextAt
                return
            }
            do {
                transport.disconnect()
                try await transport.connect(id: id)
                // Only how the adapter formats its replies: no reset, no protocol search, nothing to the car.
                await bus.lock()
                do {
                    try await transport.initialize(Elm.watchInitCommands)
                    bus.unlock()
                } catch {
                    bus.unlock()
                    throw error
                }
            } catch {
                // The owner connected or disconnected meanwhile: the link is theirs now.
                guard watch != nil, !Task.isCancelled else { return }
                transport.disconnect()
                watchNextAt = nowMs() + intervalMs
                state.nextWatch = watchNextAt
                return
            }
            guard watch != nil else { return } // the user disconnected meanwhile
            // A new link: its checks count from zero, also after quick checks in between.
            watch?.keptOpenLinkOpened()
        }
        await bus.lock()
        let reply = try? await query(Elm.voltageCommand)
        bus.unlock()
        guard watch != nil else { return }
        let now = nowMs()
        markChecked(now)
        guard let volts = reply.flatMap({ Elm.adapterVoltage($0) }) else {
            if transport.connectedId == id, var w = watch {
                // An adapter that stopped answering isn't held forever: after a few checks in a row with the link
                // still open, let go of it. That counts as the last link try, so the next one waits the usual interval.
                let close = w.keptOpenMissed(now: now)
                watch = w
                if close { transport.disconnect() }
            }
            watchNextAt = now + intervalMs
            state.nextWatch = watchNextAt
            return
        }
        if var w = watch {
            w.keptOpenAnswered()
            watch = w
        }
        afterWatchReading(volts, method: .keptOpen, id: id, now: now)
    }

    /// Saves a reading taken while watching and decides what comes next.
    private func afterWatchReading(_ volts: Double, method: V12Method, id: UUID, now: Int64) {
        guard var w = watch else { return }
        // The adapter answers again: a connect that failed before says nothing any more.
        if state.status == .error {
            state.status = .idle
            state.message = nil
        }
        recordV12(volts, source: V12Source.asleep, mode: .asleep, method: method)
        state.snapshot.aux12v = volts
        state.snapshot.aux12vSource = V12Source.asleep
        let decision = w.afterReading(volts, now: now)
        watch = w
        if decision == .carWoke {
            // At most once every 2 hours, so a 12V that keeps going up and down never keeps the car awake.
            if V12Watch.mayResume(now: now, lastResume: V12Store.loadLastResume()) {
                V12Store.saveLastResume(now)
                resumeAfterWake(id: id)
                return
            }
            w.resumeDeferred()
            watch = w
        }
        watchNextAt = now + w.nextDelayMs(intervalMinutes: settings.v12WatchMinutes)
        state.nextWatch = watchNextAt
    }

    /// The 12V stayed at 13.0 V or more: the car woke up by itself, so read it as usual again.
    /// Not more than once every 2 hours (see V12Watch.mayResume).
    private func resumeAfterWake(id: UUID) {
        endWatch()
        wantConnected = true
        userStopped = false
        // A new connection hours after the last one, not a reconnect after a short drop.
        alerts.resetHealth()
        abrp.newConnection()
        state.status = .connecting
        state.stopped = nil
        updateLocation()
        task = Task { await runSession(id: id, firstAttempt: false) }
    }

    /// A background refresh from iPhone: one check if the interval has passed (a quick check, or the kept link
    /// reopened if it dropped). The check itself only asks the adapter for the 12V. If it shows the car woke up
    /// by itself, reading the car starts again (resumeAfterWake), at most once every 2 hours.
    func handleV12Refresh(_ bgTask: BGTask) {
        let finish = BackgroundFinish(bgTask)
        guard settings.v12Watch, V12Background.active, settings.adapterId != nil else {
            finish.finish(true)
            return
        }
        V12Background.schedule(minutes: settings.v12WatchMinutes)
        // Already reading the car: nothing to do.
        if state.status != .idle && state.status != .error {
            finish.finish(true)
            return
        }
        if watch == nil { beginWatch(carStoppedAnswering: true, at: nowMs() - V12Watch.settleMs, fresh: false) }
        task?.cancel()
        task = nil
        let work = Task {
            for _ in 0..<50 where watchBusy { try? await Task.sleep(nanoseconds: 200_000_000) }
            if watchCheckDue { await watchReading() }
            if watch != nil && task == nil { task = Task { await runWatch() } }
            finish.finish(true)
        }
        bgTask.expirationHandler = {
            work.cancel()
            Task { @MainActor in finish.finish(false) }
        }
    }

    // MARK: Parked drain

    private func trackParked(_ snap: Snapshot) {
        guard let soc = snap.soc else { return }
        if parkedCheckPending {
            // The odometer shows whether the car was driven meanwhile. Until it is in, the saved reading stays as it
            // is; after a minute without one there is nothing to compare with.
            if snap.odometerKm == nil && snap.time - parkedCheckStarted < 60_000 { return }
            parkedCheckPending = false
            if snap.odometerKm == nil {
                latestAnchor = nil
            } else {
                let charging = tracker.mode == .charging || (snap.powerKw ?? 0) > Tracker.chargeStartKw
                let drain = ParkedStore.loadAnchor().flatMap { ParkedDrain.measure($0, snap, charging: charging) }
                if let drain {
                    state.parked = drain
                    drains = Array((drains + [drain]).suffix(ParkedDrain.keep))
                    ParkedStore.saveDrains(drains)
                }
            }
        }
        let anchor = ParkedAnchor(soc: soc, time: snap.time, odometerKm: snap.odometerKm ?? latestAnchor?.odometerKm)
        latestAnchor = anchor
        // Saved once a minute while connected, and again whenever readings stop.
        if snap.time - anchorSavedAt >= 60_000 { saveParkedAnchor() }
    }

    /// Remembers the last reading, so the next connection can measure the drain since.
    func saveParkedAnchor() {
        guard let a = latestAnchor else { return }
        ParkedStore.saveAnchor(a)
        anchorSavedAt = a.time
    }

    /// What must be on disk when iPhone may end the app: the last parked reading and the session in progress.
    func saveProgress() {
        saveParkedAnchor()
        saveOpenSession()
    }

    private func saveOpenSession() {
        // An earlier run's session still waits to be added to the history.
        guard openSessionLoaded else { return }
        let open = tracker.openEntries
        guard openSaved || !open.isEmpty else { return }
        OpenSessionStore.save(open)
        openSaved = !open.isEmpty
        openSavedAt = nowMs()
    }

    private func addHistory(_ entry: HistoryEntry) {
        guard entry.worthSaving else { return }
        history = ChargeCurve.prune(Array((history + [entry]).suffix(HistoryStore.max)))
        saveHistory()
    }

    private func endSessions() {
        // A fault scan still on screen can't be acted on until the next connection has fresh readings.
        changeGuard.reset()
        saveParkedAnchor()
        tracker.flush(nowMs()).forEach(addHistory)
        saveOpenSession()
        state.mode = .parked
        state.currentCharge = nil
        state.currentDrive = nil
        liveActivity.onDisconnected(state, settings: settings, history: history)
        watchLink.onDisconnected(state, settings: settings, history: history)
    }

    func clearHistory() {
        historyLoaded = true // the owner wants it gone, also if it couldn't be read
        history = []
        HistoryStore.save([])
        PrivateFile.removeAside(PrivateFile.url("history.json"))
    }

    /// Deletes everything the app keeps about the car: drives and charges, fault scans (with their VIN), the 12V log
    /// and the parked drain. Settings, the adapter and imported descriptions stay.
    func clearCarData() {
        clearHistory()
        openSessionLoaded = true
        openSaved = false
        OpenSessionStore.clear()
        scansLoaded = true
        pastScans = []
        FaultHistoryStore.save([])
        for name in ["open-session.json", "fault-scans.json"] { PrivateFile.removeAside(PrivateFile.url(name)) }
        if !faults.running && !versions.running && !action.running {
            faults = FaultScan()
            versions = VersionRead()
            action = ActionRun()
        }
        v12Loaded = true
        v12 = []
        v12Ahead = []
        V12Store.save([])
        v12Missed = 0
        V12Store.saveMissed(inRow: 0, total: 0)
        drains = []
        state.parked = nil
        latestAnchor = nil
        ParkedStore.clear()
    }

    func deleteHistory(_ entry: HistoryEntry) {
        history.removeAll { $0 == entry }
        saveHistory()
    }

    private func maybeSendAbrp(_ snap: Snapshot) {
        guard settings.abrpEnabled else {
            if state.abrpStatus != nil { state.abrpStatus = nil }
            return
        }
        let s = settings
        guard abrp.start(now: nowMs(), everyMs: Int64(s.abrpEverySec) * 1000, token: s.abrpToken, key: s.abrpKey) else { return }
        let tlm = Abrp.telemetry(snap, mode: tracker.mode, fast: tracker.currentCharge?.fast == true, settings: s,
                                 location: s.abrpLocation ? location.latest : nil)
        Task {
            let outcome = await Abrp.send(tlm, settings: s)
            abrp.finished(outcome, token: s.abrpToken, key: s.abrpKey)
            // Disconnected, or ABRP turned off, while this was on its way: its result means nothing any more.
            guard state.connected, settings.abrpEnabled else { return }
            state.abrpStatus = outcome.message
        }
    }

    // MARK: Identity and fault codes

    private func readVin() async throws {
        await bus.lock()
        defer { bus.unlock() }
        for ecu in [Ecus.vcu, Ecus.bcm, Ecus.bms] {
            try checkAdapterAnswers()
            guard try await selectEcu(ecu) else { continue }
            if let vin = try await query("22F190").flatMap({ Elm.vin($0) }) {
                if let lastVin, lastVin != vin { forgetLastCar() }
                lastVin = vin
                state.vin = vin
                return
            }
        }
    }

    /// The adapter is in a different car now: nothing read from the last one may be shown as this one's.
    private func forgetLastCar() {
        if !faults.running { faults = FaultScan() }
        if !versions.running { versions = VersionRead() }
        state.snapshot = Snapshot()
        state.lastUpdate = nil
        state.parked = nil
        latestAnchor = nil
    }

    func cancelFaultScan() {
        if faults.running { faults.stopping = true }
    }

    /// Reads stored fault codes from every module. Read-only: nothing is cleared or changed.
    func scanFaults() {
        guard !faults.running, !versions.running, state.connected else { return }
        let before = faults
        faults = FaultScan(running: true)
        Task {
            await bus.lock()
            do {
                _ = try await query("ATST96") // give slow modules ~600 ms to start answering
                var codes: [Dtc] = []
                var modules: [String: String] = [:]
                for (index, ecu) in Ecus.scanList.enumerated() {
                    if faults.stopping { break }
                    try checkAdapterAnswers()
                    faults.progress = index
                    faults.current = ecu.name
                    guard try await selectEcu(ecu) else {
                        modules[ecu.code] = "unreadable"
                        faults.modules = modules
                        continue
                    }
                    var result = DtcReadResult.noAnswer
                    for _ in 1...3 where !faults.stopping {
                        let reply = try await query(Dtcs.readAll, timeout: 6)
                        result = reply.map { Dtcs.parse($0, ecu: ecu) } ?? .garbled
                        var retry = false
                        switch result {
                        case .garbled: retry = true
                        case .ok(_, let complete): retry = !complete
                        case .refused(let nrc): retry = nrc == 0x78
                        case .noAnswer: retry = false
                        }
                        if !retry { break }
                    }
                    switch result {
                    case .ok(let list, let complete):
                        codes += list
                        modules[ecu.code] = complete ? "ok" : "incomplete"
                    case .noAnswer: modules[ecu.code] = "no answer"
                    case .refused: modules[ecu.code] = "refused"
                    case .garbled: modules[ecu.code] = "unreadable"
                    }
                    faults.codes = codes
                    faults.modules = modules
                }
                _ = try await query("ATST20")
                let finished = nowMs()
                let scan = SavedScan(time: finished, vin: state.vin, modules: modules, codes: codes.map { SavedCode($0) })
                if faults.stopping {
                    faults = before
                    faults.error = nil
                } else if scan.answered == 0 {
                    // Nothing was read, so this is no result: "no codes" would look like a healthy car.
                    faults = FaultScan(error: String(localized: "No module answered. Turn the car on and scan again."))
                } else {
                    faults.running = false
                    faults.progress = faults.total
                    faults.current = nil
                    faults.finishedAt = finished
                    saveScan(scan)
                }
            } catch {
                if silentReplies < Self.maxSilentReplies { _ = try? await query("ATST20") }
                if faults.stopping {
                    faults = before
                    faults.error = nil
                } else {
                    faults.running = false
                    faults.error = error.localizedDescription
                }
            }
            bus.unlock()
        }
    }

    /// Compares a finished scan with the last one of the same car, then adds it to the saved history.
    private func saveScan(_ scan: SavedScan) {
        faults.changes = FaultHistory.compare(scan, with: FaultHistory.earlier(for: scan.vin, in: pastScans))
        pastScans = FaultHistory.appending(scan, to: pastScans)
        savePastScans()
    }

    // MARK: Module versions

    /// Reads the software version, software number and part number (F189, F188, F187) of each module
    /// that answered the last scan, or of every module if there was no scan. Read-only.
    func readModuleVersions() {
        guard !versions.running, !faults.running, !action.running, state.connected else { return }
        let answered = Ecus.scanList.filter { faults.modules[$0.code] == "ok" || faults.modules[$0.code] == "incomplete" }
        let targets = answered.isEmpty ? Ecus.scanList : answered
        versions = VersionRead(running: true, total: targets.count)
        Task {
            await bus.lock()
            do {
                _ = try await query("ATST96")
                var list: [ModuleVersion] = []
                for (index, ecu) in targets.enumerated() {
                    try checkAdapterAnswers()
                    versions.progress = index
                    versions.current = ecu.name
                    guard try await selectEcu(ecu) else { continue }
                    var version = ModuleVersion(ecu: ecu.code, name: ecu.name)
                    for did in ModuleIds.all {
                        let answer = try await query(ModuleIds.command(did), timeout: 6)
                        // A module that doesn't answer the first read is skipped, so a silent one costs one timeout, not three.
                        if did == ModuleIds.softwareVersion && (answer == nil || answer?.uppercased().contains("NO DATA") == true) { break }
                        guard let reply = answer else { continue }
                        let text = ModuleIds.text(reply, did: did)
                        switch did {
                        case ModuleIds.softwareVersion: version.softwareVersion = text
                        case ModuleIds.softwareNumber: version.softwareNumber = text
                        default: version.partNumber = text
                        }
                    }
                    if !version.isEmpty {
                        list.append(version)
                        versions.list = list
                    }
                }
                _ = try await query("ATST20")
                versions.progress = versions.total
                versions.finishedAt = nowMs()
                attachVersions(list)
            } catch {
                versions.error = error.localizedDescription
            }
            versions.running = false
            versions.current = nil
            bus.unlock()
        }
    }

    /// Keeps the versions with the latest saved scan so they show up in past scans too.
    private func attachVersions(_ list: [ModuleVersion]) {
        guard !list.isEmpty, let at = faults.finishedAt, let i = pastScans.lastIndex(where: { $0.time == at }) else { return }
        pastScans[i].versions = list
        savePastScans()
    }

    // MARK: Changing things: clear codes, restart modules

    /// Why the car can't take a clear or restart right now, or nil if it can. Used to enable the buttons and
    /// checked again right before anything is sent. Needs fresh readings from this connection: two equal
    /// odometer readings (the newest under 25 s old) and pack power under 1 kW either way (under 6 s old).
    var changeBlockedReason: String? {
        // These hold the bus, so the readings go stale meanwhile: name the real reason first.
        if faults.running { return String(localized: "Wait for the scan to finish.") }
        if versions.running { return String(localized: "Wait for the module versions to finish.") }
        if action.running { return String(localized: "Another action is still running.") }
        if let block = changeGuard.block(connected: state.connected, mode: state.mode, now: nowMs()) { return block.message }
        return nil
    }

    /// Clears stored fault codes on each module, then reads them again to show what stayed.
    func clearCodes(_ ecus: [Ecu]) { runAction(.clear, ecus) }

    /// Restarts one module (soft reset, or hard for the telematics boxes).
    func restartModule(_ ecu: Ecu) { runAction(.restart, [ecu]) }

    func dismissActionResults() {
        if !action.running { action = ActionRun() }
    }

    #if SECURITY_ACCESS
    // MARK: Security access (service 27): seed -> signed key

    func dismissSecurity() {
        if !security.running { security = SecurityState() }
    }

    /// Unlocks UDS SecurityAccess on `ecu` at `level` (1/2/3): requests a seed, has the
    /// access-controlled signing service sign it, and sends the key back. Owner-gated feature; the
    /// private key is computed server-side and never stored in the app. Reuses the same Park/unplugged
    /// guard as clearing codes, since unlocking security precedes privileged operations.
    func unlockSecurity(ecu: Ecu, level: Int) {
        guard !security.running, !action.running, !faults.running, !versions.running else { return }
        let token = SecretStore.get(SecretStore.securityTokenAccount) ?? ""
        let vin = state.vin
        security = SecurityState(running: true, step: String(localized: "Requesting seed…"), ecuCode: ecu.code, level: level)
        Task {
            let outcome = await runSecurity(ecu: ecu, level: level, token: token, vin: vin)
            security.running = false
            security.step = nil
            security.outcome = outcome
        }
    }

    private func runSecurity(ecu: Ecu, level: Int, token: String, vin: String?) async -> SecurityOutcome {
        // Refused here as well as left out of the picker, so no other caller can unlock one.
        guard ecu.canUnlock else {
            return .blocked(reason: String(localized: "Ocean Live never unlocks this module: it is part of the brakes, steering, airbags, drive, battery, driver assistance, keys or gateway."))
        }
        if !state.connected { return .noAnswer }
        if token.isEmpty { return .serverError(code: 0, message: String(localized: "Enter your signing token first.")) }
        guard let vin, !vin.isEmpty else {
            return .serverError(code: 0, message: String(localized: "Connect and read the VIN first."))
        }
        if let reason = changeBlockedReason { return .blocked(reason: reason) }
        let startKm = changeGuard.latestOdometer?.value

        await bus.lock()
        var outcome = SecurityOutcome.noAnswer
        var opened = false
        do {
            outcome = try await seedAndKey(ecu: ecu, level: level, token: token, vin: vin, startKm: startKm, opened: &opened)
        } catch ElmError.invalidCommand {
            // This adapter's link can't take the key in one write.
            outcome = .blocked(reason: ElmError.invalidCommand.localizedDescription)
        } catch {
            // The link dropped before there was an outcome: no answer.
        }
        // Always drop back to the default session and the normal timeout. If that fails, what happened stays the outcome.
        if opened, (try? await selectEcu(ecu)) == true { _ = try? await query(Uds.defaultSession) }
        _ = try? await query("ATST20")
        bus.unlock()
        return outcome
    }

    /// Asks for the seed, has it signed and sends the key. `opened` tells the caller that a session was asked for.
    private func seedAndKey(ecu: Ecu, level: Int, token: String, vin: String, startKm: Double?, opened: inout Bool) async throws -> SecurityOutcome {
        if !state.connected { return .noAnswer }
        // This holds the bus, so the poll can't see the car start moving or charging: read that now.
        if let block = try await safetyCheck(startKm: startKm) { return .blocked(reason: block.message) }
        guard try await selectEcu(ecu) else { return .noAnswer }
        // The key is 27 02 + 64 bytes = a 65-byte message. ELM327/vLinker adapters refuse to
        // send messages longer than 7 bytes unless "Allow Long" is on, and reply "?" otherwise.
        _ = try await query("ATAL")
        // Enter the extended session, and give the adapter a long response window + keep the
        // session alive: the seed and (especially) the key-verify can be slower than a PID read.
        // (Many modules do SecurityAccess in the default session, so a 10 03 refusal is harmless.)
        opened = true
        let sessionReply = try await query(Uds.extendedSession, timeout: 6)
        _ = try await query("ATSTFF")        // ELM response timeout to its max (~1 s)
        _ = try await query("3E00", timeout: 4) // TesterPresent, keep the session open
        let reqSub = 2 * level - 1
        let keySub = 2 * level
        let seedReply = try await query(String(format: "27%02X", reqSub), timeout: 10)
        guard let seed = Uds.seed(seedReply, sub: reqSub) else {
            if case .refused(let nrc) = Uds.result(seedReply, service: 0x27) { return .refused(nrc: nrc) }
            return .moduleSilent(
                step: "seed (27 \(String(format: "%02X", reqSub)))",
                detail: "reply: \(rawReply(seedReply)); 10 03: \(rawReply(sessionReply))")
        }
        if seed.allSatisfy({ $0 == 0 }) { return .alreadyUnlocked }

        security.step = String(localized: "Signing…")
        let seedHex = seed.map { String(format: "%02x", $0) }.joined()
        switch await SeedKeySigner.sign(ecu: ecu.code, level: level, seedHex: seedHex, vin: vin, token: token) {
        case .error(let code, let message): return .serverError(code: code, message: message)
        case .network: return .network
        case .ok(let keyHex):
            security.step = String(localized: "Sending key…")
            // Signing took a moment, so make sure once more that the car is still standing and not charging.
            _ = try await query("ATST20")
            if let block = try await safetyCheck(startKm: startKm) { return .blocked(reason: block.message) }
            guard try await selectEcu(ecu) else { return .noAnswer }
            _ = try await query("ATSTFF")
            // Nudge the session, then send the (multi-frame) key with a long window.
            _ = try await query("3E00", timeout: 4)
            let keyReply = try await query(String(format: "27%02X", keySub) + keyHex, timeout: 12)
            switch Uds.result(keyReply, service: 0x27) {
            case .done: return .unlocked
            case .refused(let nrc): return .refused(nrc: nrc)
            default:
                return .moduleSilent(
                    step: "key (27 \(String(format: "%02X", keySub)))",
                    detail: "key: \(rawReply(keyReply)); seed: \(rawReply(seedReply)); 10 03: \(rawReply(sessionReply))")
            }
        }
    }

    /// A raw adapter reply trimmed for display, or "NO DATA" when the adapter gave nothing.
    private func rawReply(_ s: String?) -> String {
        let t = (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? "NO DATA" : t
    }
    #endif

    private func runAction(_ kind: CarAction, _ requested: [Ecu]) {
        // Safety-critical modules are never restarted, even if asked.
        let ecus = kind == .restart ? requested.filter(\.canRestart) : requested
        guard !ecus.isEmpty, !action.running else { return }
        if let reason = changeBlockedReason {
            // Conditions changed since the button was shown: say why nothing was sent.
            action = ActionRun(action: kind, total: ecus.count, stopReason: reason)
            return
        }
        let startKm = changeGuard.latestOdometer?.value
        action = ActionRun(running: true, action: kind, total: ecus.count)
        Task {
            var outcomes: [ActionOutcome] = []
            var stop: ChangeGuard.Block?
            await bus.lock()
            do {
                _ = try await query("ATST96")
                for (index, ecu) in ecus.enumerated() {
                    // Stop if the car starts moving or charging part way through.
                    if state.mode != .parked {
                        stop = state.mode == .charging ? .charging : .moving
                        break
                    }
                    // The action holds the bus, so the poll can't see a change: read power and odometer now.
                    if let block = try await safetyCheck(startKm: startKm) {
                        stop = block
                        break
                    }
                    action.current = ecu.name
                    action.done = index
                    guard try await selectEcu(ecu) else {
                        // The adapter didn't confirm which module it talks to: send nothing.
                        outcomes.append(ActionOutcome(ecu: ecu, action: kind, result: .noAnswer, remaining: nil))
                        action.outcomes = outcomes
                        continue
                    }
                    _ = try await query(Uds.extendedSession) // some modules refuse this and still accept the request
                    let result: UdsResult
                    switch kind {
                    case .clear:
                        // Pause code logging so codes don't reappear mid-clear. Optional: a refusal changes nothing.
                        _ = try await query(Uds.dtcSettingOff)
                        do {
                            result = try await request(Uds.clearAll, service: 0x14)
                        } catch {
                            _ = try? await query(Uds.dtcSettingOn)
                            throw error
                        }
                        _ = try await query(Uds.dtcSettingOn) // leaving the extended session also turns it back on
                    case .restart:
                        if !ecu.canRestart {
                            result = .refused(nrc: 0x12)
                        } else {
                            result = try await request(ecu.hardRestart ? Uds.hardReset : Uds.softReset, service: 0x11)
                        }
                    }
                    if kind == .restart && result == .done {
                        try await Task.sleep(nanoseconds: 3_000_000_000) // let it boot
                    } else {
                        _ = try await query(Uds.defaultSession)
                    }
                    let remaining = try await recheck(ecu)
                    outcomes.append(ActionOutcome(ecu: ecu, action: kind, result: result, remaining: remaining))
                    action.outcomes = outcomes
                }
                _ = try await query("ATST20")
            } catch {
                // The connection dropped; the outcomes so far stay on screen. Say so if a module was left
                // unfinished, or the card would vanish with no word on whether it acted.
                if stop == nil && outcomes.count < ecus.count { stop = .noAnswer }
            }
            bus.unlock()
            if let stop {
                let done = outcomes.count, total = ecus.count
                action.stopReason = String(localized: "Stopped after \(done) of \(total) modules: \(stop.message)")
            }
            action.running = false
            action.current = nil
            action.done = action.total
        }
    }

    /// Reads pack power and the odometer right now, between modules of an action, and says why to stop, if it should.
    /// Only readings the poll takes anyway. Compares the odometer with the one when the action started.
    private func safetyCheck(startKm: Double?) async throws -> ChangeGuard.Block? {
        let volts = try await read(Pids.packV).1
        let amps = try await read(Pids.packA).1
        let km = try await read(Pids.odometer).1
        var kw: Double?
        if let volts, let amps { kw = volts * amps / 1000 }
        let now = nowMs()
        if let kw { changeGuard.addPower(kw, at: now) }
        if let km { changeGuard.addOdometer(km, at: now) }
        return ChangeGuard.midAction(powerKw: kw, odometerKm: km, startKm: startKm)
    }

    private func request(_ command: String, service: Int) async throws -> UdsResult {
        var reply = try await query(command, timeout: 8)
        // The adapter normally waits through "busy" replies itself; if it didn't, give the module a moment
        // and ask again. Only for clearing: asking twice to restart would restart the module twice.
        if service == 0x14 && Uds.pending(reply, service: service) {
            try await Task.sleep(nanoseconds: 1_500_000_000)
            reply = try await query(command, timeout: 8)
        }
        return Uds.result(reply, service: service)
    }

    /// Reads the module's codes again and updates the scan results. Returns the count, or nil if there was no full
    /// answer: half a list must not make codes that are still there look cleared.
    private func recheck(_ ecu: Ecu) async throws -> Int? {
        for _ in 1...2 {
            guard let reply = try await query(Dtcs.readAll, timeout: 6),
                  case .ok(let codes, let complete) = Dtcs.parse(reply, ecu: ecu) else { return nil }
            guard complete else { continue }
            if faults.finishedAt != nil {
                faults.codes = faults.codes.filter { $0.ecu != ecu } + codes
            }
            return codes.count
        }
        return nil
    }

    // MARK: Imported fault-code descriptions

    private var descriptionsFile: URL { PrivateFile.url("dtc-descriptions.json") }

    /// A list of every code with causes and repair steps is a few MB; anything much bigger isn't one.
    static let maxImportBytes = 10_000_000

    /// Reads the saved list off the main thread: cleaning up thousands of descriptions takes a while.
    private func loadDescriptions() {
        guard !descriptionsLoaded, !descriptionsLoading else { return }
        descriptionsLoading = true
        let file = descriptionsFile
        Task {
            let saved = await Task.detached(priority: .userInitiated) { () -> [String: DtcDetail]? in
                switch PrivateFile.read(file) {
                case .missing: return [:]
                case .unreadable: return nil
                case .data(let data): return DtcCatalog.parseImport(String(decoding: data, as: UTF8.self))
                }
            }.value
            descriptionsLoading = false
            // Nil: not readable yet. Loaded: cleared meanwhile.
            guard let saved, !descriptionsLoaded else { return }
            descriptionsLoaded = true
            if !saved.isEmpty { showImported(saved) }
        }
    }

    private func showImported(_ map: [String: DtcDetail]) {
        DtcCatalog.shared.setImported(map)
        importedCount = DtcCatalog.shared.importedCount
        objectWillChange.send() // refresh descriptions on screen
    }

    /// Adds descriptions from a CSV or JSON file to the saved list. Returns how many were read, or nil if none (also
    /// for a file far too big to be a description list, or when the saved list can't be read to add them to).
    func importDescriptions(from url: URL) async -> Int? {
        loadDescriptions()
        while descriptionsLoading { try? await Task.sleep(nanoseconds: 100_000_000) }
        guard descriptionsLoaded else { return nil }
        let existing = DtcCatalog.shared.importedMap
        let file = descriptionsFile
        let limit = Self.maxImportBytes
        let result = await Task.detached(priority: .userInitiated) { () -> (count: Int, all: [String: DtcDetail])? in
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= limit,
                  let data = try? Data(contentsOf: url) else { return nil }
            let parsed = DtcCatalog.parseImport(String(decoding: data, as: UTF8.self))
            guard !parsed.isEmpty else { return nil }
            let merged = DtcCatalog.mergeAll(existing, parsed)
            try? DtcCatalog.toJson(merged).write(to: file, atomically: true, encoding: .utf8)
            return (parsed.count, merged)
        }.value
        guard let result else { return nil }
        showImported(result.all)
        return result.count
    }

    func clearImportedDescriptions() {
        descriptionsLoaded = true
        try? FileManager.default.removeItem(at: descriptionsFile)
        DtcCatalog.shared.setImported([:])
        importedCount = 0
        objectWillChange.send()
    }

    private static func looksLikeObd(_ name: String) -> Bool {
        let n = name.lowercased()
        return ["obd", "elm", "vlink", "vgate", "obdlink", "konnwei", "veepeak", "carista"].contains { n.contains($0) }
    }
}

/// Reasons the app stops reading on its own so the car can sleep.
enum CarError: LocalizedError {
    case asleep, parkedIdle

    var message: String {
        switch self {
        case .asleep: return SleepPolicy.asleepMessage
        case .parkedIdle: return SleepPolicy.parkedIdleMessage
        }
    }

    var errorDescription: String? { message }
}
