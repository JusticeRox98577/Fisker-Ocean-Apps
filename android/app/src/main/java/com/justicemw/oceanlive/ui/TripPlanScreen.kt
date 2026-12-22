package com.justicemw.oceanlive.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.background
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.justicemw.oceanlive.Format
import com.justicemw.oceanlive.R
import com.justicemw.oceanlive.Strings
import com.justicemw.oceanlive.car.Accounts
import com.justicemw.oceanlive.car.AlongCharger
import com.justicemw.oceanlive.car.Car
import com.justicemw.oceanlive.car.Place
import com.justicemw.oceanlive.car.RouteProfile
import com.justicemw.oceanlive.car.SavedTrip
import com.justicemw.oceanlive.car.Suggestion
import com.justicemw.oceanlive.car.TripApi
import com.justicemw.oceanlive.car.TripError
import com.justicemw.oceanlive.car.TripPlan
import com.justicemw.oceanlive.car.TripStatus
import com.justicemw.oceanlive.car.TripStop
import com.justicemw.oceanlive.rememberStrings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/** What the planner holds. Kept while the app runs, so closing and opening the page keeps the plan. */
internal class PlanState(
    /** Runs the planning and sending. Not the page's scope: closing the page must not lose the answer. */
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) {
    var owner: String? = null
    var fromMine by mutableStateOf(true)
    var origin by mutableStateOf<Place?>(null)
    var destination by mutableStateOf<Place?>(null)
    var profile by mutableStateOf(RouteProfile.Fastest)
    var startSoc by mutableIntStateOf(TripPlan.DEFAULT_START_SOC)
    var reserve by mutableIntStateOf(TripPlan.DEFAULT_RESERVE)
    var stops by mutableStateOf(listOf<TripStop>())
    var chargers by mutableStateOf(listOf<AlongCharger>())
    var result by mutableStateOf<Suggestion?>(null)
    /** The owner changed the suggested stops: battery changes keep them. */
    var custom by mutableStateOf(false)
    var swapIndex by mutableIntStateOf(-1)
    var fastOnly by mutableStateOf(true)
    var planning by mutableStateOf(false)
    var sending by mutableStateOf(false)
    var message by mutableStateOf<String?>(null)
    /** The trip as last sent (or opened from recent trips); edits go to it with If-Match. */
    var sent by mutableStateOf<SavedTrip?>(null)
    var sentAt by mutableStateOf(0L)
    var recent by mutableStateOf(listOf<SavedTrip>())
    var mapFailed by mutableStateOf(false)
    /** The server's copy after a "changed somewhere else" answer; the page opens it. */
    var conflict by mutableStateOf<SavedTrip?>(null)

    private var planJob: Job? = null
    private var planStop: TripApi.Stop? = null
    /** Whether the plan being worked out goes through the owner's stops. */
    var planningStops = false
        private set
    /** What [result] was planned with. */
    private var planned: Planned? = null

    private class Planned(val stops: List<TripStop>, val custom: Boolean, val startSoc: Int, val reserve: Int)

    /** Runs one plan, after a short [wait] so a few quick changes ask the server once. It replaces a plan still on its way. */
    fun startPlan(withStops: Boolean, wait: Long, stop: TripApi.Stop, run: suspend () -> Unit) {
        stopPlan()
        planStop = stop
        planningStops = withStops
        planning = true
        planJob = scope.launch {
            delay(wait)
            run()
        }
    }

    /** Drops a plan still on its way. */
    fun stopPlan() {
        planJob?.cancel()
        planJob = null
        // Closing a connection can touch the network, so not on the main thread.
        planStop?.let { s -> scope.launch(Dispatchers.IO) { s.stop() } }
        planStop = null
        planning = false
    }

    /** A plan came back (or failed): [ok] with the battery settings it was made for. */
    fun planDone(ok: Boolean, startSoc: Int, reserve: Int) {
        planStop = null
        planning = false
        if (ok) planned = Planned(stops, custom, startSoc, reserve)
    }

    /**
     * A change couldn't be planned: back to what [result] was planned with, so the page (and the trip sent) never mixes
     * new stops or battery settings with an old route. False when there was nothing to undo.
     */
    fun undoChange(): Boolean {
        val g = planned ?: return false
        if (stops == g.stops && custom == g.custom && startSoc == g.startSoc && reserve == g.reserve) return false
        stops = g.stops; custom = g.custom; startSoc = g.startSoc; reserve = g.reserve; swapIndex = -1
        return true
    }

    fun reset() {
        scope.coroutineContext.cancelChildren(); sending = false; conflict = null
        fromMine = true; origin = null; destination = null; profile = RouteProfile.Fastest
        startSoc = TripPlan.DEFAULT_START_SOC; reserve = TripPlan.DEFAULT_RESERVE
        clearResult(); sent = null; recent = emptyList(); message = null
    }

    fun clearResult() {
        stopPlan()
        stops = emptyList(); chargers = emptyList(); result = null; custom = false; swapIndex = -1; planned = null
        mapFailed = false
    }
}

/** How long to wait for more changes (stops, battery) before asking the server again. */
private const val SETTLE_MS = 700L

private val kept = PlanState()

/** Plain words for a failed call. */
private fun errorText(s: Strings, e: TripError): String = when (e.kind) {
    TripError.Kind.Offline -> s.get(R.string.plan_err_offline)
    TripError.Kind.SignIn -> s.get(R.string.plan_err_signin)
    TripError.Kind.NotEnabled -> s.get(R.string.plan_err_not_enabled)
    TripError.Kind.Conflict -> s.get(R.string.plan_err_conflict)
    TripError.Kind.Limit -> s.get(R.string.plan_err_limit)
    TripError.Kind.Gone -> s.get(R.string.plan_err_gone)
    // the server's own words for what was wrong with the request
    TripError.Kind.Invalid, TripError.Kind.Other -> e.message ?: s.get(R.string.plan_err_other, e.code)
}

private fun refusedText(s: Strings, why: TripPlan.Why): String = when (why) {
    TripPlan.Why.AlreadyStop -> s.get(R.string.plan_already_stop)
    TripPlan.Why.TooMany -> s.get(R.string.plan_too_many, TripPlan.MAX_STOPS)
    TripPlan.Why.Gone -> s.get(R.string.plan_gone)
}

private fun statusText(s: Strings, st: TripStatus): String = when (st) {
    TripStatus.Ready, TripStatus.Unknown -> s.get(R.string.plan_status_ready)
    TripStatus.PickedUp -> s.get(R.string.plan_status_picked)
    TripStatus.Started -> s.get(R.string.plan_status_started)
    TripStatus.Done -> s.get(R.string.plan_status_done)
    TripStatus.Dismissed -> s.get(R.string.plan_status_dismissed)
    TripStatus.Replaced -> s.get(R.string.plan_status_replaced)
}

private fun statusWord(s: Strings, st: TripStatus): String = when (st) {
    TripStatus.Ready, TripStatus.Unknown -> s.get(R.string.plan_word_waiting)
    TripStatus.PickedUp -> s.get(R.string.plan_word_picked)
    TripStatus.Started -> s.get(R.string.plan_word_started)
    TripStatus.Done -> s.get(R.string.plan_word_done)
    TripStatus.Dismissed -> s.get(R.string.plan_word_dismissed)
    TripStatus.Replaced -> s.get(R.string.plan_word_replaced)
}

private fun hasLocation(context: Context) =
    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

/** The phone's position: a recent fix if there is one, else one fresh fix (up to 15 s). Null without one. */
@SuppressLint("MissingPermission")
private suspend fun currentLocation(context: Context): Location? {
    if (!hasLocation(context)) return null
    val lm = context.getSystemService(LocationManager::class.java) ?: return null
    val now = System.currentTimeMillis()
    val recent = (Car.location?.let { listOf(it) }.orEmpty() + listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
        .mapNotNull { p -> runCatching { lm.getLastKnownLocation(p) }.getOrNull() })
        .filter { now - it.time < 10 * 60_000L }
        .maxByOrNull { it.time }
    if (recent != null) return recent
    val provider = listOf(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).firstOrNull { runCatching { lm.isProviderEnabled(it) }.getOrDefault(false) }
        ?: return null
    return withTimeoutOrNull(15_000) {
        suspendCancellableCoroutine { cont ->
            val cancel = androidx.core.os.CancellationSignal()
            cont.invokeOnCancellation { cancel.cancel() }
            runCatching {
                LocationManagerCompat.getCurrentLocation(lm, provider, cancel, ContextCompat.getMainExecutor(context)) { loc -> if (cont.isActive) cont.resume(loc) }
            }.onFailure { if (cont.isActive) cont.resume(null) }
        }
    }
}

/**
 * "Plan a trip": pick where to go, Fastest or Eco, see the route and the charging stops the car's own planner
 * would choose, swap/add/remove chargers, and send it to the car. Driftwood starts it by itself as soon as it's
 * on (with Undo on the car) and works out how far to charge at each stop. Same API as the /plan web page.
 */
@Composable
fun TripPlanScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    val strings = rememberStrings()
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val settings by Car.settings.collectAsState()
    val account by Accounts.state.collectAsState()
    val api = remember { TripApi({ Accounts.token }) }
    val p = kept
    val lifecycle = LocalLifecycleOwner.current.lifecycle

    // Another account: start fresh.
    val owner = account.account?.id ?: account.token
    if (p.owner != owner) { p.owner = owner; p.reset() }

    fun failed(e: TripError) {
        p.message = errorText(strings, e)
        // The gateway asks the same account server: if it says the session ended, check here too.
        if (e.kind == TripError.Kind.SignIn) scope.launch { Accounts.refresh(context) }
    }

    suspend fun loadRecent() {
        when (val r = withContext(Dispatchers.IO) { api.recent() }) {
            is TripApi.Result.Ok -> {
                p.recent = r.value
                p.sent = TripPlan.newest(p.sent, r.value)
            }
            is TripApi.Result.Failed -> if (p.recent.isEmpty() && r.error.kind != TripError.Kind.Offline) failed(r.error)
            TripApi.Result.NotModified -> {}
        }
    }

    /** The planner can suggest more stops than the car takes. None is left out: the page says so and doesn't send. */
    fun tooManyStops(): Boolean {
        if (p.stops.size <= TripPlan.MAX_STOPS) return false
        p.message = strings.get(R.string.plan_needs_more, p.stops.size, TripPlan.MAX_STOPS)
        return true
    }

    /** Asks the server's planner. withStops: route through the owner's stops instead of suggesting. */
    fun plan(withStops: Boolean, wait: Long = 0) {
        val from = p.origin ?: return
        val to = p.destination ?: return
        if (withStops && tooManyStops()) {
            p.stopPlan() // it was for the stops before this change
            return
        }
        p.message = null
        val soc = p.startSoc
        val reserve = p.reserve
        val includeChargers = !withStops || p.chargers.isEmpty()
        val body = TripPlan.suggestBody(from, to, p.profile, soc, reserve, if (withStops) p.stops else null, includeChargers)
        val stop = TripApi.Stop()
        p.startPlan(withStops, wait, stop) {
            when (val r = withContext(Dispatchers.IO) { api.suggest(body, stop) }) {
                is TripApi.Result.Ok -> {
                    val s = r.value
                    p.result = s
                    if (!withStops) p.custom = false
                    p.stops = s.stops
                    if (s.chargers.isNotEmpty() || !withStops) p.chargers = s.chargers
                    p.swapIndex = -1
                    p.planDone(ok = true, soc, reserve)
                    tooManyStops()
                }
                is TripApi.Result.Failed -> {
                    p.planDone(ok = false, soc, reserve)
                    val undone = p.undoChange()
                    failed(r.error)
                    if (undone) p.message = p.message + " " + strings.get(R.string.plan_change_undone)
                }
                TripApi.Result.NotModified -> p.planDone(ok = false, soc, reserve)
            }
        }
    }

    /** Battery at the start or the reserve changed. A plan still on its way was for the old value, so that one starts again too. */
    fun batteryChanged() {
        if (p.result != null || p.planning) plan(withStops = if (p.planning) p.planningStops else p.custom, wait = SETTLE_MS)
    }

    fun stopsChanged(c: TripPlan.Change) {
        when (c) {
            is TripPlan.Change.Refused -> p.message = refusedText(strings, c.why)
            is TripPlan.Change.Ok -> {
                p.message = null
                p.stops = c.stops
                p.custom = true
                p.swapIndex = -1
                plan(withStops = true, wait = SETTLE_MS)
            }
        }
    }

    /** Start, destination or route type changed: the old stops don't fit, so ask for new suggestions. */
    fun routeChanged() {
        p.clearResult()
        if (p.origin != null && p.destination != null) plan(withStops = false)
    }

    // The phone's position is being looked up. Only the page's: it stops when the page is closed or another start is chosen.
    var locating by remember { mutableStateOf<Job?>(null) }
    fun stopLocating() {
        locating?.cancel()
        locating = null
    }

    fun useMyLocation(then: () -> Unit = ::routeChanged) {
        stopLocating()
        p.fromMine = true
        locating = scope.launch {
            val loc = currentLocation(context)
            locating = null
            if (loc == null) {
                p.fromMine = false
                p.message = strings.get(R.string.plan_location_failed)
                return@launch
            }
            p.origin = Place(strings.get(R.string.plan_from_mine), loc.latitude, loc.longitude, mine = true)
            then()
        }
    }

    // What to do once the location is known: plan afresh, or (an opened trip) re-plan through its stops.
    var afterLocation by remember { mutableStateOf<(() -> Unit)?>(null) }
    val locationAsk = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.any { it }) useMyLocation(afterLocation ?: ::routeChanged) else {
            p.fromMine = false
            p.message = strings.get(R.string.plan_location_denied)
        }
    }

    fun chooseMine(then: () -> Unit = ::routeChanged) {
        if (hasLocation(context)) useMyLocation(then)
        else {
            afterLocation = then
            locationAsk.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }
    }

    /** "My location" is chosen, but the phone's position isn't known yet. */
    fun needsLocation() = p.fromMine && p.origin?.mine != true

    /** A new destination or route type: plan it, first finding the phone when the trip starts there. */
    fun newRoute() {
        if (p.destination != null && needsLocation()) { p.clearResult(); chooseMine() } else routeChanged()
    }

    fun openSaved(t: SavedTrip) {
        stopLocating()
        p.clearResult()
        p.sent = t
        p.sentAt = System.currentTimeMillis()
        p.fromMine = t.origin == null
        p.origin = t.origin
        p.destination = t.destination
        p.profile = t.profile
        p.startSoc = t.startSocPct ?: TripPlan.DEFAULT_START_SOC
        p.reserve = t.reservePct ?: TripPlan.DEFAULT_RESERVE
        p.stops = t.stops
        p.custom = true
        val replan = { plan(withStops = true) }
        if (t.origin == null) chooseMine(replan) else replan()
    }

    fun send() {
        val to = p.destination ?: return
        val r = p.result ?: return
        if (tooManyStops()) return
        val trip = TripPlan.buildTrip(p.origin, to, r.profileUsed, p.stops, p.startSoc, p.reserve, r.routeKm, r.routeMin)
        val editing = p.sent
        p.sending = true
        p.message = null
        p.scope.launch {
            val res = withContext(Dispatchers.IO) { api.sendOrUpdate(editing, trip) }
            p.sending = false
            when (res) {
                is TripApi.Result.Ok -> { p.sent = res.value; p.sentAt = System.currentTimeMillis(); loadRecent() }
                is TripApi.Result.Failed -> {
                    failed(res.error)
                    p.conflict = TripApi.conflictCopy(res.body)
                }
                TripApi.Result.NotModified -> {}
            }
        }
    }

    fun dismiss() {
        val t = p.sent ?: return
        p.scope.launch {
            when (val r = withContext(Dispatchers.IO) { api.dismiss(t.id, t.etag) }) {
                is TripApi.Result.Ok -> { p.sent = r.value; loadRecent() }
                is TripApi.Result.Failed -> {
                    failed(r.error)
                    if (r.error.kind == TripError.Kind.Gone) { p.sent = null; loadRecent() }
                    TripApi.conflictCopy(r.body)?.let { p.sent = it }
                }
                TripApi.Result.NotModified -> {}
            }
        }
    }

    fun delete(t: SavedTrip) {
        p.scope.launch {
            when (val r = withContext(Dispatchers.IO) { api.delete(t.id, t.etag) }) {
                is TripApi.Result.Ok -> {
                    if (p.sent?.id == t.id) p.sent = null
                    p.recent = p.recent.filterNot { it.id == t.id }
                }
                is TripApi.Result.Failed -> { failed(r.error); loadRecent() }
                TripApi.Result.NotModified -> {}
            }
        }
    }

    // Each time the page opens or comes back on screen: the car may have taken the trip since.
    LaunchedEffect(owner) { if (owner != null) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { loadRecent() } }
    // A map that couldn't load (a short drop in signal) gets another try.
    LaunchedEffect(Unit) { p.mapFailed = false }

    // Changed somewhere else meanwhile: open the server's copy.
    LaunchedEffect(p.conflict) {
        val copy = p.conflict ?: return@LaunchedEffect
        p.conflict = null
        openSaved(copy)
        p.message = strings.get(R.string.plan_err_conflict)
    }

    // Live status of the sent trip: every 5 s while the page is open, until it settles (or 20 minutes).
    val watching = p.sent?.takeIf { !it.status.settled }?.id
    LaunchedEffect(watching, p.sentAt) {
        val id = watching ?: return@LaunchedEffect
        while (System.currentTimeMillis() - p.sentAt < 20 * 60_000L) {
            delay(5_000)
            if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) continue
            val cur = p.sent?.takeIf { it.id == id } ?: return@LaunchedEffect
            when (val r = withContext(Dispatchers.IO) { api.get(id, cur.etag) }) {
                is TripApi.Result.Ok -> {
                    p.sent = r.value
                    p.recent = p.recent.map { if (it.id == id) r.value else it }
                    if (r.value.status.settled) return@LaunchedEffect
                }
                is TripApi.Result.Failed -> if (r.error.kind == TripError.Kind.Gone) { p.sent = null; return@LaunchedEffect }
                TripApi.Result.NotModified -> {}
            }
        }
    }

    Column(Modifier.fillMaxSize().navigationBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            Modifier.widthIn(max = 720.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 24.dp),
        ) {
            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "‹ " + stringResource(R.string.ask_back), color = Aqua, fontSize = 15.sp,
                    modifier = Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp))
                        .clickable(role = Role.Button, onClick = onBack).padding(vertical = 12.dp, horizontal = 4.dp),
                )
            }
            Text(
                stringResource(R.string.plan_title), color = Ink, fontSize = 28.sp, fontWeight = FontWeight.Bold,
                fontFamily = Sora, modifier = Modifier.semantics { heading() },
            )
            Text(stringResource(R.string.plan_entry_body), color = Dim, fontSize = 14.sp, modifier = Modifier.padding(top = 4.dp, start = 2.dp))

            // ── Where to ──
            SectionTitle(stringResource(R.string.plan_new_trip))
            Card {
                Text(stringResource(R.string.plan_from), color = Dim, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(stringResource(R.string.plan_from_mine), p.fromMine) { p.sent = null; chooseMine() }
                    FilterChip(stringResource(R.string.plan_from_other), !p.fromMine) {
                        stopLocating()
                        p.fromMine = false
                        if (p.origin?.mine == true) { p.origin = null; p.clearResult() }
                    }
                }
                if (p.fromMine) {
                    if (locating != null) Text(stringResource(R.string.plan_locating), color = Dim, fontSize = 13.sp)
                    else p.origin?.takeIf { it.mine }?.let { Text(stringResource(R.string.plan_from_mine_found), color = Dim, fontSize = 13.sp) }
                } else {
                    PlaceSearch(api, strings, near = p.destination, picked = p.origin?.takeIf { !it.mine }, onError = ::failed) {
                        p.origin = it; p.sent = null; focus.clearFocus(); routeChanged()
                    }
                }
                Spacer(Modifier.height(10.dp))
                Text(stringResource(R.string.plan_to), color = Dim, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                PlaceSearch(api, strings, near = p.origin, picked = p.destination, onError = ::failed) {
                    p.destination = it; p.sent = null; focus.clearFocus(); newRoute()
                }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(stringResource(R.string.plan_fastest), p.profile == RouteProfile.Fastest) {
                        if (p.profile != RouteProfile.Fastest) { p.profile = RouteProfile.Fastest; newRoute() }
                    }
                    FilterChip(stringResource(R.string.plan_eco), p.profile == RouteProfile.Eco) {
                        if (p.profile != RouteProfile.Eco) { p.profile = RouteProfile.Eco; newRoute() }
                    }
                }
                PercentSlider(stringResource(R.string.plan_start_soc, p.startSoc), p.startSoc, 5..100, { p.startSoc = it }, ::batteryChanged)
                PercentSlider(stringResource(R.string.plan_reserve, p.reserve), p.reserve, 5..40, { p.reserve = it }, ::batteryChanged)
                GradientButton(
                    stringResource(R.string.plan_go),
                    enabled = (p.origin != null || p.fromMine) && p.destination != null && !p.planning && locating == null,
                    onClick = { if (needsLocation()) chooseMine() else plan(withStops = false) }, modifier = Modifier.padding(top = 8.dp),
                )
            }

            p.message?.let { Text(it, color = Warn, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp, start = 4.dp)) }

            if (p.planning) {
                Row(Modifier.padding(top = 14.dp, start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp), color = Aqua, strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(if (p.custom) R.string.plan_working_stops else R.string.plan_working), fontSize = 14.sp, color = Dim)
                }
            }

            p.result?.let { r ->
                Summary(r, settings)
                if (!p.mapFailed) {
                    val points = remember(r.polyline) { TripPlan.decodePolyline6(r.polyline) }
                    Spacer(Modifier.height(10.dp))
                    TripMap(
                        Modifier.fillMaxWidth().height(280.dp).clip(RoundedCornerShape(20.dp)),
                        points, p.origin, p.destination, p.stops, p.chargers,
                        onPick = { key -> mapPick(p, key, ::stopsChanged) },
                        onFailed = { p.mapFailed = true },
                    )
                    Text(stringResource(R.string.plan_map_hint), color = Dim, fontSize = 12.sp, modifier = Modifier.padding(top = 4.dp, start = 4.dp))
                }
                StopsList(p, settings, strings, ::stopsChanged, onResuggest = { plan(withStops = false) })
                ChargersList(p, settings, ::stopsChanged)
                SendCard(p, strings, onSend = ::send, onDismiss = ::dismiss)
            }
            if (p.result == null) p.sent?.let { SendCard(p, strings, onSend = null, onDismiss = ::dismiss) }

            RecentTrips(p, settings, strings, onOpen = ::openSaved, onDelete = ::delete)
        }
    }
}

/** A tap on the map: a stop opens nothing (use the list); a charger is added, or used for the stop being swapped. */
private fun mapPick(p: PlanState, key: String, change: (TripPlan.Change) -> Unit) {
    val c = p.chargers.firstOrNull { TripPlan.keyOf(it) == key } ?: return
    if (TripPlan.stopNumber(p.stops, c) > 0) return
    change(if (p.swapIndex >= 0) TripPlan.swapStop(p.stops, p.swapIndex, c) else TripPlan.addStop(p.stops, c))
}

@Composable
private fun PlaceSearch(api: TripApi, strings: Strings, near: Place?, picked: Place?, onError: (TripError) -> Unit, onPick: (Place) -> Unit) {
    val scope = rememberCoroutineScope()
    var text by remember(picked) { mutableStateOf(picked?.name ?: "") }
    var results by remember { mutableStateOf<List<Pair<Place, String?>>?>(null) }
    var busy by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }
    var job by remember { mutableStateOf<Job?>(null) }
    fun search() {
        // Only when asked, never while typing (the geocoder's fair-use rule).
        if (text.trim().length < 2) { note = strings.get(R.string.plan_type_more); return }
        job?.cancel() // only the latest search counts
        busy = true; note = null
        job = scope.launch {
            val r = withContext(Dispatchers.IO) { api.search(text, near) }
            busy = false
            when (r) {
                is TripApi.Result.Ok -> { results = r.value; if (r.value.isEmpty()) note = strings.get(R.string.plan_nothing_found) }
                is TripApi.Result.Failed -> onError(r.error)
                TripApi.Result.NotModified -> {}
            }
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            text, { text = it.take(200) }, singleLine = true,
            placeholder = { Text(stringResource(R.string.plan_search_hint)) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { search() }),
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(8.dp))
        Box(
            Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(50)).clickable(role = Role.Button, enabled = !busy) { search() }
                .padding(horizontal = 12.dp, vertical = 12.dp),
            contentAlignment = Alignment.Center,
        ) {
            if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = Aqua, strokeWidth = 2.dp)
            else Text(stringResource(R.string.plan_search), color = Aqua, fontWeight = FontWeight.Bold)
        }
    }
    note?.let { Text(it, color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp)) }
    results?.forEach { (place, detail) ->
        Column(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp))
                .clickable(role = Role.Button) { job?.cancel(); busy = false; results = null; text = place.name; onPick(place) }
                .padding(vertical = 8.dp, horizontal = 4.dp),
        ) {
            Text(place.name, color = Ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            detail?.let { Text(it, color = Dim, fontSize = 13.sp) }
        }
    }
}

@Composable
private fun PercentSlider(label: String, value: Int, range: IntRange, onChange: (Int) -> Unit, onDone: () -> Unit) {
    Text(label, color = Ink, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp))
    Slider(
        value = value.toFloat(), onValueChange = { onChange(it.roundToInt()) }, onValueChangeFinished = onDone,
        valueRange = range.first.toFloat()..range.last.toFloat(),
        colors = SliderDefaults.colors(thumbColor = Aqua, activeTrackColor = Aqua, inactiveTrackColor = Bg),
    )
}

@Composable
private fun Summary(r: Suggestion, settings: com.justicemw.oceanlive.car.Settings) {
    SectionTitle(stringResource(R.string.plan_route))
    Card(glow = if (r.feasible) null else Warn) {
        Text(
            stringResource(R.string.plan_summary, Format.duration(r.routeMin.roundToLong()), Format.distance(r.routeKm, settings) ?: ""),
            color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold,
        )
        r.estChargeMin?.takeIf { it > 0 }?.let { Text(stringResource(R.string.plan_charging, Format.duration(it.toLong())), color = Dim, fontSize = 14.sp) }
        r.estTotalMin?.let { Text(stringResource(R.string.plan_total, Format.duration(it.toLong())), color = Dim, fontSize = 14.sp) }
        r.estArrivalPct?.let { Text(stringResource(R.string.plan_arrive, it), color = if (r.feasible) Dim else Warn, fontSize = 14.sp) }
        Text(stringResource(if (r.profileUsed == RouteProfile.Eco) R.string.plan_route_eco else R.string.plan_route_fastest), color = Dim, fontSize = 14.sp)
        if (!r.feasible) Text(stringResource(R.string.plan_not_enough), color = Warn, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp))
        if (r.notes.isNotEmpty()) {
            HorizontalDivider(Modifier.padding(vertical = 8.dp), color = CardEdge)
            r.notes.forEach { Text("• $it", color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 2.dp)) }
        }
    }
}

@Composable
private fun Num(n: Int, color: Color) {
    Box(Modifier.size(28.dp).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
        Text("$n", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun StopsList(p: PlanState, settings: com.justicemw.oceanlive.car.Settings, strings: Strings, change: (TripPlan.Change) -> Unit, onResuggest: () -> Unit) {
    SectionTitle(stringResource(R.string.plan_stops))
    Card {
        if (p.stops.isEmpty()) Text(stringResource(R.string.plan_no_stops), color = Dim, fontSize = 14.sp)
        p.stops.forEachIndexed { i, s ->
            if (i > 0) HorizontalDivider(Modifier.padding(vertical = 8.dp), color = CardEdge)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Num(i + 1, Driftwood.Coral)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(s.name, color = Ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    val detail = listOfNotNull(
                        s.kmFromStart?.let { strings.get(R.string.plan_from_start, Format.distance(it, settings) ?: "") },
                        s.kw?.let { "${it.roundToInt()} kW" },
                    ).joinToString(" · ")
                    if (detail.isNotEmpty()) Text(detail, color = Dim, fontSize = 13.sp)
                    val est = when {
                        s.estArrivePct != null && (s.estChargeMin ?: 0) > 0 -> strings.get(R.string.plan_stop_est, s.estArrivePct, Format.duration(s.estChargeMin!!.toLong()))
                        s.estArrivePct != null -> strings.get(R.string.plan_stop_est_arrive, s.estArrivePct)
                        else -> null
                    }
                    est?.let { Text(it, color = Aqua, fontSize = 13.sp) }
                }
            }
            Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                GhostButton(
                    stringResource(if (p.swapIndex == i) R.string.plan_swapping else R.string.plan_swap),
                    onClick = { p.swapIndex = if (p.swapIndex == i) -1 else i }, modifier = Modifier.weight(1f),
                )
                GhostButton(stringResource(R.string.plan_remove), onClick = { change(TripPlan.removeStop(p.stops, i)) }, modifier = Modifier.weight(1f), color = Dim)
            }
        }
        Text(stringResource(R.string.plan_car_decides), color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 10.dp))
        if (p.custom) GhostButton(stringResource(R.string.plan_suggest_again), onClick = onResuggest, modifier = Modifier.padding(top = 8.dp))
    }
}

@Composable
private fun ChargersList(p: PlanState, settings: com.justicemw.oceanlive.car.Settings, change: (TripPlan.Change) -> Unit) {
    SectionTitle(stringResource(R.string.plan_chargers))
    val swapping = p.stops.getOrNull(p.swapIndex)
    if (swapping != null) {
        Card(glow = Aqua) {
            Text(stringResource(R.string.plan_swap_hint, p.swapIndex + 1, swapping.name), color = Ink, fontSize = 14.sp)
            GhostButton(stringResource(R.string.cancel), onClick = { p.swapIndex = -1 }, modifier = Modifier.padding(top = 8.dp), color = Dim)
        }
        Spacer(Modifier.height(10.dp))
    }
    Card {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.plan_fast_only), color = Ink, fontSize = 14.sp, modifier = Modifier.weight(1f))
            Switch(
                checked = p.fastOnly, onCheckedChange = { p.fastOnly = it },
                colors = SwitchDefaults.colors(checkedTrackColor = Aqua, checkedThumbColor = OnPrimary, uncheckedTrackColor = Bg, uncheckedBorderColor = CardEdge),
            )
        }
        val rows = remember(p.chargers, p.stops, p.fastOnly) { TripPlan.chargerRows(p.chargers, p.stops, p.fastOnly) }
        // A long route has hundreds, and they aren't lazy (the whole page scrolls), so it starts with the first ones.
        var showAll by remember(p.chargers) { mutableStateOf(false) }
        if (rows.isEmpty()) {
            Text(stringResource(if (p.chargers.isEmpty()) R.string.plan_no_chargers else R.string.plan_no_fast), color = Dim, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp))
        }
        (if (showAll) rows else rows.take(CHARGERS_SHOWN)).forEach { (c, stop) ->
            key(TripPlan.keyOf(c)) {
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = CardEdge)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(c.name, color = if (c.usable) Ink else Dim, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        c.operator?.takeIf { it != c.name }?.let { Text(it, color = Dim, fontSize = 13.sp) }
                        val detail = listOfNotNull(
                            c.kmFromStart?.let { stringResource(R.string.plan_from_start, Format.distance(it, settings) ?: "") },
                            c.offRouteKm?.takeIf { it >= 0.1 }?.let { stringResource(R.string.plan_off_route, Format.distance(it, settings, 1) ?: "") },
                            c.kw?.let { "${it.roundToInt()} kW" },
                        ).joinToString(" · ")
                        if (detail.isNotEmpty()) Text(detail, color = Dim, fontSize = 13.sp)
                        if (!c.usable) Text(stringResource(R.string.plan_slow), color = Dim, fontSize = 13.sp)
                    }
                    Spacer(Modifier.width(8.dp))
                    when {
                        stop > 0 -> Column(horizontalAlignment = Alignment.End) {
                            Text(stringResource(R.string.plan_stop_n, stop), color = Driftwood.Coral, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                            SmallAction(stringResource(R.string.plan_remove), Dim) { change(TripPlan.removeStop(p.stops, stop - 1)) }
                        }
                        p.swapIndex >= 0 -> SmallAction(stringResource(R.string.plan_use_instead), Aqua) { change(TripPlan.swapStop(p.stops, p.swapIndex, c)) }
                        else -> SmallAction(stringResource(R.string.plan_add), if (p.stops.size >= TripPlan.MAX_STOPS) Dim else Aqua) { change(TripPlan.addStop(p.stops, c)) }
                    }
                }
            }
        }
        if (rows.size > CHARGERS_SHOWN) {
            TextButton(onClick = { showAll = !showAll }) {
                Text(if (showAll) stringResource(R.string.show_fewer) else stringResource(R.string.show_all, rows.size), color = Aqua, fontSize = 13.sp)
            }
        }
    }
}

private const val CHARGERS_SHOWN = 30

@Composable
private fun SmallAction(text: String, color: Color, onClick: () -> Unit) {
    Box(
        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(50)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) { Text(text, color = color, fontWeight = FontWeight.Bold, fontSize = 14.sp) }
}

@Composable
private fun SendCard(p: PlanState, strings: Strings, onSend: (() -> Unit)?, onDismiss: () -> Unit) {
    SectionTitle(stringResource(R.string.plan_send_title))
    Card {
        val sent = p.sent
        if (onSend != null) {
            GradientButton(
                stringResource(if (p.sending) R.string.plan_sending else if (sent != null) R.string.plan_send_changes else R.string.plan_send),
                enabled = !p.sending && !p.planning && p.destination != null,
                onClick = onSend,
            )
        }
        if (sent != null) {
            Text(sent.name, color = Ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = if (onSend != null) 10.dp else 0.dp))
            Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (!sent.status.settled) {
                    CircularProgressIndicator(Modifier.size(14.dp), color = Aqua, strokeWidth = 2.dp)
                    Spacer(Modifier.width(8.dp))
                }
                Text(statusText(strings, sent.status), color = if (sent.status == TripStatus.Started) Good else Dim, fontSize = 14.sp)
            }
            if (sent.status.canDismiss) {
                GhostButton(stringResource(R.string.plan_dont_start), onClick = onDismiss, modifier = Modifier.padding(top = 8.dp), color = Dim)
            } else if (sent.status.stopOnCar) {
                Text(stringResource(R.string.plan_stop_on_car), color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
            }
        } else {
            Text(stringResource(R.string.plan_send_note), color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp))
        }
    }
}

@Composable
private fun RecentTrips(p: PlanState, settings: com.justicemw.oceanlive.car.Settings, strings: Strings, onOpen: (SavedTrip) -> Unit, onDelete: (SavedTrip) -> Unit) {
    SectionTitle(stringResource(R.string.plan_recent))
    Card {
        if (p.recent.isEmpty()) Text(stringResource(R.string.plan_no_recent), color = Dim, fontSize = 14.sp)
        val now = System.currentTimeMillis()
        p.recent.forEachIndexed { i, t ->
            if (i > 0) HorizontalDivider(Modifier.padding(vertical = 8.dp), color = CardEdge)
            Text(t.name, color = Ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            val ago = DateUtils.getRelativeTimeSpanString(t.updated.coerceAtMost(now), now, DateUtils.MINUTE_IN_MILLIS).toString()
            val meta = listOfNotNull(
                statusWord(strings, t.status), ago,
                pluralStringResource(R.plurals.plan_stops_count, t.stops.size, t.stops.size),
                t.plannedKm?.let { Format.distance(it, settings) },
                t.plannedMin?.let { Format.duration(it.roundToLong()) },
            ).joinToString(" · ")
            Text(meta, color = Dim, fontSize = 13.sp)
            Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                GhostButton(stringResource(R.string.plan_open), onClick = { onOpen(t) }, modifier = Modifier.weight(1f))
                GhostButton(stringResource(R.string.plan_delete), onClick = { onDelete(t) }, modifier = Modifier.weight(1f), color = Dim)
            }
        }
    }
}
