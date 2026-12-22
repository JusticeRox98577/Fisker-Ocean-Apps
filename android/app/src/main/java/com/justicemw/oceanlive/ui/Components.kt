package com.justicemw.oceanlive.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import com.justicemw.oceanlive.R
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// ── Palette: Driftwood (brand/driftwood.md) ────────────────────────
// Day: Shell and white grounds with Ink text. Night (the phone's dark theme): the brand's night ground,
// cards and text. MainActivity sets [Driftwood.night] from the configuration before drawing anything; a
// theme change recreates the activity, so plain getters are enough and work in draw code too.
// The old names stay so every screen keeps compiling. Roles: Aqua = main accent (Lagoon, darkened so it
// reads as text), Cyan = Deep sea, Violet = Driftwood brown, Good/Warn/Bad = readable status colours.
// All text colours keep at least 4.5:1 on white and Shell (day) and on the night cards.
object Driftwood {
    @Volatile var night = false

    // Brand colours, the same day and night.
    val DeepSea = Color(0xFF0B4F6C)
    val Lagoon = Color(0xFF2C8FA6)
    val SeaFoam = Color(0xFF7FD6CB)
    val Sunshine = Color(0xFFFFC861)
    val Coral = Color(0xFFFF7A59)
    val Sand = Color(0xFFF3DCB0)
    val Shell = Color(0xFFFBF4E6)
}

private fun dn(day: Long, night: Long) = Color(if (Driftwood.night) night else day)

/** Page ground. */
val Bg: Color get() = dn(0xFFFBF4E6, 0xFF062A3A)
val BgTop: Color get() = Bg
/** Cards. */
val CardBg: Color get() = dn(0xFFFFFFFF, 0xFF0D3B4F)
/** Card outlines and hairlines. */
val CardEdge: Color get() = dn(0xFFEAD9B8, 0xFF145068)
/** Empty part of rings and bars, inset boxes. */
val Track: Color get() = dn(0xFFEFE3CB, 0xFF145068)
/** Body text (Ink) and secondary text (Muted ink). */
val Ink: Color get() = dn(0xFF0E2A36, 0xFFEAF6F5)
val Dim: Color get() = dn(0xFF4B6B77, 0xFFA9CDD2)
val Aqua: Color get() = dn(0xFF186A7F, 0xFF7FD6CB)
val Cyan: Color get() = dn(0xFF0B4F6C, 0xFF8FD6EE)
val Violet: Color get() = dn(0xFF7A5A22, 0xFFF3DCB0)
val Good: Color get() = dn(0xFF1D7A5F, 0xFF6FDCA8)
val Warn: Color get() = dn(0xFF9A6200, 0xFFFFC861)
val Bad: Color get() = dn(0xFFB5432A, 0xFFFF7A59)
/** Fill of primary buttons and badges, and the text on them. */
val Primary: Color get() = dn(0xFF0B4F6C, 0xFF7FD6CB)
val OnPrimary: Color get() = dn(0xFFFBF4E6, 0xFF062A3A)
/** The panel that carries text over the beach scene. */
val Panel: Color get() = if (Driftwood.night) Color(0xE6062A3A) else Color(0xEDFBF4E6)

/** Primary fills: solid Deep sea (Sea foam at night). The name stays from the old gradient. */
val OceanBrush: Brush get() = SolidColor(Primary)
val ChargeBrush: Brush get() = Brush.linearGradient(listOf(Good, Driftwood.SeaFoam))

// ── Type: Sora for headings and big numbers, Nunito Sans for everything else (bundled in res/font) ──
val Sora = FontFamily(
    Font(R.font.sora_semibold, FontWeight.SemiBold),
    Font(R.font.sora_bold, FontWeight.Bold),
)
val NunitoSans = FontFamily(
    Font(R.font.nunito_sans_regular, FontWeight.Normal),
    Font(R.font.nunito_sans_semibold, FontWeight.Medium),
    Font(R.font.nunito_sans_semibold, FontWeight.SemiBold),
    Font(R.font.nunito_sans_bold, FontWeight.Bold),
)

/** Material typography with Nunito Sans everywhere, so every Text without its own font gets it. */
fun driftwoodTypography(): Typography = Typography().run {
    copy(
        displayLarge = displayLarge.copy(fontFamily = Sora), displayMedium = displayMedium.copy(fontFamily = Sora),
        displaySmall = displaySmall.copy(fontFamily = Sora), headlineLarge = headlineLarge.copy(fontFamily = Sora),
        headlineMedium = headlineMedium.copy(fontFamily = Sora), headlineSmall = headlineSmall.copy(fontFamily = Sora),
        titleLarge = titleLarge.copy(fontFamily = Sora), titleMedium = titleMedium.copy(fontFamily = NunitoSans),
        titleSmall = titleSmall.copy(fontFamily = NunitoSans), bodyLarge = bodyLarge.copy(fontFamily = NunitoSans),
        bodyMedium = bodyMedium.copy(fontFamily = NunitoSans), bodySmall = bodySmall.copy(fontFamily = NunitoSans),
        labelLarge = labelLarge.copy(fontFamily = NunitoSans), labelMedium = labelMedium.copy(fontFamily = NunitoSans),
        labelSmall = labelSmall.copy(fontFamily = NunitoSans),
    )
}

/**
 * True when the app window is wider than it is tall: a phone turned sideways, a tablet,
 * or the app in split screen under another app on the car's display.
 */
val LocalLandscape = compositionLocalOf { false }

/** Screen background: plain Shell (night ground at night). */
val BackgroundBrush: Brush get() = SolidColor(Bg)

@Composable
fun Card(modifier: Modifier = Modifier, glow: Color? = null, content: @Composable ColumnScope.() -> Unit) {
    val edge by animateColorAsState(glow?.copy(alpha = 0.45f) ?: CardEdge, tween(600), label = "edge")
    Column(
        modifier.fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(CardBg)
            .border(1.dp, edge, RoundedCornerShape(20.dp))
            .padding(16.dp),
        content = content,
    )
}

@Composable
fun SectionTitle(text: String, compact: Boolean = false) {
    Text(
        text, color = Ink, fontSize = if (compact) 16.sp else 18.sp, fontWeight = FontWeight.Bold, fontFamily = Sora,
        modifier = Modifier.padding(top = if (compact) 12.dp else 22.dp, bottom = if (compact) 6.dp else 10.dp, start = 4.dp)
            .semantics { heading() },
    )
}

/** Text that slides up/down when its value changes. */
@Composable
fun RollingText(text: String, color: Color = Ink, size: TextUnit = 20.sp, weight: FontWeight = FontWeight.SemiBold) {
    AnimatedContent(
        targetState = text,
        transitionSpec = {
            (slideInVertically(tween(260)) { it / 2 } + fadeIn(tween(260))) togetherWith
                (slideOutVertically(tween(200)) { -it / 2 } + fadeOut(tween(200)))
        },
        label = "rolling",
    ) { Text(it, color = color, fontSize = size, fontWeight = if (weight == FontWeight.Medium) FontWeight.SemiBold else weight, fontFamily = Sora) }
}

/**
 * A small stat tile. With [onClick] it becomes a toggle: [selected] tints it with its accent.
 * [compact] tiles use less padding and smaller text, for short landscape windows.
 */
@Composable
fun Tile(
    label: String, value: String?, modifier: Modifier, caption: String? = null, accent: Color = Aqua, captionColor: Color = Dim,
    selected: Boolean = false, onClick: (() -> Unit)? = null, compact: Boolean = false,
) {
    val edge by animateColorAsState(if (selected) accent.copy(alpha = 0.7f) else CardEdge, tween(300), label = "tileEdge")
    val fill by animateColorAsState(if (selected) accent.copy(alpha = 0.12f) else Color.Transparent, tween(300), label = "tileFill")
    Column(
        modifier.clip(RoundedCornerShape(20.dp))
            .background(CardBg)
            .background(fill)
            .border(1.dp, edge, RoundedCornerShape(20.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(if (compact) 9.dp else 14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(accent))
            Spacer(Modifier.width(6.dp))
            if (compact) Text(label, color = Dim, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            else Text(label, color = Dim, fontSize = 13.sp)
        }
        Spacer(Modifier.height(if (compact) 3.dp else 6.dp))
        RollingText(value ?: "—", size = if (compact) 17.sp else 20.sp)
        if (caption != null) {
            if (compact) Text(caption, color = captionColor, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            else Text(caption, color = captionColor, fontSize = 13.sp)
        }
    }
}

@Composable
fun TileRow(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), content = content)
}

/** Tiles laid out [columns] per row; a short last row keeps the same tile width. */
@Composable
fun TileGrid(columns: Int, tiles: List<@Composable (Modifier) -> Unit>, gap: Dp = 10.dp) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap)) {
        tiles.chunked(columns.coerceAtLeast(1)).forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(gap)) {
                row.forEach { it(Modifier.weight(1f)) }
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
fun KeyValue(key: String, value: String?, valueColor: Color = Ink) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(key, color = Dim, fontSize = 14.sp, modifier = Modifier.weight(1f))
        RollingText(value ?: "—", valueColor, 14.sp, FontWeight.Medium)
    }
}

/**
 * A small rounded pill, e.g. "Charging · DC". Drawn on the solid card ground with a thin status-coloured
 * edge, never on a tint of its own colour, so the label keeps at least 4.5:1 on Shell, white and at night.
 */
@Composable
fun Pill(text: String, color: Color, pulse: Boolean = false) {
    // Read only while drawing the dot, so pulsing redraws the dot and doesn't rebuild the pill on every frame.
    val pulsing = if (pulse) {
        rememberInfiniteTransition(label = "pill")
            .animateFloat(0.45f, 1f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "pillAlpha")
    } else null
    Row(
        Modifier.clip(RoundedCornerShape(50)).background(CardBg)
            .border(1.dp, color.copy(alpha = 0.55f), RoundedCornerShape(50))
            .padding(horizontal = 12.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(7.dp).graphicsLayer { alpha = pulsing?.value ?: 1f }.clip(CircleShape).background(color))
        Spacer(Modifier.width(7.dp))
        Text(text, color = color, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

/**
 * The charge ring: a gradient arc that eases to the new value, with a soft
 * glow, a rotating shimmer while charging and a gentle breathing while driving.
 */
@Composable
fun SocRing(soc: Double?, charging: Boolean, live: Boolean, size: Dp = 230.dp, center: @Composable () -> Unit) {
    val target = ((soc ?: 0.0) / 100).coerceIn(0.0, 1.0).toFloat()
    val sweep by animateFloatAsState(target, tween(1200, easing = FastOutSlowInEasing), label = "sweep")
    // Each runs only while it shows, and is read only while drawing: a still ring asks for no new frames.
    val spinning = if (charging) {
        rememberInfiniteTransition(label = "ringSpin")
            .animateFloat(0f, 360f, infiniteRepeatable(tween(2600, easing = LinearEasing)), label = "spin")
    } else null
    val breathing = if (live) {
        rememberInfiniteTransition(label = "ringBreathe")
            .animateFloat(0.55f, 1f, infiniteRepeatable(tween(1800), RepeatMode.Reverse), label = "breathe")
    } else null
    val low = soc != null && soc < 20
    val colors = when {
        charging -> listOf(Good, Aqua, Good)
        low -> listOf(Driftwood.Coral, Driftwood.Sunshine, Driftwood.Coral)
        else -> listOf(Driftwood.Lagoon, Driftwood.SeaFoam, Driftwood.Lagoon)
    }

    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val stroke = 18.dp.toPx()
            val inset = stroke / 2 + 8.dp.toPx()
            val arc = Size(this.size.width - inset * 2, this.size.height - inset * 2)
            val topLeft = Offset(inset, inset)
            // Track.
            drawArc(Track, 135f, 270f, false, topLeft, arc, style = Stroke(stroke, cap = StrokeCap.Round))
            if (soc == null) return@Canvas
            val brush = Brush.sweepGradient(colors)
            val spin = spinning?.value ?: 0f
            val glowAlpha = breathing?.let { it.value * 0.35f } ?: 0.15f
            rotate(spin) {
                // Soft glow under the arc.
                drawArc(brush, 135f - spin, 270f * sweep, false, topLeft, arc,
                    alpha = glowAlpha, style = Stroke(stroke * 2.2f, cap = StrokeCap.Round))
            }
            drawArc(brush, 135f, 270f * sweep, false, topLeft, arc, style = Stroke(stroke, cap = StrokeCap.Round))
            if (charging) {
                // A bright dot travels along the filled part while charging.
                val angle = Math.toRadians((135.0 + 270.0 * sweep * (spin / 360f)))
                val r = arc.width / 2
                val c = Offset(this.size.width / 2, this.size.height / 2)
                drawCircle(Driftwood.Shell.copy(alpha = 0.9f), stroke * 0.28f,
                    Offset(c.x + r * Math.cos(angle).toFloat(), c.y + r * Math.sin(angle).toFloat()))
            }
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) { center() }
    }
}

/** Animated horizontal bar. */
@Composable
fun MeterBar(fraction: Float, brush: Brush = OceanBrush) {
    val f by animateFloatAsState(fraction.coerceIn(0.02f, 1f), tween(900, easing = FastOutSlowInEasing), label = "bar")
    Box(Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)).background(Track)) {
        Box(Modifier.fillMaxWidth(f).height(8.dp).clip(RoundedCornerShape(4.dp)).background(brush))
    }
}

/** A rounded filter chip, e.g. "All · Drives · Charges". */
@Composable
fun FilterChip(text: String, selected: Boolean, onClick: () -> Unit) {
    val fill by animateColorAsState(if (selected) Aqua.copy(alpha = 0.18f) else Color.Transparent, tween(250), label = "chipFill")
    val edge by animateColorAsState(if (selected) Aqua else CardEdge, tween(250), label = "chipEdge")
    // The outer box is the 48 dp touch target; the visible chip inside keeps its size. The tint sits on the
    // card ground (not straight on the page), so selected Aqua text stays above 4.5:1.
    Box(
        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(50)).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.clip(RoundedCornerShape(50))
                .background(CardBg)
                .background(fill)
                .border(1.dp, edge, RoundedCornerShape(50))
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) { Text(text, color = if (selected) Aqua else Dim, fontSize = 14.sp, fontWeight = FontWeight.Bold) }
    }
}

/** A row of chips where one is selected. */
@Composable
fun Chips(labels: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        labels.forEachIndexed { i, label -> FilterChip(label, i == selected) { onSelect(i) } }
    }
}

/** Gradient-filled primary button. */
@Composable
fun GradientButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, brush: Brush = OceanBrush) {
    Box(
        modifier.fillMaxWidth().height(52.dp).clip(RoundedCornerShape(50))
            .background(if (enabled) brush else SolidColor(Track))
            .then(if (enabled) Modifier.clickable(onClick = onClick) else Modifier),
        contentAlignment = Alignment.Center,
    ) { Text(text, color = if (enabled) OnPrimary else Dim, fontWeight = FontWeight.Bold, fontSize = 16.sp) }
}

@Composable
fun GhostButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = Aqua) {
    Box(
        modifier.fillMaxWidth().height(48.dp).clip(RoundedCornerShape(50))
            .background(CardBg)
            .border(1.5.dp, color.copy(alpha = 0.55f), RoundedCornerShape(50))
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Text(text, color = color, fontWeight = FontWeight.Bold) }
}
