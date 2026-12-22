package com.justicemw.oceanlive.car

import androidx.annotation.StringRes
import com.justicemw.oceanlive.R
import com.justicemw.oceanlive.obd.displayName
import com.justicemw.oceanlive.strings
import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.location.LocationManagerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.justicemw.oceanlive.BuildConfig
import com.justicemw.oceanlive.OceanService
import com.justicemw.oceanlive.OceanWidget
import com.justicemw.oceanlive.WatchAlarm
import com.justicemw.oceanlive.WatchLink
import com.justicemw.oceanlive.bluetoothPermissions
import com.justicemw.oceanlive.obd.Did
import com.justicemw.oceanlive.obd.Dtc
import com.justicemw.oceanlive.obd.DtcCatalog
import com.justicemw.oceanlive.obd.DtcDetail
import com.justicemw.oceanlive.obd.DtcReadResult
import com.justicemw.oceanlive.obd.Dtcs
import com.justicemw.oceanlive.obd.Ecu
import com.justicemw.oceanlive.obd.Ecus
import com.justicemw.oceanlive.obd.Elm
import com.justicemw.oceanlive.obd.ElmTransport
import com.justicemw.oceanlive.obd.FoundAdapter
import com.justicemw.oceanlive.obd.Ident
import com.justicemw.oceanlive.obd.ModuleVersion
import com.justicemw.oceanlive.obd.NotObdAdapter
import com.justicemw.oceanlive.obd.Pids
import com.justicemw.oceanlive.obd.Uds
import com.justicemw.oceanlive.obd.UdsResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull

data class CarState(
    val status: Status = Status.Idle,
    val message: String? = null,
    val adapterName: String? = null,
    val snapshot: Snapshot = Snapshot(),
    val mode: Mode = Mode.Parked,
    val currentCharge: HistoryEntry? = null,
    val currentDrive: HistoryEntry? = null,
    val vin: String? = null,
    val abrpStatus: String? = null,
    val lastUpdate: Long? = null,
    /** True when the app stopped on its own so the car can sleep; [message] says why. */
    val resting: Boolean = false,
    /** While watching the 12V with the car asleep: when the adapter last answered ATRV. */
    val watchedAt: Long? = null,
    /** While watching: quick checks couldn't reach the adapter twice or more in a row. */
    val watchUnreachable: Boolean = false,
    /** While watching: when the next 12V check is due, or null while a check is running. */
    val nextCheckAt: Long? = null,
    /**
     * While watching: the car woke up but reading didn't start again by itself (it already did
     * less than 2 hours ago), or the adapter dropped while the car was awake, so the user knows
     * to connect by hand. Cleared once it sleeps again.
     */
    val watchAwake: Boolean = false,
    /**
     * After the saved adapter couldn't be reached: an adapter with the same name seen nearby at a
     * new Bluetooth address (a vLinker MC+ gets a new one each time it is plugged in). Only offered;
     * the app never switches to it by itself, as it could be another Ocean's adapter.
     */
    val movedAdapter: FoundAdapter? = null,
) {
    val connected: Boolean get() = status == Status.Live

    /** What to show while watching the 12V with the car asleep. */
    @get:StringRes
    val watchStatus: Int get() = when {
        watchUnreachable -> R.string.v12_watch_unreachable
        watchAwake -> R.string.v12_watch_awake
        else -> R.string.v12_watch_status
    }
}

data class FaultScan(
    val running: Boolean = false,
    val progress: Int = 0,
    val total: Int = Ecus.scanList.size,
    val current: String? = null,
    val codes: List<Dtc> = emptyList(),
    /** Module code to what happened: "ok", "no answer", "incomplete", ... */
    val modules: Map<String, String> = emptyMap(),
    val finishedAt: Long? = null,
    val error: String? = null,
    /** New and cleared codes compared with the scan before this one. */
    val diff: ScanDiff = ScanDiff(),
) {
    /**
     * The modules worth asking for their versions: those that answered the bus in this scan (a refusal
     * or an unreadable list counts), or every module when there was no finished scan or none answered.
     */
    val modulesHeard: List<Ecu> get() =
        (if (finishedAt == null) emptyList() else Ecus.scanList.filter { (modules[it.code] ?: "no answer") != "no answer" })
            .ifEmpty { Ecus.scanList }
}

data class VersionRun(
    val running: Boolean = false,
    val progress: Int = 0,
    val total: Int = 0,
    val current: String? = null,
    val versions: List<ModuleVersion> = emptyList(),
    val finishedAt: Long? = null,
)

enum class CarAction(@StringRes val label: Int) { Clear(R.string.clear_codes), Restart(R.string.restart) }

data class ActionOutcome(
    val ecu: Ecu,
    val action: CarAction,
    val result: UdsResult,
    /** Codes the module still reports after the action, or null if the re-check got no answer. */
    val remaining: Int?,
)

data class ActionRun(
    val running: Boolean = false,
    val action: CarAction? = null,
    val current: String? = null,
    val done: Int = 0,
    val total: Int = 0,
    val outcomes: List<ActionOutcome> = emptyList(),
    /** Why the run stopped before every module was done, or null if it wasn't stopped by a check. */
    val stoppedBy: ChangeBlock? = null,
)

/**
 * The one connection to the car, shared by the phone UI, the background
 * service, the widget and Android Auto.
 */
@SuppressLint("StaticFieldLeak") // holds the application context only
object Car {
    private lateinit var app: Context
    private lateinit var transport: ElmTransport
    private lateinit var store: HistoryStore
    private lateinit var alerts: Alerts
    private lateinit var faultStore: FaultHistoryStore
    private lateinit var v12Store: V12Store
    private lateinit var watch: WatchLink
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val bus = Mutex()
    private var job: Job? = null
    private var wantConnected = false
    private var selectedEcu: Ecu? = null
    private val tracker = Tracker()
    /** Odometer and power readings from this connection, checked before clearing codes or restarting a module. */
    private val evidence = ChangeEvidence()
    private val abrpPacer = AbrpPacer()
    private var lastWidget = 0L
    private var parkedMark: ParkedMark? = null
    private var lastMarkSave = 0L
    private val idleTimer = IdleTimer()
    private val reconnects = ReconnectBudget()
    /**
     * Nothing read yet since the user connected or the car woke up. Values from before may be hours old
     * or another car's, so they don't carry over; a reconnect after a short drop keeps them.
     */
    private var newSession = true
    /** The VIN read last, to notice when the app is connected to another car. */
    private var lastVin: String? = null
    /** Commands in a row the adapter gave no reply to at all, not even "NO DATA". */
    private var silentCommands = 0
    /** An app screen is showing (any activity started). */
    private var inForeground = false
    /** An Android Auto screen is connected. */
    private var carScreen = false
    /** The user tapped Disconnect; don't auto-connect again until they connect by hand. */
    private var userStopped = false

    /** One lane for the history and fault scan files, so saves never overlap or finish out of order. */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private val historyIo = Dispatchers.IO.limitedParallelism(1)

    // 12V history and watching the 12V while the car sleeps.
    private val v12Recorder = V12Recorder()
    private var v12Loaded = false
    private val pending12v = mutableListOf<V12Sample>()
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private val v12Io = Dispatchers.IO.limitedParallelism(1)
    private val wakeDetector = WakeDetector()
    private val lowAlarm = LowVoltAlarm()
    /** Asks watch mode for a reading now (the app opened); never more than once a minute. */
    private val watchPoke = Channel<Unit>(Channel.CONFLATED)
    /** A watch setting changed: the next poke ends the wait whatever the spacing. */
    private var watchForce = false
    private var lastWatchRead = 0L
    /** When watch mode last went back to full reading because the car woke up, or null if it hasn't. */
    private var lastAutoResume: Long? = null
    /** Watching carried on with no app screen open, so Android started the service without the phone's location. */
    private var resumedUnseen = false

    private val _state = MutableStateFlow(CarState())
    val state: StateFlow<CarState> = _state.asStateFlow()
    private val _found = MutableStateFlow<List<FoundAdapter>>(emptyList())
    val found: StateFlow<List<FoundAdapter>> = _found.asStateFlow()
    private val _history = MutableStateFlow<List<HistoryEntry>>(emptyList())
    val history: StateFlow<List<HistoryEntry>> = _history.asStateFlow()
    private val _settings = MutableStateFlow(Settings())
    val settings: StateFlow<Settings> = _settings.asStateFlow()
    private val _faults = MutableStateFlow(FaultScan())
    val faults: StateFlow<FaultScan> = _faults.asStateFlow()
    private val _action = MutableStateFlow(ActionRun())
    val action: StateFlow<ActionRun> = _action.asStateFlow()
    private val _pastScans = MutableStateFlow<List<SavedScan>>(emptyList())
    /** Finished fault scans, oldest first (the latest [FaultHistory.MAX]). */
    val pastScans: StateFlow<List<SavedScan>> = _pastScans.asStateFlow()
    private val _versions = MutableStateFlow(VersionRun())
    val versions: StateFlow<VersionRun> = _versions.asStateFlow()
    private val _security = MutableStateFlow(SecurityState())
    /** Live state of a Security Access (UDS 0x27) unlock attempt. */
    val security: StateFlow<SecurityState> = _security.asStateFlow()
    private val _parked = MutableStateFlow<List<ParkedDrain>>(emptyList())
    /** Recent periods the car sat parked while the app wasn't connected, oldest first. */
    val parked: StateFlow<List<ParkedDrain>> = _parked.asStateFlow()
    private val _v12 = MutableStateFlow<List<V12Sample>>(emptyList())
    /** 12V readings of the last 90 days, oldest first. */
    val v12: StateFlow<List<V12Sample>> = _v12.asStateFlow()
    private val _v12Misses = MutableStateFlow<List<Long>>(emptyList())
    /** Times of quick 12V checks that couldn't reach the adapter, last 14 days. */
    val v12Misses: StateFlow<List<Long>> = _v12Misses.asStateFlow()

    /** Latest phone location, fed by the service when ABRP location sharing is on. */
    @Volatile var location: Location? = null

    val bluetoothOn: Boolean get() = transport.bluetoothOn

    fun init(context: Context) {
        if (::app.isInitialized) return
        app = context.applicationContext
        transport = ElmTransport(app)
        store = HistoryStore(app)
        alerts = Alerts(app)
        faultStore = FaultHistoryStore(app)
        v12Store = V12Store(app)
        val prefs = Settings.prefs(app)
        _settings.value = Settings.load(prefs)
        parkedMark = ParkedDrains.decodeMark(prefs.getString(PARKED_MARK, null))
        _parked.value = ParkedDrains.decode(prefs.getString(PARKED_HISTORY, null))
        _v12Misses.value = V12Watch.decodeMisses(prefs.getString(V12_MISSES, null))
        lastAutoResume = V12Watch.savedResume(prefs.getLong(LAST_AUTO_RESUME, 0L), System.currentTimeMillis())
        _state.update { it.copy(adapterName = _settings.value.adapterName) }
        scope.launch(Dispatchers.IO) {
            _history.value = store.load()
            OceanWidget.updateAll(app) // its range uses the consumption learned from these
            _pastScans.value = faultStore.load()
            loadDescriptions()
        }
        scope.launch {
            val loaded = withContext(Dispatchers.IO) { v12Store.load() }
            _v12.value = loaded
            v12Recorder.load(loaded)
            v12Loaded = true
            // Readings taken while the file was loading.
            val waiting = pending12v.toList()
            pending12v.clear()
            waiting.forEach { record12v(it.time, it.volts, it.source, it.mode, it.method) }
        }
        transport.onDisconnected = { scope.launch { onLost(app.getString(R.string.msg_adapter_disconnected)) } }
        // Mirror what the phone already has to a paired watch. Only follows the state; never connects or reads.
        watch = WatchLink(app)
        scope.launch { combine(_state, _settings) { state, s -> WatchSync.reading(state, s, _history.value) }.collect { watch.update(it) } }
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                inForeground = true
                if (resumedUnseen) {
                    resumedUnseen = false
                    if (wantConnected) OceanService.appOpened(app)
                }
                if (_state.value.status == Status.Watching) watchPoke.trySend(Unit) else {
                    autoConnect()
                    resumeWatch() // when auto-connect is off; does nothing once connecting
                }
            }

            override fun onStop(owner: LifecycleOwner) {
                inForeground = false
                // Nobody is looking at the list, and searching uses a lot of battery.
                if (_state.value.status == Status.Scanning) endSearch()
            }
        })
    }

    /** Android Auto tells the car when its screen comes and goes; opening it counts as wanting live data. */
    fun setCarScreenConnected(connected: Boolean) {
        carScreen = connected
        if (connected && _state.value.status == Status.Watching) watchPoke.trySend(Unit)
        else if (connected) autoConnect()
    }

    /**
     * Connects to the saved adapter when the user opens the app or Android Auto, if
     * auto-connect is on. Never called on a timer, so the app can't wake a sleeping car.
     * (The only other way reading starts without a tap is watch mode seeing the car wake
     * up by itself, at most once every [V12Watch.AUTO_RESUME_MIN_MS].)
     */
    fun autoConnect() {
        val s = _settings.value
        val status = _state.value.status
        if (!s.autoStart || s.adapterAddress == null || userStopped || (status != Status.Idle && status != Status.Error)) return
        if (!transport.bluetoothOn) return
        val granted = bluetoothPermissions().filter { it != Manifest.permission.POST_NOTIFICATIONS }
            .all { ContextCompat.checkSelfPermission(app, it) == PackageManager.PERMISSION_GRANTED }
        if (granted) connectSaved()
    }

    /** The last charge reading, kept across restarts, or null if there has never been one. */
    val lastMark: ParkedMark? get() = parkedMark

    /**
     * Carries on watching the 12V when the app was closed while it watched (an app update, or Android needed
     * the memory). Goes straight to watching, so only the adapter is asked and the car isn't woken. False
     * when it wasn't watching or can't now.
     */
    fun resumeWatch(): Boolean {
        val s = _settings.value
        if (!Settings.prefs(app).getBoolean(WATCHING, false) || !V12Watch.shouldWatch(s.watch12v, userStopped)) return false
        if (s.adapterAddress == null || _state.value.status != Status.Idle) return false
        val allowed = bluetoothPermissions().all {
            it == Manifest.permission.POST_NOTIFICATIONS || ContextCompat.checkSelfPermission(app, it) == PackageManager.PERMISSION_GRANTED
        }
        if (!allowed) return false
        wantConnected = true
        resumedUnseen = !inForeground
        OceanService.start(app)
        job = scope.launch { runSession(s.adapterAddress, firstAttempt = false, savedAdapter = true, watchFirst = true) }
        return true
    }

    /** Watching was cut off and can't carry on by itself: tells the owner, who only has to open the app. */
    fun reportWatchCutOff() {
        val cutOff = Settings.prefs(app).getBoolean(WATCHING, false) && _state.value.status == Status.Idle
        if (cutOff && _settings.value.watch12v) alerts.watchStopped()
    }

    fun updateSettings(change: (Settings) -> Settings) {
        val prev = _settings.value
        val next = change(prev)
        _settings.value = next
        next.save(Settings.prefs(app))
        if (prev.watch12v && !next.watch12v && _state.value.status == Status.Watching) {
            // Watching switched off: let go of the adapter like any other stop.
            stopJob()
            transport.disconnect()
            rest(app.getString(SleepPolicy.ASLEEP_MESSAGE))
        } else if ((next.watchEveryMin != prev.watchEveryMin || next.watchKeepConnected != prev.watchKeepConnected) &&
            _state.value.status == Status.Watching
        ) {
            watchForce = true
            watchPoke.trySend(Unit)
        }
    }

    // ── Connection ──────────────────────────────────────────────

    fun scan() {
        stopJob()
        transport.disconnect()
        if (wantConnected) {
            // Scanning ends any session: save the parked-drain mark and drop the service like a disconnect.
            wantConnected = false
            endSessions()
            OceanService.stop(app)
        }
        _found.value = emptyList()
        if (Build.VERSION.SDK_INT <= 30 && !locationOn()) {
            // Android 11 and older find nothing over Bluetooth with Location off, so the list would stay empty.
            // The user chose to search: coming back from Settings mustn't auto-connect to the saved adapter.
            userStopped = true
            _state.update { it.copy(status = Status.Error, message = app.getString(R.string.scan_location_off), resting = false, movedAdapter = null) }
            return
        }
        _state.update { it.copy(status = Status.Scanning, message = null, resting = false, movedAdapter = null) }
        transport.startScan(
            onFound = { adapter ->
                scope.launch {
                    val list = _found.value.filterNot { it.address == adapter.address } + adapter
                    _found.value = list.sortedWith(compareByDescending<FoundAdapter> { looksLikeObd(it.name) }.thenByDescending { it.rssi })
                }
            },
            onFailed = { code ->
                scope.launch {
                    if (_state.value.status == Status.Scanning) {
                        // As with Location off: the next app open shouldn't connect instead of searching.
                        userStopped = true
                        // "Turn Bluetooth off and on" is no help when it's off.
                        val text = if (transport.bluetoothOn) app.getString(R.string.scan_failed, code) else app.getString(R.string.elm_no_bluetooth)
                        _state.update { it.copy(status = Status.Error, message = text) }
                    }
                }
            },
        )
        job = scope.launch {
            delay(SCAN_MS)
            endSearch()
        }
    }

    /** The search ran long enough, or the app was left: stops it and says so. */
    private fun endSearch() {
        stopJob()
        if (_state.value.status != Status.Scanning) return
        // As with Location off: the next app open shouldn't connect instead of searching.
        userStopped = true
        _state.update { it.copy(status = Status.Error, message = app.getString(R.string.scan_ended)) }
    }

    fun cancelScan() {
        stopJob()
        _state.update { it.copy(status = Status.Idle) }
    }

    /** Connects to an adapter the user picked from the list. */
    fun connect(address: String, name: String) = startSession(address, name, saved = false)

    /**
     * Connects to the saved adapter: on a tap, or when the app or Android Auto opens with
     * auto-connect on. If it can't be reached, looks once for it at a new Bluetooth address.
     */
    fun connectSaved() {
        val s = _settings.value
        if (s.adapterAddress != null) startSession(s.adapterAddress, s.adapterName ?: app.getString(R.string.adapter_name_fallback), saved = true)
    }

    /** "Use it": the saved adapter turned up at a new address. Saves the new address, as picking it from the list does. */
    fun useMovedAdapter() {
        val moved = _state.value.movedAdapter ?: return
        connect(moved.address, _settings.value.adapterName ?: moved.name)
    }

    /** "Not now": the new-address prompt goes away until the next failed connect to the saved adapter. */
    fun dismissMovedAdapter() {
        if (_state.value.movedAdapter == null) return
        if (_state.value.status == Status.Error) stopJob()
        _state.update { it.copy(movedAdapter = null) }
    }

    private fun startSession(address: String, name: String, saved: Boolean) {
        // Watching was cut off (see [resumeWatch]) and not carried on yet: it does if the car can't be reached now.
        val watchCutOff = saved && _state.value.status != Status.Watching && _settings.value.watch12v &&
            Settings.prefs(app).getBoolean(WATCHING, false)
        stopJob()
        endSessions()
        wantConnected = true
        userStopped = false
        newSession = true
        reconnects.reset()
        abrpPacer.reset()
        idleTimer.reset()
        // Watch mode may still hold the adapter; a different adapter needs a fresh link.
        if (address != _settings.value.adapterAddress) transport.disconnect()
        updateSettings { it.copy(adapterAddress = address, adapterName = name) }
        if (!transport.bluetoothOn) {
            // Checked before the service starts: there is nothing for it to do.
            wantConnected = false
            _state.update { it.copy(status = Status.Error, message = app.getString(R.string.elm_no_bluetooth), resting = false, adapterName = name, movedAdapter = null) }
            OceanService.stop(app)
            return
        }
        // Reading the car now, not watching. Not cleared when Bluetooth was off: watching that was cut off can still carry on.
        Settings.prefs(app).edit { putBoolean(WATCHING, false) }
        _state.update { it.copy(status = Status.Connecting, message = null, resting = false, adapterName = name, movedAdapter = null) }
        OceanService.start(app)
        job = scope.launch { runSession(address, firstAttempt = true, savedAdapter = saved, watchCutOff = watchCutOff) }
    }

    fun disconnect() {
        wantConnected = false
        userStopped = true
        stopJob()
        transport.disconnect()
        endSessions()
        _state.update { it.copy(status = Status.Idle, message = null, resting = false, abrpStatus = null, watchedAt = null, watchUnreachable = false, nextCheckAt = null, watchAwake = false, movedAdapter = null) }
        OceanService.stop(app)
        refreshWidget(force = true)
    }

    fun forgetAdapter() {
        disconnect()
        updateSettings { it.copy(adapterAddress = null, adapterName = null) }
        _state.update { it.copy(adapterName = null, vin = null) }
    }

    private fun stopJob() {
        job?.cancel()
        job = null
        transport.stopScan()
    }

    private suspend fun runSession(
        address: String, firstAttempt: Boolean, savedAdapter: Boolean, watchFirst: Boolean = false, watchCutOff: Boolean = false,
    ) {
        var first = firstAttempt
        var toWatch = watchFirst
        while (wantConnected) {
            // The Bluetooth link was ready; a failure after this is the adapter not answering.
            var linkUp = false
            // Watching carries on after the app was closed in the middle of it.
            var carriesOn = false
            try {
                if (toWatch) {
                    toWatch = false
                    carriesOn = true
                    throw StopReading(app.getString(SleepPolicy.ASLEEP_MESSAGE))
                }
                // Still connected after watch mode, when the car woke up by itself.
                if (!transport.connected) {
                    // With Bluetooth off a first try would only time out. Reconnects keep waiting for it.
                    if (first && !transport.bluetoothOn) error(app.getString(R.string.elm_no_bluetooth))
                    transport.connect(address)
                }
                linkUp = true
                bus.withLock {
                    transport.initialize()
                    selectedEcu = null
                    silentCommands = 0
                }
                // A new connection: clearing or restarting waits for fresh readings from this one.
                evidence.reset()
                v12Recorder.startSession()
                if (!newSession && PollPolicy.gapTooLong(_state.value.lastUpdate, System.currentTimeMillis())) {
                    // Too long ago (the phone may have slept between tries): the old values don't carry over either.
                    endSessions()
                    newSession = true
                }
                if (newSession) {
                    alerts.resetHealth()
                    // The adapter may be in another car now.
                    _state.update { it.copy(vin = null) }
                }
                first = false
                _state.update { it.copy(status = Status.Live, message = null) }
                readVin()
                poll()
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException && e !is TimeoutCancellationException) throw e
                if (!wantConnected) return
                if (first && watchCutOff) {
                    // Out of reach (the owner opened the app away from the car): back to watching, as if it hadn't been closed.
                    transport.disconnect()
                    first = false
                    toWatch = true
                    continue
                }
                // The adapter dropped while the car was answering: a few short tries, then give up.
                val dropped = !first && e !is StopReading
                val wait = if (dropped) reconnects.next() else null
                val gaveUp = dropped && wait == null
                if ((e is StopReading || gaveUp) && V12Watch.shouldWatch(_settings.value.watch12v, userStopped)) {
                    // Stop talking to the car and only ask the adapter for the 12V now and then.
                    if (gaveUp) transport.disconnect()
                    endSessions()
                    val prefs = Settings.prefs(app)
                    // Also when the app was closed since: the car may be awake again before it is ever seen asleep.
                    val lostAwake = gaveUp || (carriesOn && prefs.getBoolean(WATCH_LOST_AWAKE, false))
                    // Kept on disk while watching, so [resumeWatch] knows when the app was closed in the middle of it.
                    val woke = try {
                        prefs.edit { putBoolean(WATCHING, true).putBoolean(WATCH_LOST_AWAKE, lostAwake) }
                        watch12v(address, carAwake = lostAwake)
                    } finally {
                        prefs.edit { putBoolean(WATCHING, false) }
                    }
                    if (!woke) {
                        if (wantConnected) {
                            transport.disconnect()
                            rest((e as? StopReading)?.message ?: app.getString(SleepPolicy.ASLEEP_MESSAGE))
                        }
                        return
                    }
                    // The car woke up by itself: read it again as normal.
                    first = false
                    newSession = true
                    reconnects.reset()
                    idleTimer.reset()
                    _state.update {
                        it.copy(status = Status.Connecting, message = app.getString(R.string.msg_car_woke), watchedAt = null, watchUnreachable = false, nextCheckAt = null)
                    }
                    continue
                }
                // Release the adapter straight away.
                transport.disconnect()
                if (wait != null) {
                    // Back in a moment: the drive or charge stays open, so a short drop doesn't split it.
                    evidence.reset()
                    saveParkedMark()
                    _state.update { it.copy(status = Status.Reconnecting, message = e.message) }
                    refreshWidget(force = true)
                    delay(wait)
                    continue
                }
                // endSessions saves the parked-drain mark too.
                endSessions()
                if (e is StopReading) {
                    rest(e.message ?: app.getString(SleepPolicy.ASLEEP_MESSAGE))
                    return
                }
                if (first) {
                    // A first attempt that fails is usually the adapter asleep or held by another app,
                    // the wrong adapter, or the car being off. Never retried by itself.
                    wantConnected = false
                    val failure = AdapterHelp.failure(linkUp, notObd = e is NotObdAdapter, bluetoothOn = transport.bluetoothOn)
                    val text = failure?.let { AdapterHelp.message(it, _settings.value.adapterName, app.strings()) }
                    _state.update { it.copy(status = Status.Error, message = text ?: e.message ?: app.getString(R.string.msg_could_not_connect)) }
                    OceanService.stop(app)
                    if (failure == ConnectFailure.Unreachable && savedAdapter) lookForMovedAdapter(address)
                    return
                }
                wantConnected = false
                _state.update { it.copy(status = Status.Error, message = app.getString(SleepPolicy.GAVE_UP_MESSAGE), abrpStatus = null) }
                OceanService.stop(app)
                refreshWidget(force = true)
                return
            }
        }
    }

    /**
     * The saved adapter couldn't be reached. A vLinker MC+ gets a new Bluetooth address each time
     * it is plugged in, so look once, for at most [AdapterHelp.MOVED_SEARCH_MS], for an adapter
     * with the same name nearby. A search only listens: nothing connects and nothing reaches the
     * car. A match is only offered, as another Ocean's adapter with the same name can be close by.
     */
    private suspend fun lookForMovedAdapter(savedAddress: String) {
        val savedName = _settings.value.adapterName
        val fallback = app.getString(R.string.adapter_name_fallback)
        // Skipped quietly when there's nothing to match or a search can't run.
        if (!AdapterHelp.canLookForMoved(savedName, fallback) || !transport.bluetoothOn || !canScan()) return
        val names = listOfNotNull(savedName, savedName?.trim()).toSet()
        val seen = transport.scanOnce(AdapterHelp.MOVED_SEARCH_MS, names) {
            // Seen at the saved address: it's awake where it was, so there's nothing to offer.
            it.address.equals(savedAddress, ignoreCase = true) || AdapterHelp.isMoved(savedName, savedAddress, fallback, it.name, it.address)
        }
        if (seen != null && !seen.address.equals(savedAddress, ignoreCase = true)) {
            _state.update { it.copy(movedAdapter = seen) }
        }
    }

    /** Whether a Bluetooth search can run: its permission, and on Android 11 and older Location turned on. */
    private fun canScan(): Boolean {
        val permission = if (Build.VERSION.SDK_INT >= 31) Manifest.permission.BLUETOOTH_SCAN else Manifest.permission.ACCESS_FINE_LOCATION
        if (ContextCompat.checkSelfPermission(app, permission) != PackageManager.PERMISSION_GRANTED) return false
        return Build.VERSION.SDK_INT >= 31 || locationOn()
    }

    private fun locationOn(): Boolean =
        app.getSystemService(LocationManager::class.java)?.let { LocationManagerCompat.isLocationEnabled(it) } == true

    /** Stops reading and lets go of the adapter so the car can sleep. Reconnects only when the user asks. */
    private fun rest(reason: String) {
        wantConnected = false
        _state.update { it.copy(status = Status.Idle, message = reason, resting = true, abrpStatus = null, watchedAt = null, watchUnreachable = false, nextCheckAt = null) }
        OceanService.stop(app)
        refreshWidget(force = true)
    }

    /** Thrown from the poll loop to end the session without reconnecting. */
    private class StopReading(message: String) : Exception(message)

    /** The adapter stopped answering with its link still open: a reconnect, unlike [StopReading], often brings it back. */
    private class AdapterSilent(message: String) : Exception(message)

    private fun onLost(reason: String) {
        evidence.reset()
        if (!wantConnected) return
        if (_state.value.status == Status.Live) {
            _state.update { it.copy(status = Status.Reconnecting, message = reason) }
        }
    }

    // ── Polling ─────────────────────────────────────────────────

    private suspend fun query(command: String, timeoutMs: Long = 4_000): String? {
        // A line break would end the command and start another one.
        require(command.none { it.isISOControl() }) { "Not one command" }
        return try {
            transport.send(command, timeoutMs).also { silentCommands = 0 }
        } catch (_: TimeoutCancellationException) {
            silentCommands++
            null
        }
    }

    /**
     * Throws [AdapterSilent] when the adapter itself has hung: a few commands in a row without any reply, and
     * none to ATI either (adapter-local, nothing goes to the car). A sleeping car still gets "NO DATA" from it.
     */
    private suspend fun checkAdapter() {
        if (PollPolicy.adapterSilent(silentCommands) && query("ATI") == null) throw AdapterSilent(app.getString(R.string.connect_no_answer))
    }

    /**
     * Points the adapter at [ecu]. False when it didn't confirm that: nothing may be sent then,
     * as it could reach the module that was addressed before.
     */
    private suspend fun selectEcu(ecu: Ecu): Boolean {
        if (selectedEcu == ecu) return true
        selectedEcu = null
        if (!Elm.accepted(query("ATSH${ecu.request}")) || !Elm.accepted(query("ATCRA${ecu.response}"))) return false
        selectedEcu = ecu
        return true
    }

    private suspend fun read(did: Did): Pair<Boolean, Double?> {
        if (!selectEcu(did.ecu)) return false to null
        val reply = query(did.command) ?: return false to null
        // The adapter itself says "NO DATA" when the car is asleep; that isn't the car answering.
        return Elm.carAnswered(reply) to Elm.read(reply, did)
    }

    private suspend fun poll() {
        var misses = 0
        var cycle = 0
        val slowValues = SlowValues()
        var last = if (newSession) Snapshot() else _state.value.snapshot
        while (scope.isActive && wantConnected) {
            var answered = false
            var fresh12v = false
            var freshOdo: Double? = null
            // When each guard reading came back, not when the cycle ended (a slow cycle can take many seconds).
            var odoAt = 0L
            var packVAt = 0L
            var packAAt = 0L
            var snap = last
            val flip = _settings.value.flipCurrent
            bus.withLock {
                val dids = if (cycle % 5 == 0) Pids.fast + (Pids.slow - Pids.aux12v) + Pids.odometer else Pids.fast
                for (did in dids) {
                    val (got, value) = read(did)
                    val readAt = System.currentTimeMillis()
                    checkAdapter()
                    if (got) answered = true
                    if (did == Pids.packV) packVAt = readAt
                    if (did == Pids.packA) packAAt = readAt
                    val v = if (did == Pids.packA && flip) value?.let { -it } else value
                    if (did == Pids.odometer && value != null) {
                        freshOdo = value
                        odoAt = readAt
                    }
                    // Keep slow values between their reads, but not for long; fast ones go blank if the car stops answering.
                    val blank = did in Pids.fast || slowValues.expired(did.key, v != null)
                    if (v != null || blank) snap = snap.withValue(did.key, v)
                }
                if (cycle % 5 == 0) {
                    // 12V: the BMS's own reading of the 12V terminal, else the adapter's supply voltage (OBD pin 16).
                    val bms = read(Pids.aux12v).second
                    snap = if (bms != null) {
                        snap.copy(aux12v = bms, aux12vSource = V12Log.SOURCE_BMS)
                    } else {
                        // ATRV is answered by the adapter itself, so it doesn't count as the car answering.
                        val v = query("ATRV")?.let { Elm.adapterVoltage(it) }
                        snap.copy(aux12v = v, aux12vSource = v?.let { V12Log.SOURCE_PORT })
                    }
                    fresh12v = snap.aux12v != null
                }
            }
            snap = snap.copy(time = System.currentTimeMillis())

            if (answered) {
                misses = 0
                last = snap
                // Only readings taken in this cycle count as evidence (pack values go blank when not answered).
                // Power is as old as the older of its two readings.
                snap.powerKw?.let { evidence.power(it, minOf(packVAt, packAAt)) }
                freshOdo?.let { evidence.odometer(it, odoAt) }
                onReading(snap)
                // A car that had only just woken up may not have given its VIN yet: asked once more.
                if (cycle == 5 && _state.value.vin == null) readVin()
                // Keeps the 12V reading just taken; never asks the car for anything extra.
                if (fresh12v) record12v(snap.time, snap.aux12v!!, snap.aux12vSource ?: V12Log.SOURCE_PORT, V12Mode.of(tracker.mode))
                if (idleTimer.shouldStop(tracker.mode, inForeground, carScreen, snap.time)) {
                    throw StopReading(app.getString(SleepPolicy.PARKED_MESSAGE))
                }
            } else if (SleepPolicy.carAsleep(++misses)) {
                // Asleep or switched off. Asking again would only keep it awake.
                throw StopReading(app.getString(SleepPolicy.ASLEEP_MESSAGE))
            }
            cycle++
            delay(POLL_MS)
        }
    }

    private fun onReading(snap: Snapshot) {
        newSession = false
        reconnects.onReading(snap.time)
        val finished = tracker.update(snap)
        trackParked(snap)
        _state.update {
            it.copy(
                snapshot = snap, lastUpdate = snap.time, mode = tracker.mode,
                currentCharge = tracker.currentCharge, currentDrive = tracker.currentDrive,
            )
        }
        finished.forEach { addHistory(it, stopped = true) }
        val settings = _settings.value
        alerts.check(snap, tracker.mode, settings)
        maybeSendAbrp(snap, settings)
        refreshWidget()
    }

    // ── 12V battery ─────────────────────────────────────────────

    private fun record12v(time: Long, volts: Double, source: String, mode: V12Mode, method: V12Method? = null) {
        if (!v12Loaded) {
            pending12v.add(V12Sample(time, volts, source, mode, method = method))
            return
        }
        val sample = v12Recorder.add(time, volts, source, mode, method) ?: return
        val all = _v12.value + sample
        if (V12Log.needsCompaction(all, time)) {
            // Keeps the file to 90 days while the app stays running for a long time.
            val kept = V12Log.trim(all, time)
            _v12.value = kept
            saveV12(kept)
        } else {
            _v12.value = all
            scope.launch(v12Io) { v12Store.append(sample) }
        }
    }

    private fun saveV12(samples: List<V12Sample>) {
        scope.launch(v12Io) {
            try {
                v12Store.save(samples)
            } catch (e: Exception) {
                Log.w(TAG, "12V readings not saved", e) // storage full: never worth ending the drive over
            }
        }
    }

    /**
     * Watching the 12V while the car sleeps (only when the user turned it on). The adapter is
     * sent ATRV and nothing else that reads: the adapter measures OBD pin 16 itself, so nothing
     * goes on the car's network. No resets, no protocol search, no module requests.
     *
     * Normally each check is a quick one: connect over Bluetooth, echo/spaces off, ATRV, and
     * disconnect straight away so the adapter can go back to sleep (a vLinker uses about 3 mA
     * asleep against about 50 mA awake). With "Keep the adapter connected" on, the link stays
     * open between checks instead and is reconnected at most every 10 minutes if it drops.
     *
     * Returns true when the car woke up by itself (13.0 V or more twice in a row) and full
     * reading may start again (at most once every [V12Watch.AUTO_RESUME_MIN_MS]), false when
     * watching ended another way (the setting turned off). [carAwake]: the adapter was lost while
     * the car was still answering, so the status says so until a reading shows it asleep, and
     * reading also starts again once the adapter is back and shows the car awake.
     */
    private suspend fun watch12v(address: String, carAwake: Boolean): Boolean {
        wakeDetector.enter(lostAwake = carAwake)
        while (watchPoke.tryReceive().isSuccess) Unit
        watchForce = false
        _state.update { it.copy(status = Status.Watching, message = null, resting = false, abrpStatus = null, watchUnreachable = false, nextCheckAt = null, watchAwake = carAwake) }
        refreshWidget(force = true)
        var lastLinkTry = 0L
        var quickMisses = 0
        // Kept-open checks in a row without a 12V answer over a link that stayed open.
        var silentChecks = 0
        while (wantConnected && _settings.value.watch12v) {
            val every = _settings.value.watchEveryMin
            if (V12Watch.method(_settings.value.watchKeepConnected) == V12Method.Quick) {
                lastLinkTry = 0L
                silentChecks = 0
                _state.update { it.copy(nextCheckAt = null) }
                val (reached, volts) = quickCheck(address)
                lastWatchRead = System.currentTimeMillis()
                if (reached) {
                    quickMisses = 0
                    _state.update { it.copy(message = null, watchUnreachable = false) }
                } else {
                    quickMisses++
                    addMiss(lastWatchRead)
                    // Probably the adapter switched Bluetooth off in its own sleep. Keep trying at the
                    // chosen interval (a Bluetooth connect only); never fall back to keeping it open.
                    _state.update { it.copy(message = null, watchUnreachable = V12Watch.unreachable(quickMisses)) }
                }
                if (volts != null) onWatchReading(volts, V12Method.Quick)
                if (wakeDetector.add(volts) && wakeResume()) return true
                refreshWidget(force = true)
                watchWait(V12Watch.quickDelay(every, wakeDetector.confirming), needLink = false)
                continue
            }
            quickMisses = 0
            if (_state.value.watchUnreachable) _state.update { it.copy(watchUnreachable = false) }
            if (!transport.connected) {
                val since = System.currentTimeMillis() - lastLinkTry
                val gap = V12Watch.nextDelay(every, connected = false, confirmingWake = false)
                if (since < gap) {
                    watchWait(gap - since, needLink = true)
                    continue
                }
                lastLinkTry = System.currentTimeMillis()
                _state.update { it.copy(nextCheckAt = null) }
                try {
                    transport.connect(address)
                    bus.withLock {
                        transport.initializeForWatch()
                        selectedEcu = null
                    }
                    silentChecks = 0
                    _state.update { it.copy(message = null) }
                } catch (e: Exception) {
                    if (e is kotlinx.coroutines.CancellationException && e !is TimeoutCancellationException) throw e
                    transport.disconnect()
                    val minutes = V12Watch.nextDelay(every, connected = false, confirmingWake = false) / 60_000
                    _state.update { it.copy(message = app.getString(R.string.msg_watch_unreachable, minutes)) }
                    continue
                }
            }
            val volts = try {
                bus.withLock { query(Elm.READ_VOLTAGE) }?.let { Elm.adapterVoltage(it) }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException && e !is TimeoutCancellationException) throw e
                null
            }
            lastWatchRead = System.currentTimeMillis()
            if (volts != null) onWatchReading(volts, V12Method.KeptOpen)
            if (wakeDetector.add(volts) && wakeResume()) return true
            if (!transport.connected) continue
            silentChecks = if (volts == null) silentChecks + 1 else 0
            if (V12Watch.closeSilentLink(silentChecks)) {
                // The link is still open but the adapter stopped answering, so holding it does no good.
                // Let go and count this as the last link try: the next one waits the normal gap.
                silentChecks = 0
                transport.disconnect()
                lastLinkTry = System.currentTimeMillis()
                continue
            }
            watchWait(V12Watch.nextDelay(every, connected = true, confirmingWake = wakeDetector.confirming), needLink = false)
        }
        return false
    }

    /**
     * One quick 12V check: connect (if not already), echo/spaces off, ATRV, then always let go
     * of the adapter so it can sleep. All within [V12Watch.QUICK_TIMEOUT_MS]. Returns whether the
     * adapter was reached, and the voltage it read.
     */
    private suspend fun quickCheck(address: String): Pair<Boolean, Double?> {
        var reached = false
        return try {
            val volts = withTimeout(V12Watch.QUICK_TIMEOUT_MS) {
                if (!transport.connected) transport.connect(address)
                reached = true
                bus.withLock {
                    selectedEcu = null
                    for (command in Elm.quickCheckCommands) {
                        try {
                            transport.send(command, 3_000)
                        } catch (_: TimeoutCancellationException) {
                            // This command's own wait ran out; stop only if the whole check did.
                            currentCoroutineContext().ensureActive()
                        }
                    }
                    transport.send(Elm.READ_VOLTAGE, 4_000)
                }.let { Elm.adapterVoltage(it) }
            }
            reached to volts
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException && e !is TimeoutCancellationException) throw e
            // Stopped (Disconnect, setting off) as the check timed out: not an unreachable adapter.
            currentCoroutineContext().ensureActive()
            reached to null
        } finally {
            transport.disconnect()
        }
    }

    private fun addMiss(time: Long) {
        val list = V12Watch.addMiss(_v12Misses.value, time)
        _v12Misses.value = list
        Settings.prefs(app).edit { putString(V12_MISSES, V12Watch.encodeMisses(list)) }
    }

    /**
     * Waits [ms], or less when the app asks for a reading (at most once a minute; with the
     * adapter kept connected, only while it is connected) or a watch setting changed.
     */
    private suspend fun watchWait(ms: Long, needLink: Boolean) {
        var until = System.currentTimeMillis() + ms
        _state.update { it.copy(nextCheckAt = until) }
        // The wait below stands still while the phone's processor sleeps; the alarm wakes it in time.
        WatchAlarm.schedule(app, until)
        try {
            while (true) {
                val left = until - System.currentTimeMillis()
                if (left <= 0) return
                val poked = withTimeoutOrNull(left) { watchPoke.receive() } != null
                if (!poked) return
                if (!wantConnected || !_settings.value.watch12v) return
                val quick = V12Watch.method(_settings.value.watchKeepConnected) == V12Method.Quick
                if (watchForce) {
                    watchForce = false
                    // A link that is open but no longer wanted is let go (or a kept link made) straight away.
                    // With quick checks and the link already closed, a new interval only moves the next
                    // check: no extra Bluetooth connect, however often the setting is changed.
                    if (!quick || transport.connected) return
                    if (!wakeDetector.confirming) {
                        until = V12Watch.quickDue(lastWatchRead, _settings.value.watchEveryMin)
                        _state.update { it.copy(nextCheckAt = until) }
                        WatchAlarm.schedule(app, until)
                    }
                    continue
                }
                if (!needLink && (quick || transport.connected) && System.currentTimeMillis() - lastWatchRead >= V12Watch.MIN_SPACING_MS) return
            }
        } finally {
            WatchAlarm.cancel(app)
        }
    }

    /**
     * The alarm for the next 12V check went off. Calls [done] once the check is over (at the latest after
     * [ALARM_HOLD_MS]): the phone may go back to sleep from then on.
     */
    fun onWatchAlarm(done: () -> Unit) {
        if (_state.value.status == Status.Watching) watchPoke.trySend(Unit)
        scope.launch {
            withTimeoutOrNull(ALARM_HOLD_MS) {
                _state.first { it.status != Status.Watching || (it.nextCheckAt ?: 0L) > System.currentTimeMillis() }
            }
            done()
        }
    }

    /**
     * The car woke up by itself. Full reading starts again at most once every 2 hours, so a car
     * that keeps waking (a timer, the 12V being topped up) isn't kept awake by the app. Otherwise
     * keep watching, and look for a wake-up again only after the car has been seen asleep.
     */
    private fun wakeResume(): Boolean {
        val now = System.currentTimeMillis()
        if (!V12Watch.mayAutoResume(lastAutoResume, now)) {
            wakeDetector.enter()
            _state.update { it.copy(watchAwake = true) }
            return false
        }
        lastAutoResume = now
        // Kept on disk: watching carries on after the app was closed, and must not wake up more often for that.
        Settings.prefs(app).edit { putLong(LAST_AUTO_RESUME, now) }
        return true
    }

    private fun onWatchReading(volts: Double, method: V12Method) {
        val now = System.currentTimeMillis()
        _state.update {
            it.copy(
                snapshot = it.snapshot.copy(aux12v = volts, aux12vSource = V12Log.SOURCE_ASLEEP), watchedAt = now,
                // Asleep again: the "awake, connect by hand" status no longer applies.
                watchAwake = it.watchAwake && volts >= V12Watch.WAKE_VOLTS,
            )
        }
        record12v(now, volts, V12Log.SOURCE_ASLEEP, V12Mode.Asleep, method)
        lowAlarm.check(volts)?.let { alerts.low12v(it, volts, _settings.value) }
        refreshWidget(force = true)
    }

    // ── Parked drain ────────────────────────────────────────────

    /**
     * Remembers the last reading, and on the first reading after a long gap
     * records how much the battery dropped while the car sat parked.
     */
    private fun trackParked(snap: Snapshot) {
        val soc = snap.soc ?: return
        // Not every module may have answered yet: keep the mark until the odometer has.
        if (ParkedDrains.waitForOdometer(parkedMark, snap.odometerKm, snap.time)) return
        val chargingNow = tracker.mode == Mode.Charging || (snap.powerKw ?: 0.0) > Tracker.CHARGE_START_KW
        ParkedDrains.measure(parkedMark, soc, snap.odometerKm, snap.time, chargingNow)?.let { drain ->
            val list = ParkedDrains.add(_parked.value, drain)
            _parked.value = list
            Settings.prefs(app).edit { putString(PARKED_HISTORY, ParkedDrains.encode(list)) }
        }
        parkedMark = ParkedMark(snap.time, soc, snap.odometerKm ?: parkedMark?.odometerKm, tracker.mode == Mode.Charging)
        // Saved now and then, so it survives the app being closed without a goodbye.
        if (snap.time - lastMarkSave >= 60_000) saveParkedMark()
    }

    private fun saveParkedMark() {
        val mark = parkedMark ?: return
        lastMarkSave = mark.time
        Settings.prefs(app).edit { putString(PARKED_MARK, ParkedDrains.encodeMark(mark)) }
    }

    /** [stopped]: the readings showed it end. False when only the reading ended: the car may still be charging. */
    private fun addHistory(entry: HistoryEntry, stopped: Boolean) {
        if (stopped && entry.kind == EntryKind.Charge) alerts.chargingStopped(entry, _settings.value)
        val keep = when (entry.kind) {
            EntryKind.Drive -> (entry.distanceKm ?: 0.0) >= 0.3
            EntryKind.Charge -> entry.kwh >= 0.2
        }
        if (!keep) return
        _history.value = ChargeCurve.trim(_history.value + entry)
        saveHistory()
    }

    /** Saves the history as it is when the file is written, so an older list can never win. */
    private fun saveHistory() {
        scope.launch(historyIo) {
            try {
                store.save(_history.value)
            } catch (e: Exception) {
                Log.w(TAG, "History not saved", e) // storage full: never worth ending the drive over
            }
        }
    }

    /** As [saveHistory], for the fault scans. */
    private fun savePastScans() {
        scope.launch(historyIo) {
            try {
                faultStore.save(_pastScans.value)
            } catch (e: Exception) {
                Log.w(TAG, "Fault scans not saved", e)
            }
        }
    }

    private fun endSessions() {
        evidence.reset()
        saveParkedMark()
        // They ended with the last reading, not now: a few reconnects may have been tried since.
        tracker.flush(_state.value.lastUpdate ?: System.currentTimeMillis()).forEach { addHistory(it, stopped = false) }
        _state.update { it.copy(mode = Mode.Parked, currentCharge = null, currentDrive = null) }
    }

    /** Everything kept about the car's past: drives, charges, 12V readings, parked history, fault scans and shared reports. */
    fun clearHistory() {
        _history.value = emptyList()
        saveHistory()
        _pastScans.value = emptyList()
        savePastScans()
        pending12v.clear()
        _v12.value = emptyList()
        saveV12(emptyList())
        _v12Misses.value = emptyList()
        _parked.value = emptyList()
        parkedMark = null
        Settings.prefs(app).edit {
            remove(V12_MISSES)
            remove(PARKED_HISTORY)
            remove(PARKED_MARK)
        }
        scope.launch(historyIo) {
            for (dir in listOf("share", "reports")) java.io.File(app.cacheDir, dir).deleteRecursively()
        }
    }

    fun deleteHistory(entry: HistoryEntry) {
        _history.value = _history.value - entry
        saveHistory()
    }

    private fun maybeSendAbrp(snap: Snapshot, settings: Settings) {
        if (!settings.abrpEnabled) {
            if (_state.value.abrpStatus != null) _state.update { it.copy(abrpStatus = null) }
            return
        }
        val account = settings.abrpToken + " " + settings.abrpKey
        if (!abrpPacer.start(System.currentTimeMillis(), settings.abrpEverySec * 1000L, account)) return
        val tlm = Abrp.telemetry(snap, tracker.mode, tracker.currentCharge?.fast == true, settings, location)
        scope.launch {
            val result = Abrp.send(tlm, settings, app.strings())
            abrpPacer.finished(result, account)
            // The session may have ended while it was being sent.
            if (_state.value.connected) _state.update { it.copy(abrpStatus = result.error ?: app.getString(R.string.abrp_sent)) }
        }
    }

    private fun refreshWidget(force: Boolean = false) {
        val now = System.currentTimeMillis()
        if (!force && now - lastWidget < 30_000) return
        lastWidget = now
        OceanWidget.updateAll(app)
    }

    // ── Identity and fault codes ────────────────────────────────

    private suspend fun readVin() {
        bus.withLock {
            for (ecu in listOf(Ecus.VCU, Ecus.BCM, Ecus.BMS)) {
                if (!selectEcu(ecu)) continue
                val vin = query("22F190")?.let { Elm.vin(it) }
                if (vin != null) {
                    if (lastVin != null && lastVin != vin) forgetResults()
                    lastVin = vin
                    _state.update { it.copy(vin = vin) }
                    return
                }
            }
        }
    }

    /** Another car: the last one's codes and versions must not be reported, or cleared, as this one's. */
    private fun forgetResults() {
        // One that is running was started on this connection and has already dropped the old results.
        if (!_faults.value.running) _faults.value = FaultScan()
        if (!_versions.value.running) _versions.value = VersionRun()
        if (!_action.value.running) _action.value = ActionRun()
    }

    /** Reads stored fault codes from every module. Read-only: nothing is cleared or changed. */
    fun scanFaults() {
        if (_faults.value.running || _versions.value.running || !_state.value.connected) return
        _faults.value = FaultScan(running = true)
        scope.launch {
            try {
                bus.withLock {
                    query("ATST96") // give slow modules ~600 ms to start answering
                    val codes = mutableListOf<Dtc>()
                    val modules = linkedMapOf<String, String>()
                    Ecus.scanList.forEachIndexed { index, ecu ->
                        _faults.update { it.copy(progress = index, current = ecu.displayName(app.strings())) }
                        val result = readCodes(ecu)
                        checkAdapter() // a hung adapter ends the scan: the modules left didn't fail to answer
                        modules[ecu.code] = when (val r = result) {
                            is DtcReadResult.Ok -> {
                                codes.addAll(r.codes)
                                if (r.complete) "ok" else "incomplete"
                            }
                            DtcReadResult.NoAnswer -> "no answer"
                            is DtcReadResult.Refused -> "refused"
                            DtcReadResult.Garbled -> "unreadable"
                        }
                        _faults.update { it.copy(codes = codes.toList(), modules = modules.toMap()) }
                    }
                    query("ATST20")
                    val now = System.currentTimeMillis()
                    val saved = FaultHistory.snapshot(now, _state.value.vin, modules.toMap(), codes.toList())
                    val past = _pastScans.value
                    val diff = FaultHistory.diff(FaultHistory.previous(past, saved), saved)
                    _pastScans.value = FaultHistory.append(past, saved)
                    savePastScans()
                    _faults.update { it.copy(running = false, progress = it.total, current = null, finishedAt = now, diff = diff) }
                }
            } catch (e: Exception) {
                _faults.update { it.copy(running = false, error = e.message ?: app.getString(R.string.msg_scan_stopped)) }
            }
        }
    }

    /** Reads a module's codes. Asks up to 3 times when the reply is garbled, cut short or only "busy". */
    private suspend fun readCodes(ecu: Ecu): DtcReadResult {
        var result: DtcReadResult = DtcReadResult.Garbled
        for (attempt in 1..3) {
            val reply = if (selectEcu(ecu)) query(Dtcs.READ_ALL, 6_000) else null
            result = if (reply == null) DtcReadResult.Garbled else Dtcs.parse(reply, ecu)
            val retry = result is DtcReadResult.Garbled ||
                (result is DtcReadResult.Ok && !result.complete) ||
                (result is DtcReadResult.Refused && result.nrc == 0x78)
            if (!retry) break
        }
        return result
    }

    /**
     * Reads the software version, software number and part number (standard UDS identification
     * values, service 22) from each module. Read-only. Uses the modules that answered the last
     * fault scan, or every module if there wasn't one or none did.
     */
    fun readVersions() {
        if (_versions.value.running || _faults.value.running || _action.value.running || !_state.value.connected) return
        val ecus = _faults.value.modulesHeard
        _versions.value = VersionRun(running = true, total = ecus.size)
        scope.launch {
            val found = mutableListOf<ModuleVersion>()
            try {
                bus.withLock {
                    query("ATST96")
                    ecus.forEachIndexed { index, ecu ->
                        _versions.update { it.copy(progress = index, current = ecu.displayName(app.strings())) }
                        val first = if (selectEcu(ecu)) query("22${Ident.SOFTWARE_VERSION}", 3_000) else null
                        checkAdapter()
                        // A module that doesn't answer at all is skipped so a silent one costs one timeout, not three.
                        if (first == null || Elm.parse(first).bytes.isEmpty()) return@forEachIndexed
                        val v = ModuleVersion(
                            ecu,
                            softwareVersion = Ident.read(first, Ident.SOFTWARE_VERSION),
                            softwareNumber = Ident.read(query("22${Ident.SOFTWARE_NUMBER}", 3_000), Ident.SOFTWARE_NUMBER),
                            partNumber = Ident.read(query("22${Ident.PART_NUMBER}", 3_000), Ident.PART_NUMBER),
                        )
                        if (!v.isEmpty) {
                            found.add(v)
                            _versions.update { it.copy(versions = found.toList()) }
                        }
                    }
                    query("ATST20")
                }
            } catch (_: Exception) {
                // Keep whatever was read before the connection dropped.
            } finally {
                _versions.update { it.copy(running = false, progress = it.total, current = null, versions = found.toList(), finishedAt = System.currentTimeMillis()) }
            }
        }
    }

    // ── Changing things: clear codes, restart modules ───────────

    /**
     * Why the car can't take a clear or restart right now, or null if it can. Used both to
     * enable the buttons and right before anything is sent. Needs fresh readings from this
     * connection: two equal odometer readings (the newest under 25 s old) and a battery power
     * reading under 6 s old that is below 1 kW either way.
     */
    fun changeBlockedReason(): String? = changeBlock()?.let { app.getString(it) }

    @StringRes
    private fun changeBlock(): Int? {
        val s = _state.value
        val block = evidence.check(s.connected, s.mode, System.currentTimeMillis())
        return when {
            block == ChangeBlock.NotConnected -> block.text
            _faults.value.running || _versions.value.running -> R.string.blocked_scan_running
            _action.value.running -> R.string.blocked_action_running
            else -> block?.text
        }
    }

    /**
     * The readings went stale (or the car changed) between the buttons being enabled and the tap:
     * nothing is sent, and the action card says why. A scan or another run in progress already
     * shows on screen, so that changes nothing here.
     */
    private fun showBlocked(action: CarAction, total: Int) {
        if (_faults.value.running || _versions.value.running || _action.value.running) return
        val block = evidence.check(_state.value.connected, _state.value.mode, System.currentTimeMillis()) ?: return
        _action.value = ActionRun(action = action, total = total, stoppedBy = block)
    }

    /** Clears stored fault codes on each module, then reads them again to show what stayed. */
    fun clearCodes(ecus: List<Ecu>) = runAction(CarAction.Clear, ecus)

    /** Restarts one module (soft reset, or hard for the telematics boxes). Never a safety-critical one. */
    fun restartModule(ecu: Ecu) {
        if (ecu.offersRestart) runAction(CarAction.Restart, listOf(ecu))
    }

    /**
     * A fresh check taken straight from the car while the run holds the bus (so the normal
     * poll can't update anything): battery power and the odometer against [startKm].
     */
    private suspend fun freshCheck(startKm: Double): ChangeBlock? {
        val packV = read(Pids.packV).second
        val powerAt = System.currentTimeMillis() // power is as old as its older reading
        val packA = read(Pids.packA).second
        val odometer = read(Pids.odometer).second
        val odoAt = System.currentTimeMillis()
        val power = if (packV != null && packA != null) packV * packA / 1000 else null
        power?.let { evidence.power(it, powerAt) }
        odometer?.let { evidence.odometer(it, odoAt) }
        return ChangeGuard.midAction(startKm, odometer, power)
    }

    private fun runAction(action: CarAction, ecus: List<Ecu>) {
        if (ecus.isEmpty()) return
        if (changeBlock() != null) {
            showBlocked(action, ecus.size)
            return
        }
        val startKm = evidence.latestOdometer ?: return
        val session = evidence.session
        _action.value = ActionRun(running = true, action = action, total = ecus.size)
        scope.launch {
            val outcomes = mutableListOf<ActionOutcome>()
            var stop: ChangeBlock? = null
            try {
                bus.withLock {
                    // The connection may have dropped or started again while waiting for the bus.
                    if (evidence.session != session || !_state.value.connected) {
                        stop = ChangeBlock.NotConnected
                        return@withLock
                    }
                    query("ATST96")
                    for ((index, ecu) in ecus.withIndex()) {
                        // Stop if the car starts moving or charging part way through.
                        stop = when (_state.value.mode) {
                            Mode.Driving -> ChangeBlock.Driving
                            Mode.Charging -> ChangeBlock.Charging
                            Mode.Parked -> freshCheck(startKm)
                        }
                        if (stop != null) break
                        _action.update { it.copy(current = ecu.displayName(app.strings()), done = index) }
                        if (!selectEcu(ecu)) {
                            // The adapter didn't take this module's address: a request could reach another one.
                            stop = ChangeBlock.NoAnswer
                            break
                        }
                        query(Uds.EXTENDED_SESSION) // some modules refuse this and still accept the request
                        val result = when (action) {
                            CarAction.Clear -> {
                                // Pause code logging so codes don't reappear mid-clear. Optional: a refusal changes nothing.
                                query(Uds.DTC_SETTING_OFF)
                                try {
                                    request(Uds.CLEAR_ALL, 0x14)
                                } finally {
                                    query(Uds.DTC_SETTING_ON) // the switch back to the default session below also turns it back on
                                }
                            }
                            CarAction.Restart -> if (!ecu.offersRestart) UdsResult.Refused(0x12) else
                                request(if (ecu.hardRestart) Uds.HARD_RESET else Uds.SOFT_RESET, 0x11)
                        }
                        if (action == CarAction.Restart && result == UdsResult.Done) delay(3_000) // let it boot
                        else query(Uds.DEFAULT_SESSION)
                        val remaining = recheck(ecu)
                        outcomes.add(ActionOutcome(ecu, action, result, remaining))
                        _action.update { it.copy(outcomes = outcomes.toList()) }
                    }
                    query("ATST20")
                }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException && e !is TimeoutCancellationException) throw e
                // The adapter dropped part way: nothing more is sent.
                if (stop == null && outcomes.size < ecus.size) stop = ChangeBlock.NoAnswer
            } finally {
                _action.update { it.copy(running = false, current = null, done = outcomes.size, stoppedBy = stop) }
            }
        }
    }

    private suspend fun request(command: String, service: Int): UdsResult {
        var reply = query(command, 8_000)
        // The adapter normally waits through "busy" replies itself; if it didn't, give the module a moment
        // and ask again. Only for clearing: asking twice to restart would restart the module twice.
        if (service == 0x14 && Uds.pending(reply, service)) {
            delay(1_500)
            reply = query(command, 8_000)
        }
        return Uds.result(reply, service)
    }

    /** Reads the module's codes again and updates the scan results. Returns the count, or null if there was no full answer. */
    private suspend fun recheck(ecu: Ecu): Int? {
        val r = readCodes(ecu)
        // Silent, garbled or cut short: don't guess, keep the old list.
        if (r !is DtcReadResult.Ok || !r.complete) return null
        val codes = r.codes
        _faults.update { f ->
            if (f.finishedAt == null) f else f.copy(codes = f.codes.filterNot { it.ecu == ecu } + codes)
        }
        return codes.size
    }

    // ── Imported fault-code descriptions ────────────────────────

    private val descriptionsFile get() = java.io.File(app.filesDir, "dtc-descriptions.json")
    private val _importedDescriptions = MutableStateFlow(0)
    /** How many descriptions the owner imported (not counting the Fisker download); also bumps the UI. */
    val importedDescriptions: StateFlow<Int> = _importedDescriptions.asStateFlow()

    /** The downloaded Fisker descriptions (FiskerDescriptions), kept apart from the owner's own imports. */
    private val fiskerFile get() = java.io.File(app.filesDir, "dtc-fisker.json")
    private val _fiskerDescriptions = MutableStateFlow(FiskerDescriptions.State())
    val fiskerDescriptions: StateFlow<FiskerDescriptions.State> = _fiskerDescriptions.asStateFlow()

    /** Writes beside [f] first, so a full phone never leaves a half-written list or loses the old one. */
    private fun replaceFile(f: java.io.File, text: String) {
        val tmp = java.io.File(f.parentFile, f.name + ".tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(f)) throw java.io.IOException("Could not replace ${f.name}")
    }

    private fun readList(f: java.io.File): Map<String, DtcDetail> = try {
        if (f.exists()) DtcCatalog.parseImport(f.readText()) else emptyMap()
    } catch (_: Exception) { emptyMap() }

    /** The saved Fisker download, read back the way it was downloaded (rank 2 at most, Ocean Live's label). */
    private fun readFisker(): Map<String, DtcDetail> = try {
        if (fiskerFile.exists()) FiskerDescriptions.parse(fiskerFile.readText()).orEmpty() else emptyMap()
    } catch (_: Exception) { emptyMap() }

    /** The owner's lists and the Fisker download together; the higher rank wins each field (the owner's, 4, over 2). */
    private fun applyDescriptions(own: Map<String, DtcDetail>, fisker: Map<String, DtcDetail>) {
        DtcCatalog.setImported(DtcCatalog.mergeAll(fisker, own))
        _importedDescriptions.value = own.size
        _fiskerDescriptions.update { it.copy(count = fisker.size) }
    }

    private fun loadDescriptions() {
        applyDescriptions(readList(descriptionsFile), readFisker())
    }

    /** Downloads the Fisker fault descriptions on request and keeps them on the phone. Read-only: nothing goes to the car. */
    fun downloadFiskerDescriptions() {
        if (_fiskerDescriptions.value.loading) return
        _fiskerDescriptions.update { it.copy(loading = true, last = null) }
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                val r = FiskerDescriptions.fetch()
                if (r is FiskerDescriptions.Fetch.Loaded) {
                    try {
                        replaceFile(fiskerFile, DtcCatalog.toJson(r.map))
                        applyDescriptions(readList(descriptionsFile), r.map)
                    } catch (_: Exception) {
                        return@withContext FiskerDescriptions.Fetch.Failed
                    }
                }
                r
            }
            _fiskerDescriptions.update { it.copy(loading = false, last = result) }
        }
    }

    /** Adds descriptions from a CSV or JSON file to the saved list. Returns how many were read, or null if none (or they couldn't be saved). */
    fun importDescriptions(text: String): Int? {
        val parsed = try { DtcCatalog.parseImport(text) } catch (_: Exception) { emptyMap() }
        if (parsed.isEmpty()) return null
        val existing = try {
            if (descriptionsFile.exists()) DtcCatalog.parseImport(descriptionsFile.readText()) else emptyMap()
        } catch (_: Exception) { emptyMap() }
        val merged = DtcCatalog.mergeAll(existing, parsed)
        try {
            replaceFile(descriptionsFile, DtcCatalog.toJson(merged))
        } catch (e: Exception) {
            Log.w(TAG, "Descriptions not saved", e)
            return null
        }
        applyDescriptions(merged, readFisker())
        return parsed.size
    }

    /** Removes the owner's imported lists and the downloaded Fisker descriptions. */
    fun clearImportedDescriptions() {
        descriptionsFile.delete()
        fiskerFile.delete()
        DtcCatalog.setImported(emptyMap())
        _importedDescriptions.value = 0
        _fiskerDescriptions.value = FiskerDescriptions.State()
    }

    fun dismissActionResults() {
        if (!_action.value.running) _action.value = ActionRun()
    }

    // ── Security access (service 27): seed -> signed key ────────

    fun dismissSecurity() {
        if (!_security.value.running) _security.value = SecurityState()
    }

    /**
     * Unlocks UDS SecurityAccess on [ecu] at [level] (1/2/3): requests a seed, has the
     * access-controlled signing service sign it, and sends the key back. Owner-gated feature; the
     * private key is computed server-side and never stored in the app. Reuses the same Park/unplugged
     * guard as clearing codes, since unlocking security precedes privileged operations: checked before
     * anything is sent, and again from fresh readings before the module is asked and before the key goes out.
     */
    fun unlockSecurity(ecu: Ecu, level: Int) {
        if (!BuildConfig.SECURITY_ACCESS) return
        if (_security.value.running || _action.value.running || _faults.value.running || _versions.value.running) return
        val token = _settings.value.securityToken
        val vin = _state.value.vin
        _security.value = SecurityState(running = true, ecuCode = ecu.code, level = level, step = "Requesting seed…")
        scope.launch {
            val outcome: SecurityOutcome = try {
                when {
                    !_state.value.connected -> SecurityOutcome.NoAnswer
                    token.isBlank() -> SecurityOutcome.ServerError(0, "Enter your signing token first.")
                    vin.isNullOrBlank() -> SecurityOutcome.ServerError(0, "Connect and read the VIN first.")
                    changeBlock() != null -> SecurityOutcome.Blocked(app.getString(changeBlock()!!))
                    else -> {
                        val startKm = evidence.latestOdometer
                        val session = evidence.session
                        bus.withLock {
                            // The connection may have dropped or started again while waiting for the bus.
                            if (startKm == null || evidence.session != session || !_state.value.connected) return@withLock SecurityOutcome.NoAnswer
                            freshCheck(startKm)?.let { return@withLock SecurityOutcome.Blocked(app.getString(it.text)) }
                            query("ATST96")
                            val result = if (selectEcu(ecu)) seedAndKey(ecu, level, vin, token, startKm) else SecurityOutcome.NoAnswer
                            // Always drop back to the default session afterwards, unlocked or not.
                            if (selectEcu(ecu)) query(Uds.DEFAULT_SESSION)
                            query("ATST20")
                            result
                        }
                    }
                }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException && e !is TimeoutCancellationException) throw e
                SecurityOutcome.NoAnswer
            }
            _security.update { it.copy(running = false, step = null, outcome = outcome) }
        }
    }

    /** Seed, signature, key, with [ecu] already addressed and the bus held. */
    private suspend fun seedAndKey(ecu: Ecu, level: Int, vin: String, token: String, startKm: Double): SecurityOutcome {
        query(Uds.EXTENDED_SESSION)
        val reqSub = 2 * level - 1
        val keySub = 2 * level
        val seedReply = query("27" + "%02X".format(reqSub), 8_000)
        val seedAt = SystemClock.elapsedRealtime()
        val seed = securitySeed(seedReply, reqSub)
            ?: return (Uds.result(seedReply, 0x27) as? UdsResult.Refused)?.let { SecurityOutcome.Refused(it.nrc) } ?: SecurityOutcome.NoSeed
        if (seed.all { it == 0 }) return SecurityOutcome.AlreadyUnlocked
        _security.update { it.copy(step = "Signing…") }
        val seedHex = seed.joinToString("") { "%02x".format(it) }
        // On its own, so a slow server can't hold the bus: a late answer is dropped, never sent on.
        val signing = scope.async { SeedKeySigner.sign(ecu.code, level, seedHex, vin, token) }
        val signed = withTimeoutOrNull(SIGN_LIMIT_MS) { signing.await() }
        if (signed == null) signing.cancel()
        val key = when (signed) {
            is SeedKeySigner.Result.Ok -> signed.keyHex
            is SeedKeySigner.Result.Error -> return SecurityOutcome.ServerError(signed.code, signed.message)
            SeedKeySigner.Result.Network, null -> return SecurityOutcome.Network
        }
        // Signing took a moment: the car must still be standing still and unplugged.
        freshCheck(startKm)?.let { return SecurityOutcome.Blocked(app.getString(it.text)) }
        if (!selectEcu(ecu)) return SecurityOutcome.NoAnswer
        // Too late: the module has left its session, and a refused key would count towards its lockout.
        if (SystemClock.elapsedRealtime() - seedAt > KEY_LIMIT_MS) return SecurityOutcome.Network
        _security.update { it.copy(step = "Sending key…") }
        val keyReply = query("27" + "%02X".format(keySub) + key, 8_000)
        return when (val kr = Uds.result(keyReply, 0x27)) {
            UdsResult.Done -> SecurityOutcome.Unlocked
            is UdsResult.Refused -> SecurityOutcome.Refused(kr.nrc)
            else -> SecurityOutcome.NoAnswer
        }
    }

    /** Extracts the seed bytes from a `27 <reqSub>` positive reply (`67 <reqSub> <seed...>`), or null. */
    private fun securitySeed(reply: String?, reqSub: Int): List<Int>? {
        val b = Elm.parse(reply ?: return null).bytes
        val i = (0 until b.size - 1).firstOrNull { b[it] == 0x67 && b[it + 1] == reqSub } ?: return null
        return b.subList(i + 2, b.size).takeIf { it.isNotEmpty() }
    }

    private fun looksLikeObd(name: String): Boolean {
        val n = name.lowercase()
        return listOf("obd", "elm", "vlink", "vgate", "obdlink", "ios-vlink", "android-vlink", "konnwei", "veepeak", "carista").any { it in n }
    }

    private const val TAG = "Car"
    private const val PARKED_MARK = "parked_mark"
    private const val PARKED_HISTORY = "parked_history"
    private const val V12_MISSES = "v12_misses"
    private const val WATCHING = "watching_12v"
    /** Watching began with the adapter lost while the car was awake (see [watch12v]). */
    private const val WATCH_LOST_AWAKE = "watching_lost_awake"
    private const val LAST_AUTO_RESUME = "last_auto_resume"
    private const val POLL_MS = 2_000L
    /** A search for adapters stops by itself after this long. */
    private const val SCAN_MS = 60_000L
    /** A 12V check is over well within this ([V12Watch.QUICK_TIMEOUT_MS]); the phone isn't kept awake longer. */
    private const val ALARM_HOLD_MS = 25_000L
    /** Longest wait for a signed key, and from seed to key. The module drops its session after about 5 s. */
    private const val SIGN_LIMIT_MS = 4_000L
    private const val KEY_LIMIT_MS = 5_000L
}
