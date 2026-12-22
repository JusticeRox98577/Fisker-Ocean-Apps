package com.justicemw.oceanlive.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.justicemw.oceanlive.Format
import com.justicemw.oceanlive.R
import com.justicemw.oceanlive.rememberStrings
import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.EntryKind
import com.justicemw.oceanlive.car.HistoryEntry
import com.justicemw.oceanlive.car.ParkedDrain
import com.justicemw.oceanlive.car.ParkedDrains
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.car.Status
import com.justicemw.oceanlive.car.V12Log
import com.justicemw.oceanlive.car.V12Sample
import com.justicemw.oceanlive.car.capacitySamplesKwh
import com.justicemw.oceanlive.car.measuredCapacityKwh
import java.text.DateFormat
import java.util.Date
import kotlin.math.roundToInt

@Composable
fun BatteryScreen(
    state: CarState,
    settings: Settings,
    history: List<HistoryEntry>,
    parked: List<ParkedDrain>,
    v12: List<V12Sample>,
    onOpen12v: () -> Unit,
    onShareReport: (includeVin: Boolean) -> Unit,
) {
    val s = state.snapshot
    var askVin by remember { mutableStateOf(false) }
    val strings = rememberStrings()

    SectionTitle(stringResource(R.string.battery_health))
    Card(glow = Violet) {
        val measured = measuredCapacityKwh(history)
        val rated = settings.usableKwh
        val samples = capacitySamplesKwh(history).size
        if (measured != null && rated > 0) {
            val pct = measured / rated * 100
            Row(Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.battery_measured_capacity), color = Dim, modifier = Modifier.weight(1f))
                Text("${pct.roundToInt()}%", color = Ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(8.dp))
            MeterBar((pct / 100).toFloat(), Brush.linearGradient(listOf(Driftwood.Lagoon, Driftwood.SeaFoam)))
            Spacer(Modifier.height(10.dp))
            KeyValue(stringResource(R.string.battery_usable_now), Format.n(measured, 1) + " kWh")
            KeyValue(stringResource(R.string.rated_usable), Format.n(rated, 1) + " kWh")
            Text(pluralStringResource(R.plurals.battery_from_sessions, samples, samples) + " " + stringResource(R.string.battery_measure_note, 20),
                color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
        } else {
            Text(stringResource(R.string.not_measured_title), color = Ink, fontWeight = FontWeight.SemiBold)
            Text(stringResource(R.string.battery_health_explain, 20), color = Dim, fontSize = 13.sp)
        }
    }

    SectionTitle(stringResource(R.string.parked_drain))
    Card {
        val perDay = ParkedDrains.averagePerDay(parked)
        if (perDay != null) {
            Row(Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.average_per_day), color = Dim, modifier = Modifier.weight(1f))
                Text("${Format.n(perDay, 1)}%", color = Ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            }
            if (settings.usableKwh > 0) KeyValue(stringResource(R.string.battery_energy_per_day), stringResource(R.string.about_kwh, Format.n(perDay / 100 * settings.usableKwh, 1)))
            KeyValue(stringResource(R.string.time_measured), Format.span(parked.sumOf { it.hours }, strings))
            Text(pluralStringResource(R.plurals.battery_from_parked, parked.size, parked.size),
                color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
        } else {
            Text(stringResource(R.string.not_measured_title), color = Ink, fontWeight = FontWeight.SemiBold)
            Text(stringResource(R.string.battery_drain_explain),
                color = Dim, fontSize = 13.sp)
        }
    }

    SectionTitle(stringResource(R.string.v12_battery))
    Card(Modifier.clickable(onClick = onOpen12v), glow = if (state.status == Status.Watching) Violet else null) {
        val shown = shown12v(state, v12)
        Row(Modifier.fillMaxWidth()) {
            val label = stringResource(if (shown?.live == true) R.string.battery_now else R.string.last_reading)
            val at = shown?.time?.let { " · " + DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(it)) }.orEmpty()
            Text(label + at, color = Dim, modifier = Modifier.weight(1f))
            Text(shown?.let { Format.n(it.volts, 2) + " V" } ?: "—", color = Ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }
        shown?.source?.let { Text(stringResource(v12SourceLabel(it)), color = Dim, fontSize = 13.sp) }
        val rest = v12.lastOrNull { it.atRest }
        KeyValue(stringResource(R.string.v12_latest_resting), rest?.let { Format.n(it.volts, 2) + " V · " + stringResource(V12Log.restLabel(it.volts)) }, rest?.let { V12Chart.restColor(it.volts) } ?: Ink)
        if (state.status == Status.Watching) Text(stringResource(state.watchStatus), color = Violet, fontSize = 13.sp)
        Text(stringResource(R.string.battery_see_12v), color = Aqua, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp))
    }

    SectionTitle(stringResource(R.string.cells))
    Card {
        KeyValue(stringResource(R.string.highest), s.cellMax?.let { "${it.roundToInt()} mV" })
        KeyValue(stringResource(R.string.average), s.cellAvg?.let { "${it.roundToInt()} mV" })
        KeyValue(stringResource(R.string.lowest), s.cellMin?.let { "${it.roundToInt()} mV" })
        val spread = s.cellSpread
        if (spread != null) {
            Spacer(Modifier.height(8.dp))
            Row(Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.spread), color = Dim, modifier = Modifier.weight(1f))
                Text("${spread.roundToInt()} mV · ${stringResource(balanceLabel(spread))}", color = balanceColor(spread), fontWeight = FontWeight.SemiBold)
            }
            Spacer(Modifier.height(8.dp))
            MeterBar((spread / 150).toFloat(), Brush.linearGradient(listOf(Good, Warn, Bad)))
            Text(stringResource(R.string.battery_spread_note), color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp))
        }
    }

    SectionTitle(stringResource(R.string.temperatures))
    Card {
        KeyValue(stringResource(R.string.battery_highest), Format.temp(s.tempMax, settings))
        KeyValue(stringResource(R.string.battery_average), Format.temp(s.tempAvg, settings))
        KeyValue(stringResource(R.string.battery_lowest), Format.temp(s.tempMin, settings))
        KeyValue(stringResource(R.string.coolant_in), Format.temp(s.coolantIn, settings))
        KeyValue(stringResource(R.string.coolant_out), Format.temp(s.coolantOut, settings))
        s.tempAvg?.let {
            Spacer(Modifier.height(8.dp))
            Text(stringResource(tempAdvice(it)), color = Dim, fontSize = 13.sp)
        }
    }

    SectionTitle(stringResource(R.string.high_voltage))
    Card {
        KeyValue(stringResource(R.string.pack_voltage), s.packV?.let { Format.n(it, 1) + " V" })
        KeyValue(stringResource(R.string.pack_current), s.packA?.let { Format.n(it, 1) + " A" })
        KeyValue(stringResource(R.string.power), s.powerKw?.let { Format.n(it, 2) + " kW" })
        KeyValue(stringResource(R.string.isolation_resistance), s.isolation?.let { "${it.roundToInt()} kΩ" })
        state.vin?.let { KeyValue(stringResource(R.string.vin), it) }
    }

    val charges = history.filter { it.kind == EntryKind.Charge }
    if (charges.isNotEmpty()) {
        SectionTitle(stringResource(R.string.charging_totals))
        Card {
            KeyValue(stringResource(R.string.sessions), charges.size.toString())
            KeyValue(stringResource(R.string.energy_added), Format.n(charges.sumOf { it.kwh }, 0) + " kWh")
            KeyValue(stringResource(R.string.dc_fast_sessions), charges.count { it.fast }.toString())
        }
    }

    SectionTitle(stringResource(R.string.battery_report_section))
    Card {
        Text(stringResource(R.string.battery_report_explain), color = Dim, fontSize = 13.sp)
        Spacer(Modifier.height(12.dp))
        GhostButton(stringResource(R.string.battery_share_report), { if (state.vin == null) onShareReport(false) else askVin = true })
    }
    if (askVin) ShareVinDialog(onCancel = { askVin = false }) { includeVin ->
        askVin = false
        onShareReport(includeVin)
    }
}

/** The 12V reading on the Battery tab. [time] says when an earlier one ([live] false) was taken, if known. */
internal data class Shown12v(val volts: Double, val source: String?, val live: Boolean, val time: Long?)

/** A reading older than this is never "Now". The car is read every few seconds, a little slower with a slow adapter. */
private const val NOW_MS = 60_000L

/**
 * "Now" only while the car is being read and answering. The snapshot is kept when the connection ends and until
 * the next one gets its first reading (never, if the car is asleep), so its voltage can be hours old: then the
 * last reading is shown with its time.
 */
internal fun shown12v(state: CarState, v12: List<V12Sample>, now: Long = System.currentTimeMillis()): Shown12v? {
    val s = state.snapshot
    val saved = v12.lastOrNull()
    return when {
        s.aux12v != null && state.status == Status.Live && now - s.time < NOW_MS -> Shown12v(s.aux12v, s.aux12vSource, live = true, time = null)
        s.aux12v != null && state.watchedAt != null -> Shown12v(s.aux12v, s.aux12vSource, live = false, time = state.watchedAt)
        saved != null -> Shown12v(saved.volts, saved.source, live = false, time = saved.time)
        s.aux12v != null -> Shown12v(s.aux12v, s.aux12vSource, live = false, time = state.lastUpdate)
        else -> null
    }
}

private fun tempAdvice(c: Double) = when {
    c < 5 -> R.string.temp_cold
    c < 15 -> R.string.temp_cool
    c <= 40 -> R.string.temp_ok
    else -> R.string.temp_warm
}
