package com.justicemw.oceanlive.ui

import android.annotation.SuppressLint
import android.graphics.PointF
import android.view.MotionEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.justicemw.oceanlive.car.AlongCharger
import com.justicemw.oceanlive.car.NovaPhone
import com.justicemw.oceanlive.car.Place
import com.justicemw.oceanlive.car.TripPlan
import com.justicemw.oceanlive.car.TripStop
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.sources.GeoJsonSource

/**
 * The trip on a map: the route line, start and end, numbered stops (coral) and the chargers along the
 * route (teal dots; grey when slow or the power isn't listed). Tapping a charger or stop calls [onPick]
 * with its key ([TripPlan.keyOf]). Ocean Live's own map style from the gateway where its tiles are (no key
 * needed), else OpenFreeMap ([TripMapStyle]); if none loads, [onFailed] hides the map and the lists still work.
 */
@SuppressLint("ClickableViewAccessibility")
@Composable
fun TripMap(
    modifier: Modifier,
    points: List<Pair<Double, Double>>,
    origin: Place?,
    destination: Place?,
    stops: List<TripStop>,
    chargers: List<AlongCharger>,
    onPick: (String) -> Unit,
    onFailed: () -> Unit,
) {
    val context = LocalContext.current
    val night = Driftwood.night
    var map by remember { mutableStateOf<MapLibreMap?>(null) }
    var style by remember { mutableStateOf<Style?>(null) }
    val pick by rememberUpdatedState(onPick)
    val failed by rememberUpdatedState(onFailed)
    val colors = remember(night) {
        MapColors(route = Primary.toArgb(), casing = Bg.toArgb(), stop = Driftwood.Coral.toArgb(), charger = Driftwood.Lagoon.toArgb(),
            slow = Dim.toArgb(), start = Good.toArgb(), end = Driftwood.DeepSea.toArgb(), ring = Driftwood.Shell.toArgb())
    }
    val view = remember {
        MapLibre.getInstance(context.applicationContext)
        MapView(context).apply {
            onCreate(null)
            // Inside a scrolling page: the map keeps its own drags.
            setOnTouchListener { v, e ->
                if (e.actionMasked == MotionEvent.ACTION_DOWN) v.parent?.requestDisallowInterceptTouchEvent(true)
                false
            }
            // The gateway's style list (as the web planner reads it): our own style only where our tiles are, else
            // OpenFreeMap's worldwide one (loaded straight from its CDN). A style that fails to load: the next one.
            val styles = java.util.ArrayDeque<String>()
            fun loadNext(m: MapLibreMap) {
                val url = styles.pollFirst() ?: return failed()
                m.setStyle(Style.Builder().fromUri(url)) { s ->
                    addLayers(s, colors)
                    style = s
                }
            }
            addOnDidFailLoadingMapListener { map?.let { loadNext(it) } ?: failed() }
            getMapAsync { m ->
                m.uiSettings.isRotateGesturesEnabled = false
                m.uiSettings.isTiltGesturesEnabled = false
                m.uiSettings.isAttributionEnabled = true
                m.uiSettings.isLogoEnabled = false
                val near = (origin?.let { it.lat to it.lon }) ?: points.firstOrNull()
                val main = android.os.Handler(android.os.Looper.getMainLooper())
                Thread {
                    val list = TripMapStyle.fetchList(TripMapStyle.listUrl(NovaPhone.BASE, near?.first, near?.second))
                    main.post {
                        styles.clear(); styles.addAll(TripMapStyle.candidates(list, night))
                        loadNext(m)
                    }
                }.start()
                m.addOnMapClickListener { at ->
                    val pt: PointF = m.projection.toScreenLocation(at)
                    val hit = m.queryRenderedFeatures(pt, STOPS_LAYER, CHARGERS_LAYER).firstOrNull()
                    val key = hit?.getStringProperty("key")
                    if (key != null) { pick(key); true } else false
                }
                map = m
            }
        }
    }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, view) {
        val obs = LifecycleEventObserver { _, e ->
            when (e) {
                Lifecycle.Event.ON_START -> view.onStart()
                Lifecycle.Event.ON_RESUME -> view.onResume()
                Lifecycle.Event.ON_PAUSE -> view.onPause()
                Lifecycle.Event.ON_STOP -> view.onStop()
                else -> {}
            }
        }
        lifecycle.addObserver(obs)
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) view.onStart()
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) view.onResume()
        onDispose {
            lifecycle.removeObserver(obs)
            runCatching { view.onPause() }; runCatching { view.onStop() }; runCatching { view.onDestroy() }
        }
    }

    AndroidView(factory = { view }, modifier = modifier)

    // The data, whenever it or the style changes.
    LaunchedEffect(style, points, stops, chargers, origin, destination) {
        val s = style ?: return@LaunchedEffect
        s.getSourceAs<GeoJsonSource>(ROUTE_SRC)?.setGeoJson(line(points))
        s.getSourceAs<GeoJsonSource>(CHARGERS_SRC)?.setGeoJson(collection(chargers.filter { TripPlan.stopNumber(stops, it) == 0 }.map {
            point(it.lat, it.lon, JSONObject().put("key", TripPlan.keyOf(it)).put("slow", !it.usable))
        }))
        s.getSourceAs<GeoJsonSource>(STOPS_SRC)?.setGeoJson(collection(stops.mapIndexed { i, st ->
            point(st.lat, st.lon, JSONObject().put("key", TripPlan.keyOf(st)).put("n", i + 1))
        }))
        s.getSourceAs<GeoJsonSource>(ENDS_SRC)?.setGeoJson(collection(listOfNotNull(
            origin?.let { point(it.lat, it.lon, JSONObject().put("end", false)) },
            destination?.let { point(it.lat, it.lon, JSONObject().put("end", true)) },
        )))
    }
    // Fit the camera when a new route arrives (not on every stop change, so the owner's zoom stays).
    LaunchedEffect(map, points.firstOrNull(), points.lastOrNull(), points.size / 50) {
        val m = map ?: return@LaunchedEffect
        val all = points.ifEmpty { listOfNotNull(origin?.let { it.lat to it.lon }, destination?.let { it.lat to it.lon }) }
        if (all.size >= 2) {
            val b = LatLngBounds.Builder()
            all.forEach { b.include(LatLng(it.first, it.second)) }
            runCatching { m.moveCamera(CameraUpdateFactory.newLatLngBounds(b.build(), 60)) }
        } else if (all.size == 1) {
            m.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(all[0].first, all[0].second), 10.0))
        }
    }
}

private data class MapColors(val route: Int, val casing: Int, val stop: Int, val charger: Int, val slow: Int, val start: Int, val end: Int, val ring: Int)

private const val ROUTE_SRC = "plan-route"
private const val CHARGERS_SRC = "plan-chargers"
private const val STOPS_SRC = "plan-stops"
private const val ENDS_SRC = "plan-ends"
private const val CHARGERS_LAYER = "plan-chargers-dots"
private const val STOPS_LAYER = "plan-stops-dots"

private fun addLayers(s: Style, c: MapColors) {
    s.addSource(GeoJsonSource(ROUTE_SRC))
    s.addSource(GeoJsonSource(CHARGERS_SRC))
    s.addSource(GeoJsonSource(STOPS_SRC))
    s.addSource(GeoJsonSource(ENDS_SRC))
    s.addLayer(LineLayer("plan-route-casing", ROUTE_SRC).withProperties(
        PropertyFactory.lineColor(c.casing), PropertyFactory.lineWidth(8f),
        PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
    ))
    s.addLayer(LineLayer("plan-route-line", ROUTE_SRC).withProperties(
        PropertyFactory.lineColor(c.route), PropertyFactory.lineWidth(5f),
        PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
    ))
    s.addLayer(CircleLayer(CHARGERS_LAYER, CHARGERS_SRC).withProperties(
        PropertyFactory.circleRadius(6f),
        PropertyFactory.circleColor(Expression.switchCase(Expression.get("slow"), Expression.color(c.slow), Expression.color(c.charger))),
        PropertyFactory.circleStrokeColor(c.ring), PropertyFactory.circleStrokeWidth(1.5f),
    ))
    s.addLayer(CircleLayer("plan-ends-dots", ENDS_SRC).withProperties(
        PropertyFactory.circleRadius(8f),
        PropertyFactory.circleColor(Expression.switchCase(Expression.get("end"), Expression.color(c.end), Expression.color(c.start))),
        PropertyFactory.circleStrokeColor(c.ring), PropertyFactory.circleStrokeWidth(2.5f),
    ))
    s.addLayer(CircleLayer(STOPS_LAYER, STOPS_SRC).withProperties(
        PropertyFactory.circleRadius(10f), PropertyFactory.circleColor(c.stop),
        PropertyFactory.circleStrokeColor(c.ring), PropertyFactory.circleStrokeWidth(2.5f),
    ))
}

private fun point(lat: Double, lon: Double, props: JSONObject) = JSONObject().put("type", "Feature")
    .put("geometry", JSONObject().put("type", "Point").put("coordinates", JSONArray().put(lon).put(lat)))
    .put("properties", props)

private fun collection(features: List<JSONObject>) = JSONObject().put("type", "FeatureCollection").put("features", JSONArray(features)).toString()

private fun line(points: List<Pair<Double, Double>>): String {
    if (points.size < 2) return collection(emptyList())
    val coords = JSONArray()
    TripPlan.thin(points).forEach { coords.put(JSONArray().put(it.second).put(it.first)) }
    return collection(listOf(JSONObject().put("type", "Feature").put("properties", JSONObject())
        .put("geometry", JSONObject().put("type", "LineString").put("coordinates", coords))))
}
