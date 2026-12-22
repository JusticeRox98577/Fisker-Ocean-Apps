package com.justicemw.oceanlive

import android.Manifest
import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationListenerCompat
import com.justicemw.oceanlive.car.Alerts
import com.justicemw.oceanlive.car.Car
import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.Mode
import com.justicemw.oceanlive.car.Status
import com.justicemw.oceanlive.car.V12Watch
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * Keeps the Bluetooth connection alive while the screen is off or another app
 * (maps, Android Auto) is in front, and shows the live charge in the notification.
 */
class OceanService : Service() {
    private val scope = MainScope()
    private var locationListener: LocationListener? = null

    /** True when Android only allowed the service without the location type: no phone location then. */
    private var locationRefused = false

    /** The owner wants the phone's position in ABRP, allowed it, and the car is being read. */
    private var wantLocation = false

    /** The foreground-service type Android last accepted, or null while it has accepted none. */
    private var runningType: Int? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Car.init(this)
        startInForeground(Car.state.value)
        scope.launch {
            // Ticks so "next check in N min" counts down while watching the 12V.
            val tick = flow {
                while (true) {
                    emit(Unit)
                    delay(30_000)
                }
            }
            Car.state.combine(tick) { st, _ -> notificationText(st) }.distinctUntilChanged().collect {
                if (hasNotificationPermission()) {
                    try {
                        NotificationManagerCompat.from(this@OceanService).notify(ID, build(it))
                    } catch (_: SecurityException) {
                    }
                }
            }
        }
        scope.launch {
            // The permission is often allowed a moment after the switch is turned on. While Live the state
            // changes with every reading, so it is noticed within seconds.
            Car.settings.combine(Car.state) { s, st -> s.abrpEnabled && s.abrpLocation && st.status == Status.Live && hasLocationPermission() }
                .distinctUntilChanged()
                .collect { want ->
                    wantLocation = want
                    if (want) startLocation() else stopLocation()
                }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Asked to stop while Android was still starting it (see stop).
        if (gate.started()) {
            stopSelf()
            return START_NOT_STICKY
        }
        // No intent: Android closed the app and has now started the service again by itself.
        if (intent == null) restartedByAndroid()
        else if (intent.action == APP_OPENED) {
            startInForeground(Car.state.value)
            if (wantLocation) startLocation()
        }
        return START_STICKY
    }

    /** Carries on watching the 12V if that was cut off (the adapter only, never the car). Reading the car waits for the owner. */
    private fun restartedByAndroid() {
        OceanWidget.updateAll(this) // it would keep the old "Charging" otherwise
        if (runningType != null && Car.resumeWatch()) return
        Car.reportWatchCutOff()
        // Unless the owner opened the app in the meantime and it is using this service.
        if (Car.state.value.status == Status.Idle) stopSelf()
    }

    override fun onDestroy() {
        stopLocation()
        scope.cancel()
        super.onDestroy()
    }

    private fun startInForeground(state: CarState) {
        val attempts = ForegroundTypes.attempts(Build.VERSION.SDK_INT, hasLocationPermission() && Car.settings.value.abrpLocation)
        for ((i, type) in attempts.withIndex()) {
            try {
                ServiceCompat.startForeground(this, ID, build(notificationText(state)), type)
                runningType = type
                locationRefused = ForegroundTypes.locationRefused(attempts, type)
                if (i > 0) Log.i(TAG, "Started without the location type; phone location isn't sent to ABRP from the background")
                return
            } catch (e: Exception) {
                // Android 14+ can refuse the location type when started from the background
                // (ForegroundServiceStartNotAllowedException / SecurityException): try the next, smaller type.
                Log.w(TAG, "startForeground refused for type $type", e)
            }
        }
        // Android refused every type (e.g. started from the background on 12+). Without it the app still works while open.
        // Asking again for the location type later is different: the service then simply runs on as it was.
        if (runningType == null) stopSelf() else locationRefused = true
    }

    private fun build(text: Pair<String, String>) = NotificationCompat.Builder(this, Alerts.CHANNEL_SERVICE)
        .setSmallIcon(R.drawable.ic_stat_ocean)
        .setContentTitle(text.first)
        .setContentText(text.second)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(Alerts.openApp(this))
        .addAction(0, getString(R.string.disconnect), android.app.PendingIntent.getBroadcast(
            this, 1, Intent(this, StopReceiver::class.java),
            android.app.PendingIntent.FLAG_IMMUTABLE,
        ))
        .build()

    private fun notificationText(s: CarState): Pair<String, String> {
        val soc = s.snapshot.soc?.let { "${it.roundToInt()}%" }
        val appName = getString(R.string.app_name)
        val adapter = s.adapterName ?: getString(R.string.adapter_generic)
        return when (s.status) {
            Status.Live -> {
                val power = s.snapshot.powerKw
                val what = when (s.mode) {
                    Mode.Charging -> power?.let { getString(R.string.notif_charging_at, Format.n(it, 1)) } ?: getString(R.string.status_charging)
                    Mode.Driving -> getString(R.string.status_driving)
                    Mode.Parked -> getString(R.string.notif_connected)
                }
                (soc?.let { getString(R.string.notif_ocean_soc, it) } ?: appName) to what
            }
            Status.Watching -> {
                val title = if (s.watchUnreachable || s.watchAwake) getString(s.watchStatus)
                else s.snapshot.aux12v?.let { getString(R.string.notif_12v, Format.n(it, 2)) } ?: appName
                val next = s.nextCheckAt?.let { V12Watch.minutesUntil(it, System.currentTimeMillis()) }
                title to (next?.let { getString(R.string.notif_watching_next, it) } ?: getString(R.string.notif_watching))
            }
            Status.Reconnecting -> appName to getString(R.string.notif_reconnecting_to, adapter)
            else -> appName to getString(R.string.connecting_to, adapter)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startLocation() {
        if (locationListener != null || !hasLocationPermission()) return
        // Location was switched on or allowed after the service started: ask Android for the location type now,
        // or it stops giving positions as soon as the app leaves the screen.
        if (!ForegroundTypes.allowsLocation(Build.VERSION.SDK_INT, runningType)) startInForeground(Car.state.value)
        if (locationRefused) return
        val lm = getSystemService(LocationManager::class.java) ?: return
        // Not a lambda: before Android 11 the listener's other methods have no default, and Android calling one
        // (Location switched off, GPS status changed) would crash the app. The Compat version has them all.
        val listener = object : LocationListenerCompat {
            private var lastGpsAt: Long? = null

            override fun onLocationChanged(location: Location) {
                val now = SystemClock.elapsedRealtime()
                val gps = location.provider == LocationManager.GPS_PROVIDER
                if (!PhoneFixes.use(gps, now, lastGpsAt)) return
                if (gps) lastGpsAt = now
                Car.location = location
            }
        }
        locationListener = listener
        // Also while a provider is switched off: it starts by itself once the owner turns Location on.
        // GPS reports standing still too (0 m), so a stop at a light doesn't look like lost GPS.
        for ((provider, metres) in listOf(LocationManager.GPS_PROVIDER to 0f, LocationManager.NETWORK_PROVIDER to 10f)) {
            try {
                lm.requestLocationUpdates(provider, 5_000L, metres, listener, Looper.getMainLooper())
            } catch (_: Exception) { // this phone has no such provider
            }
        }
    }

    private fun stopLocation() {
        val listener = locationListener ?: return
        locationListener = null
        getSystemService(LocationManager::class.java)?.removeUpdates(listener)
        Car.location = null
    }

    private fun hasLocationPermission() =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun hasNotificationPermission() = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    companion object {
        private const val ID = 100
        private const val TAG = "OceanService"
        private const val APP_OPENED = "app_opened"
        private val gate = StartGate()

        fun start(context: Context) {
            try {
                ContextCompat.startForegroundService(context, Intent(context, OceanService::class.java))
                gate.starting()
            } catch (_: Exception) {
            }
        }

        /**
         * The app came on screen after the service was started without it (watching the 12V carried on by
         * itself). Android gives such a service no phone location, but does once it asks again from here.
         */
        fun appOpened(context: Context) {
            try {
                context.startService(Intent(context, OceanService::class.java).setAction(APP_OPENED))
            } catch (_: Exception) {
            }
        }

        /**
         * Stops the service. Android kills the app if a service is stopped between startForegroundService
         * and its notification showing, so then it stops itself as soon as it is up instead.
         */
        fun stop(context: Context) {
            if (gate.mayStopNow()) context.stopService(Intent(context, OceanService::class.java))
        }
    }
}

/**
 * Which foreground-service types to try, in order. The connected-device type keeps the Bluetooth
 * link alive; the location type is added only when the owner sends phone location to ABRP. When
 * Android refuses the location type (Android 14+ started from the background), the service falls
 * back to connected-device only and keeps running without phone location.
 */
internal object ForegroundTypes {
    const val CONNECTED_DEVICE = 0x10 // ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
    const val LOCATION = 0x08 // ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION

    fun attempts(sdk: Int, wantLocation: Boolean): List<Int> = when {
        sdk < 29 -> listOf(0)
        wantLocation -> listOf(CONNECTED_DEVICE or LOCATION, CONNECTED_DEVICE)
        else -> listOf(CONNECTED_DEVICE)
    }

    /** True when the location type was wanted ([attempts] tried it first) but the service runs without it. */
    fun locationRefused(attempts: List<Int>, started: Int): Boolean =
        attempts.first() and LOCATION != 0 && started and LOCATION == 0

    /** True when a service running as [type] (null: not in the foreground yet) may use the phone's location in the background. */
    fun allowsLocation(sdk: Int, type: Int?): Boolean = type != null && (sdk < 29 || type and LOCATION != 0)
}

/** Which phone positions go to ABRP: GPS, and the network's much rougher ones only when GPS has gone quiet. */
internal object PhoneFixes {
    const val GPS_QUIET_MS = 30_000L

    /** [lastGpsAt]: when GPS last gave a position, on the same clock as [now], or null if it hasn't yet. */
    fun use(gps: Boolean, now: Long, lastGpsAt: Long?): Boolean = gps || lastGpsAt == null || now - lastGpsAt > GPS_QUIET_MS
}

/** After an app update: carries on watching the 12V if the update cut it off (the adapter only, never the car). */
class UpdateReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        Car.init(context)
        if (!Car.resumeWatch()) Car.reportWatchCutOff()
    }
}

/** Puts off a stop that comes while the service is still starting. Pure, so it can be tested; main thread only. */
internal class StartGate {
    private var starting = false
    private var stopWhenUp = false

    /** Android accepted a start; the service isn't up yet. */
    fun starting() {
        starting = true
        stopWhenUp = false
    }

    /** False while the service is starting: it is told to stop once it is up. */
    fun mayStopNow(): Boolean {
        if (starting) stopWhenUp = true
        return !starting
    }

    /** The service is up. True when it should stop straight away. */
    fun started(): Boolean {
        starting = false
        return stopWhenUp.also { stopWhenUp = false }
    }
}

/** The notification's Disconnect button. */
class StopReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Car.init(context)
        Car.disconnect()
    }
}
