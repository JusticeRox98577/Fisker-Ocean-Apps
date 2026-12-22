package com.justicemw.oceanlive

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.annotation.StringRes
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.justicemw.oceanlive.car.Accounts
import com.justicemw.oceanlive.car.Ask
import com.justicemw.oceanlive.car.Car
import com.justicemw.oceanlive.car.HistoryStore
import com.justicemw.oceanlive.car.Mode
import com.justicemw.oceanlive.car.SleepPolicy
import com.justicemw.oceanlive.car.Status
import com.justicemw.oceanlive.car.Tips
import com.justicemw.oceanlive.ui.Aqua
import android.content.res.Configuration
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.semantics.heading
import com.justicemw.oceanlive.ui.BeachScene
import com.justicemw.oceanlive.ui.Cyan
import com.justicemw.oceanlive.ui.Driftwood
import com.justicemw.oceanlive.ui.Ink
import com.justicemw.oceanlive.ui.OnPrimary
import com.justicemw.oceanlive.ui.Panel
import com.justicemw.oceanlive.ui.Sora
import com.justicemw.oceanlive.ui.StrokeIcon
import com.justicemw.oceanlive.ui.TabIcon
import com.justicemw.oceanlive.ui.WaveLine
import com.justicemw.oceanlive.ui.driftwoodTypography
import com.justicemw.oceanlive.ui.AskScreen
import com.justicemw.oceanlive.ui.BackgroundBrush
import com.justicemw.oceanlive.ui.BatteryScreen
import com.justicemw.oceanlive.ui.Bg
import com.justicemw.oceanlive.ui.CardBg
import com.justicemw.oceanlive.ui.CardEdge
import com.justicemw.oceanlive.ui.Dim
import com.justicemw.oceanlive.ui.FaultsScreen
import com.justicemw.oceanlive.ui.LiveScreen
import com.justicemw.oceanlive.ui.LocalLandscape
import com.justicemw.oceanlive.ui.OceanBrush
import com.justicemw.oceanlive.ui.SettingsScreen
import com.justicemw.oceanlive.ui.SignInScreen
import com.justicemw.oceanlive.ui.NovaScreen
import com.justicemw.oceanlive.ui.StartScreen
import com.justicemw.oceanlive.ui.SupportScreen
import com.justicemw.oceanlive.ui.TipBanner
import com.justicemw.oceanlive.ui.TripsScreen
import com.justicemw.oceanlive.ui.TripPlanScreen
import com.justicemw.oceanlive.ui.V12Screen
import com.justicemw.oceanlive.ui.V12Share
import com.justicemw.oceanlive.ui.faultReport
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        Car.init(this)
        Accounts.init(this)
        // Before TipJar: its first Google Play query can find the pre-registration reward.
        PlayRewards.init(this)
        TipJar.init(this)
        // Driftwood day colours, or the night palette when the phone is in dark theme. A theme change
        // recreates the activity (uiMode isn't in configChanges), so this is read again then.
        Driftwood.night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        setContent {
            // Every Material role comes from Driftwood tokens, so no baseline purple can show in a default.
            val track = com.justicemw.oceanlive.ui.Track
            val violet = com.justicemw.oceanlive.ui.Violet
            val bad = com.justicemw.oceanlive.ui.Bad
            val scheme = if (Driftwood.night) {
                darkColorScheme(
                    primary = Aqua, onPrimary = OnPrimary, primaryContainer = track, onPrimaryContainer = Ink,
                    secondary = Cyan, onSecondary = OnPrimary, secondaryContainer = track, onSecondaryContainer = Ink,
                    tertiary = violet, onTertiary = OnPrimary, tertiaryContainer = track, onTertiaryContainer = Ink,
                    background = Bg, onBackground = Ink, surface = CardBg, onSurface = Ink,
                    surfaceVariant = track, onSurfaceVariant = Dim, surfaceTint = Aqua,
                    surfaceBright = CardBg, surfaceDim = Bg, surfaceContainerLowest = Bg, surfaceContainerLow = CardBg,
                    surfaceContainer = CardBg, surfaceContainerHigh = track, surfaceContainerHighest = track,
                    inverseSurface = Ink, inverseOnSurface = Bg, inversePrimary = Driftwood.DeepSea,
                    outline = Dim, outlineVariant = CardEdge, error = bad, onError = OnPrimary,
                    errorContainer = track, onErrorContainer = Ink, scrim = Color.Black,
                )
            } else {
                lightColorScheme(
                    primary = Aqua, onPrimary = OnPrimary, primaryContainer = track, onPrimaryContainer = Ink,
                    secondary = Cyan, onSecondary = OnPrimary, secondaryContainer = track, onSecondaryContainer = Ink,
                    tertiary = violet, onTertiary = OnPrimary, tertiaryContainer = track, onTertiaryContainer = Ink,
                    background = Bg, onBackground = Ink, surface = CardBg, onSurface = Ink,
                    surfaceVariant = track, onSurfaceVariant = Dim, surfaceTint = Aqua,
                    surfaceBright = CardBg, surfaceDim = track, surfaceContainerLowest = CardBg, surfaceContainerLow = CardBg,
                    surfaceContainer = CardBg, surfaceContainerHigh = track, surfaceContainerHighest = track,
                    inverseSurface = Ink, inverseOnSurface = Bg, inversePrimary = Driftwood.SeaFoam,
                    outline = Dim, outlineVariant = CardEdge, error = bad, onError = OnPrimary,
                    errorContainer = track, onErrorContainer = Ink, scrim = Color.Black,
                )
            }
            MaterialTheme(colorScheme = scheme, typography = driftwoodTypography()) {
                App(::keepScreenOn)
            }
        }
    }

    private fun keepScreenOn(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
}

fun bluetoothPermissions(): Array<String> = buildList {
    if (Build.VERSION.SDK_INT >= 31) {
        add(Manifest.permission.BLUETOOTH_SCAN)
        add(Manifest.permission.BLUETOOTH_CONNECT)
    } else {
        add(Manifest.permission.ACCESS_FINE_LOCATION)
    }
    if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
}.toTypedArray()

private enum class Tab(@StringRes val label: Int, val icon: TabIcon) {
    Live(R.string.tab_live, TabIcon.Live), Battery(R.string.tab_battery, TabIcon.Battery), Trips(R.string.tab_trips, TabIcon.Trips),
    Faults(R.string.tab_faults, TabIcon.Faults), Settings(R.string.tab_settings, TabIcon.Settings),
}

@Composable
private fun App(keepScreenOn: (Boolean) -> Unit) {
    val context = LocalContext.current
    val state by Car.state.collectAsState()
    val settings by Car.settings.collectAsState()
    val history by Car.history.collectAsState()
    val parked by Car.parked.collectAsState()
    val found by Car.found.collectAsState()
    val faults by Car.faults.collectAsState()
    val action by Car.action.collectAsState()
    val versions by Car.versions.collectAsState()
    val security by Car.security.collectAsState()
    val pastScans by Car.pastScans.collectAsState()
    val v12Misses by Car.v12Misses.collectAsState()
    val importedCount by Car.importedDescriptions.collectAsState()
    val fiskerDescriptions by Car.fiskerDescriptions.collectAsState()
    val v12 by Car.v12.collectAsState()
    // The app opens on a choice: the OBD dashboard, or Nova. Back returns to it.
    var section by rememberSaveable { mutableStateOf<String?>(null) }
    BackHandler(enabled = section != null) { section = null }
    var tab by rememberSaveable { mutableIntStateOf(0) }
    // The 12V battery screen, opened from the Battery tab or the Live 12V tile.
    var show12v by rememberSaveable { mutableStateOf(false) }
    BackHandler(enabled = show12v && tab == Tab.Battery.ordinal) { show12v = false }
    // "Any questions?" covers the tabs until closed; the tabs keep their place underneath.
    var showAsk by rememberSaveable { mutableStateOf(false) }
    BackHandler(enabled = showAsk) { showAsk = false }
    val askChat by Ask.chat.collectAsState()
    val accountState by Accounts.state.collectAsState()
    // A pre-registration reward found before signing in is sent once there's an account.
    LaunchedEffect(accountState.token) { if (accountState.token != null) PlayRewards.claimSaved(context) }
    val onAsk: (() -> Unit)? = if (Ask.enabled) ({ showAsk = true }) else null
    // "Support Ocean Live" (tips) covers the tabs the same way.
    var showSupport by rememberSaveable { mutableStateOf(false) }
    val closeSupport = { showSupport = false; TipJar.clearMessages() }
    BackHandler(enabled = showSupport) { closeSupport() }
    val tips by TipJar.state.collectAsState()
    // Security Access (UDS 0x27) — a separate page, EULA-gated for everyone but the owner.
    var showSecurity by rememberSaveable { mutableStateOf(false) }
    BackHandler(enabled = BuildConfig.SECURITY_ACCESS && showSecurity) { showSecurity = false }
    // "Plan a trip" for Driftwood (route and chargers here, the car starts it). Needs the Ocean Live account.
    var showPlan by rememberSaveable { mutableStateOf(false) }
    BackHandler(enabled = showPlan) { showPlan = false }
    val onPlanTrip: (() -> Unit)? = if (Accounts.required) ({ showPlan = true }) else null

    fun granted(p: String) = ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED
    val pending = remember { arrayOfNulls<() -> Unit>(1) }
    var bluetoothDenied by remember { mutableStateOf(false) }
    val btLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        val action = pending[0]
        pending[0] = null
        // Checks what is really allowed: the result is empty when Android's question was interrupted.
        // Notifications are optional; Bluetooth is not.
        if (bluetoothPermissions().all { it == Manifest.permission.POST_NOTIFICATIONS || granted(it) }) action?.invoke()
        else if (result.isNotEmpty()) bluetoothDenied = true
    }
    val simpleLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { }
    fun withBluetooth(action: () -> Unit) {
        val missing = bluetoothPermissions().filterNot { granted(it) }
        if (missing.none { it != Manifest.permission.POST_NOTIFICATIONS }) {
            if (missing.isNotEmpty()) simpleLauncher.launch(missing.toTypedArray())
            action()
        } else {
            pending[0] = action
            btLauncher.launch(missing.toTypedArray())
        }
    }

    // Files are read, made and written off the main thread: the place may be in the cloud, and slow.
    val files = rememberCoroutineScope()
    fun toast(text: String) = android.widget.Toast.makeText(context, text, android.widget.Toast.LENGTH_LONG).show()

    val exportLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        files.launch {
            val saved = withContext(Dispatchers.IO) { Documents.write(context, uri, HistoryStore.csv(history, settings)) }
            toast(context.getString(if (saved) R.string.export_done else R.string.export_failed))
        }
    }

    val importLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        files.launch {
            toast(withContext(Dispatchers.IO) {
                val text = Documents.read(context, uri) ?: return@withContext context.getString(R.string.import_failed)
                try {
                    val n = Car.importDescriptions(text)
                    if (n == null) context.getString(R.string.import_none) else context.resources.getQuantityString(R.plurals.import_done, n, n)
                } catch (_: Exception) { // couldn't be saved, e.g. the phone is full
                    context.getString(R.string.import_failed)
                }
            })
        }
    }

    // One file to share at a time: more taps while it is being made do nothing.
    var making by remember { mutableStateOf(false) }
    fun shareFile(@StringRes failed: Int, make: suspend () -> Unit) {
        if (making) return
        making = true
        files.launch {
            try {
                make()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                toast(context.getString(failed))
            } finally {
                making = false
            }
        }
    }

    // Auto-connect happens in Car when the app comes to the front (Car.autoConnect).
    val live = state.status == Status.Live
    // The screen stays on while driving or charging, and a little after parking: left on, it would keep reading the car.
    val standing = state.mode == Mode.Parked
    LaunchedEffect(live, settings.keepScreenOn, standing) {
        keepScreenOn(live && settings.keepScreenOn)
        if (standing) {
            delay(SleepPolicy.PARKED_SCREEN_MS)
            keepScreenOn(false)
        }
    }

    if (bluetoothDenied) {
        AlertDialog(
            onDismissRequest = { bluetoothDenied = false },
            title = { Text(stringResource(R.string.bt_denied_title), color = Ink) },
            // Android 11 and older ask for Location instead of Nearby devices.
            text = { Text(stringResource(if (Build.VERSION.SDK_INT >= 31) R.string.bt_denied_nearby else R.string.bt_denied_location), color = Dim) },
            confirmButton = {
                TextButton(onClick = {
                    bluetoothDenied = false
                    context.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                }) { Text(stringResource(R.string.bt_denied_open)) }
            },
            dismissButton = { TextButton(onClick = { bluetoothDenied = false }) { Text(stringResource(R.string.cancel)) } },
            containerColor = CardBg,
        )
    }

    // Landscape comes from the window itself, not the device: a phone turned sideways, a tablet,
    // or the app in split screen under another app on the car's display all count.
    // The tab content stays at the same place in the tree either way, so turning the phone
    // keeps its state and never restarts anything.
    BoxWithConstraints(Modifier.fillMaxSize().background(Bg).background(BackgroundBrush)) {
        // An Ocean Live account is needed once; after that the app works offline.
        if (Accounts.required && !accountState.signedIn) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                SignInScreen()
            }
            return@BoxWithConstraints
        }
        if (showAsk) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                AskScreen(
                    chat = askChat,
                    shareCar = settings.askShareCar,
                    // Only what the app already has in memory: asking never talks to the car.
                    carSummary = { Ask.carSummary(state, faults, settings, System.currentTimeMillis()) },
                    onShareCar = { on -> Car.updateSettings { it.copy(askShareCar = on) } },
                    onSend = { q, car -> Ask.send(context, q, car) },
                    onClear = { Ask.clear() },
                    onBack = { showAsk = false },
                    balanceCents = accountState.account?.balanceCents,
                    onReport = { id, reason, note -> Ask.report(context, id, reason, note) },
                )
            }
            return@BoxWithConstraints
        }
        if (showPlan) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                TripPlanScreen(onBack = { showPlan = false })
            }
            return@BoxWithConstraints
        }
        if (showSupport) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                SupportScreen(tips, onBuy = { activity, id -> TipJar.buy(activity, id) }, onRetry = { TipJar.load() }, onBack = closeSupport)
            }
            return@BoxWithConstraints
        }
        if (BuildConfig.SECURITY_ACCESS && showSecurity) {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                com.justicemw.oceanlive.ui.SecurityScreen(
                    settings = settings,
                    state = state,
                    security = security,
                    isOwner = accountState.account?.email?.equals(com.justicemw.oceanlive.car.OWNER_EMAIL, ignoreCase = true) == true,
                    blockedReason = Car.changeBlockedReason(),
                    onAcceptEula = { Car.updateSettings { it.copy(eulaAccepted = true) } },
                    onSetToken = { v -> Car.updateSettings { it.copy(securityToken = v) } },
                    onUnlock = { ecu, lvl -> Car.unlockSecurity(ecu, lvl) },
                    onDismissResult = { Car.dismissSecurity() },
                    onBack = { showSecurity = false },
                )
            }
            return@BoxWithConstraints
        }
        if (section == null || section == "nova") {
            Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                if (section == null) StartScreen(onObd = { section = "obd" }, onNova = { section = "nova" })
                else NovaScreen(onBack = { section = null }, onPlanTrip = onPlanTrip)
            }
            return@BoxWithConstraints
        }
        val wide = maxWidth > maxHeight
        val railLabels = maxHeight >= 320.dp
        CompositionLocalProvider(LocalLandscape provides wide) {
            Row(Modifier.fillMaxSize().then(if (wide) Modifier.windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout)) else Modifier.statusBarsPadding())) {
                if (wide) NavRail(tab, railLabels) {
                    if (it == tab) show12v = false
                    tab = it
                }
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    Header(
                        state.status, state.adapterName, state.watchStatus, compact = wide, onAsk = onAsk, tab = Tab.entries[tab],
                        action = if (wide) headerAction(
                            state.status, settings.adapterAddress != null,
                            onScan = { withBluetooth { Car.scan() } },
                            onCancelScan = { Car.cancelScan() },
                            onConnectSaved = { withBluetooth { Car.connectSaved() } },
                            onDisconnect = { Car.disconnect() },
                        ) else null,
                    )
                    AnimatedContent(
                        targetState = tab,
                        transitionSpec = {
                            val dir = if (targetState > initialState) 1 else -1
                            (slideInHorizontally(tween(280)) { it / 6 * dir } + fadeIn(tween(280))) togetherWith
                                (slideOutHorizontally(tween(200)) { -it / 6 * dir } + fadeOut(tween(200)))
                        },
                        modifier = Modifier.weight(1f),
                        label = "tabs",
                    ) { current ->
                        // In landscape the Live tab lays out its own panes; the other tabs stay one readable column.
                        val livePanes = wide && Tab.entries[current] == Tab.Live
                        val scroll = rememberScrollState()
                        Column(
                            Modifier.fillMaxSize().then(if (livePanes) Modifier else Modifier.verticalScroll(scroll)),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Column(
                                Modifier.then(if (wide && !livePanes) Modifier.widthIn(max = 720.dp) else Modifier)
                                    .fillMaxWidth()
                                    .padding(horizontal = if (wide) 12.dp else 18.dp)
                                    .padding(bottom = if (livePanes) 4.dp else 24.dp),
                            ) {
                                when (Tab.entries[current]) {
                                    Tab.Live -> {
                                        LiveScreen(
                                            state, settings, history, parked, found, Car.bluetoothOn,
                                            onScan = { withBluetooth { Car.scan() } },
                                            onCancelScan = { Car.cancelScan() },
                                            onConnect = { a -> withBluetooth { Car.connect(a.address, a.name) } },
                                            onConnectSaved = { withBluetooth { Car.connectSaved() } },
                                            onDisconnect = { Car.disconnect() },
                                            onOpen12v = { show12v = true; tab = Tab.Battery.ordinal },
                                            onUseMovedAdapter = { withBluetooth { Car.useMovedAdapter() } },
                                            onDismissMovedAdapter = { Car.dismissMovedAdapter() },
                                        )
                                        // The tip banner: phone in portrait only (landscape may be the car's screen),
                                        // never while driving or charging, and only when Google Play has the tips.
                                        val busy = state.status == Status.Scanning || state.status == Status.Connecting
                                        AnimatedVisibility(
                                            !wide && !busy && Tips.showBanner(System.currentTimeMillis(), tips.dates, state.mode, tips.availability == TipJar.Availability.Ready),
                                        ) {
                                            TipBanner(onSupport = { showSupport = true }, onClose = { TipJar.dismissBanner() })
                                        }
                                    }
                                    Tab.Battery -> AnimatedContent(
                                        targetState = show12v,
                                        transitionSpec = {
                                            val dir = if (targetState) 1 else -1
                                            (slideInHorizontally(tween(280)) { it / 6 * dir } + fadeIn(tween(280))) togetherWith
                                                (slideOutHorizontally(tween(200)) { -it / 6 * dir } + fadeOut(tween(200)))
                                        },
                                        label = "battery12v",
                                    ) { open ->
                                        Column {
                                            if (open) {
                                                V12Screen(
                                                    state, v12, v12Misses,
                                                    onBack = { show12v = false },
                                                    onShare = { range, kind ->
                                                        shareFile(R.string.share_failed) { V12Share.share(context, v12, range, kind) }
                                                    },
                                                )
                                            } else {
                                                BatteryScreen(
                                                    state, settings, history, parked, v12,
                                                    onOpen12v = { show12v = true },
                                                    onShareReport = { includeVin ->
                                                        // Built from memory and saved history only: no car requests.
                                                        val now = System.currentTimeMillis()
                                                        val report = BatteryReports.build(context.strings(), now, state.vin, state.snapshot, settings, history, parked, pastScans, includeVin = includeVin)
                                                        shareFile(R.string.report_failed) { BatteryReportPdf.share(context, report, now) }
                                                    },
                                                )
                                            }
                                        }
                                    }
                                    Tab.Trips -> TripsScreen(
                                        history, settings,
                                        onExport = { exportLauncher.launch("ocean-live-history.csv") },
                                        onClear = { Car.clearHistory() },
                                        onDelete = { Car.deleteHistory(it) },
                                        onPlanTrip = onPlanTrip,
                                    )
                                    Tab.Faults -> FaultsScreen(
                                        state, faults, action, versions, pastScans,
                                        // Reads state, faults and action above, so it recomputes whenever they change.
                                        blockedReason = Car.changeBlockedReason(),
                                        onScan = { Car.scanFaults() },
                                        onShare = { includeVin ->
                                            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, faultReport(context.strings(), state, faults, versions.versions, includeVin))
                                            context.startActivity(Intent.createChooser(send, context.getString(R.string.faults_share_title)))
                                        },
                                        onClear = { Car.clearCodes(it) },
                                        onRestart = { Car.restartModule(it) },
                                        onDismissResults = { Car.dismissActionResults() },
                                        onReadVersions = { Car.readVersions() },
                                        importedCount = importedCount,
                                        onImport = { importLauncher.launch(arrayOf("text/*", "application/json", "application/octet-stream")) },
                                        onClearImported = { Car.clearImportedDescriptions() },
                                        fisker = fiskerDescriptions,
                                        onGetFisker = { Car.downloadFiskerDescriptions() },
                                    )
                                    Tab.Settings -> SettingsScreen(
                                        settings, Car::updateSettings,
                                        onForget = { Car.forgetAdapter() },
                                        onNeedNotifications = {
                                            if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
                                                simpleLauncher.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
                                            }
                                        },
                                        onNeedLocation = {
                                            if (!granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
                                                simpleLauncher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                                            }
                                        },
                                        onSupport = { showSupport = true },
                                        onSecurity = { showSecurity = true },
                                    )
                                }
                            }
                        }
                    }
                    if (!wide) NavBar(tab) {
                        if (it == tab) show12v = false
                        tab = it
                    }
                }
            }
        }
    }
}

/** The connect / disconnect button at the right of the compact landscape header. */
private class HeaderAction(@StringRes val label: Int, val color: Color, val primary: Boolean, val onClick: () -> Unit)

private fun headerAction(
    status: Status,
    hasAdapter: Boolean,
    onScan: () -> Unit,
    onCancelScan: () -> Unit,
    onConnectSaved: () -> Unit,
    onDisconnect: () -> Unit,
): HeaderAction? = when (status) {
    Status.Live, Status.Watching -> HeaderAction(R.string.disconnect, com.justicemw.oceanlive.ui.Bad, false, onDisconnect)
    Status.Reconnecting -> HeaderAction(R.string.stop_reconnecting, com.justicemw.oceanlive.ui.Bad, false, onDisconnect)
    Status.Scanning -> HeaderAction(R.string.cancel, Dim, false, onCancelScan)
    Status.Connecting -> HeaderAction(R.string.cancel, Dim, false, onDisconnect)
    Status.Idle, Status.Error ->
        if (hasAdapter) HeaderAction(R.string.connect, Aqua, true, onConnectSaved)
        else HeaderAction(R.string.start_find_adapter, Aqua, true, onScan)
}

@Composable
private fun Header(
    status: Status, adapter: String?, @androidx.annotation.StringRes watchStatus: Int,
    compact: Boolean = false, action: HeaderAction? = null, onAsk: (() -> Unit)? = null, tab: Tab? = null,
) {
    val text = when (status) {
                Status.Live -> stringResource(R.string.header_connected_to, adapter ?: stringResource(R.string.adapter_generic))
                Status.Connecting -> stringResource(R.string.header_connecting)
                Status.Reconnecting -> stringResource(R.string.status_reconnecting)
                Status.Scanning -> stringResource(R.string.header_scanning)
                Status.Error -> stringResource(R.string.status_not_connected)
                Status.Idle -> stringResource(R.string.status_not_connected)
                Status.Watching -> stringResource(watchStatus)
            }
        val dot by animateColorAsState(
            when (status) {
                Status.Live -> com.justicemw.oceanlive.ui.Good
                Status.Watching -> com.justicemw.oceanlive.ui.Violet
                Status.Connecting, Status.Reconnecting, Status.Scanning -> com.justicemw.oceanlive.ui.Warn
                else -> Dim
            }, tween(500), label = "dot",
        )
    if (compact) {
        // One line to save height: title, status dot and text, and the connect button at the right.
        Row(
            Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 4.dp).height(44.dp)
                .clip(RoundedCornerShape(50)).background(CardBg).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(stringResource(R.string.app_name), color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1)
            Spacer(Modifier.width(12.dp))
            Box(Modifier.size(8.dp).clip(CircleShape).background(dot))
            Spacer(Modifier.width(8.dp))
            Text(text, color = Dim, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (onAsk != null) {
                Spacer(Modifier.width(8.dp))
                AskButton(onAsk)
            }
            if (status == Status.Connecting) {
                CircularProgressIndicator(color = Aqua, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
            } else if (action != null) {
                Spacer(Modifier.width(8.dp))
                Box(
                    Modifier.height(34.dp).clip(RoundedCornerShape(50))
                        .then(
                            if (action.primary) Modifier.background(OceanBrush)
                            else Modifier.border(1.dp, action.color.copy(alpha = 0.5f), RoundedCornerShape(50)),
                        )
                        .clickable(onClick = action.onClick)
                        .padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        stringResource(action.label), color = if (action.primary) OnPrimary else action.color,
                        fontSize = 14.sp, fontWeight = FontWeight.Bold, maxLines = 1,
                    )
                }
            }
        }
        return
    }
    if (tab == null || tab == Tab.Live) {
        // The Live tab: the beach scene with the name and status on a near-opaque Shell panel over its
        // lower edge. Text never sits on the sky or the waves (brand/driftwood.md).
        Box(Modifier.fillMaxWidth()) {
            BeachScene(Modifier.fillMaxWidth().height(120.dp))
            Row(
                Modifier.padding(top = 62.dp, start = 18.dp, end = 18.dp, bottom = 6.dp).fillMaxWidth()
                    .clip(RoundedCornerShape(24.dp)).background(Panel).border(1.dp, CardEdge, RoundedCornerShape(24.dp))
                    .padding(horizontal = 18.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.app_name), color = Aqua, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                    Text(
                        stringResource(R.string.nova_your_ocean), color = Ink, fontSize = 30.sp, fontWeight = FontWeight.Bold,
                        fontFamily = Sora, lineHeight = 32.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.semantics { heading() },
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(10.dp).clip(CircleShape).background(dot))
                        Spacer(Modifier.width(8.dp))
                        Text(text, color = Dim, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                if (onAsk != null) AskButton(onAsk)
            }
        }
        return
    }
    // The other tabs: a slim Deep sea band with the tab's name, the status and a Sea foam wave (the Trips mock-up).
    val bandDot = when (status) {
        Status.Live -> Driftwood.SeaFoam
        Status.Watching -> Driftwood.Sand
        Status.Connecting, Status.Reconnecting, Status.Scanning -> Driftwood.Sunshine
        else -> Color(0xFFA9CDD2)
    }
    Column(Modifier.fillMaxWidth().padding(bottom = 6.dp).background(Driftwood.DeepSea).padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    stringResource(tab.label), color = Driftwood.Shell, fontSize = 28.sp, fontWeight = FontWeight.Bold,
                    fontFamily = Sora, lineHeight = 32.sp, modifier = Modifier.semantics { heading() },
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(10.dp).clip(CircleShape).background(bandDot))
                    Spacer(Modifier.width(8.dp))
                    Text(text, color = Color(0xFFD6ECEE), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (onAsk != null) AskButton(onAsk, onDark = true)
        }
        WaveLine(Modifier.fillMaxWidth().height(20.dp).padding(top = 6.dp))
    }
}

/** The round "?" button in the header that opens "Any questions?". */
@Composable
private fun AskButton(onClick: () -> Unit, onDark: Boolean = false) {
    val label = stringResource(R.string.ask_title)
    val color = if (onDark) Driftwood.Shell else Aqua
    Box(
        Modifier.size(44.dp).clip(CircleShape).border(1.5.dp, color.copy(alpha = 0.6f), CircleShape)
            .clickable(onClickLabel = label, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Text("?", color = color, fontSize = 18.sp, fontWeight = FontWeight.Bold) }
}

/** Landscape navigation: the same five tabs in a slim rail on the left, to keep the height for content. */
@Composable
private fun NavRail(selected: Int, showLabels: Boolean, onSelect: (Int) -> Unit) {
    Column(
        Modifier.fillMaxHeight().width(76.dp).verticalScroll(rememberScrollState()).padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(if (showLabels) 6.dp else 2.dp),
    ) {
        Tab.entries.forEachIndexed { i, t ->
            val on = i == selected
            val color by animateColorAsState(if (on) Cyan else Dim, tween(250), label = "rail")
            Column(
                // 48 dp touch target even without labels; the icon and marker stay centred.
                Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(14.dp))
                    .clickable(remember { MutableInteractionSource() }, null) { onSelect(i) }
                    .padding(vertical = if (showLabels) 6.dp else 5.dp, horizontal = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                StrokeIcon(t.icon, color, Modifier.size(22.dp))
                if (showLabels) {
                    Text(
                        stringResource(t.label), color = color, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Spacer(Modifier.height(if (showLabels) 4.dp else 2.dp))
                Box(
                    Modifier.width(if (on) 18.dp else 0.dp).height(3.dp).clip(RoundedCornerShape(2.dp))
                        .background(if (on) OceanBrush else androidx.compose.ui.graphics.SolidColor(CardEdge)),
                )
            }
        }
    }
}

@Composable
private fun NavBar(selected: Int, onSelect: (Int) -> Unit) {
    Row(
        // White bar with a Sand hairline on top (the mock-ups); Deep sea for the open tab, Muted ink for the rest.
        Modifier.fillMaxWidth().background(CardEdge).padding(top = 1.dp).background(CardBg).navigationBarsPadding()
            .padding(horizontal = 6.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceAround,
    ) {
        Tab.entries.forEachIndexed { i, t ->
            val on = i == selected
            val color by animateColorAsState(if (on) Cyan else Dim, tween(250), label = "nav")
            Column(
                Modifier.weight(1f).clip(RoundedCornerShape(14.dp))
                    .clickable(remember { MutableInteractionSource() }, null) { onSelect(i) }
                    .padding(vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                StrokeIcon(t.icon, color, Modifier.size(22.dp))
                Spacer(Modifier.height(2.dp))
                // 12 sp here only: five labels have to fit side by side ("Einstellungen" on a small phone).
                Text(
                    stringResource(t.label), color = color, fontSize = 12.sp, fontWeight = FontWeight.Bold,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(4.dp))
                Box(
                    Modifier.width(if (on) 18.dp else 0.dp).height(3.dp).clip(RoundedCornerShape(2.dp))
                        .background(if (on) OceanBrush else androidx.compose.ui.graphics.SolidColor(CardEdge)),
                )
            }
        }
    }
}
