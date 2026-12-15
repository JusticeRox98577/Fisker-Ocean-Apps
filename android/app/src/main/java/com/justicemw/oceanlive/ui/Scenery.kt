package com.justicemw.oceanlive.ui

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.clearAndSetSemantics
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * The Driftwood beach scene (brand/driftwood.md): a sky gradient, the sun with a 25% halo, three smooth
 * wave bands and a sand strip along the bottom. Decoration only: text never sits on it directly, it goes
 * on a [Panel] over its lower edge. At night the sky darkens and the sun becomes a pale moon, as on the
 * car screen.
 */
@Composable
fun BeachScene(modifier: Modifier = Modifier) {
    val night = Driftwood.night
    Canvas(modifier.clearAndSetSemantics { }) {
        val w = size.width
        val h = size.height
        drawRect(
            Brush.verticalGradient(
                if (night) listOf(Color(0xFF071C2E), Color(0xFF123F5A), Color(0xFF2A4F5E))
                else listOf(Color(0xFF8FD6EE), Color(0xFFDFF3F8), Color(0xFFF8E3BD)),
            ),
        )
        val sun = if (night) Color(0xFFF4EFD8) else Driftwood.Sunshine
        val r = min(h * 0.15f, 32f * density)
        val c = Offset(w - r * 2.8f, h * 0.3f)
        drawCircle(sun.copy(alpha = 0.25f), r * 1.6f, c)
        drawCircle(sun, r, c)
        drawPath(waveBand(w, h, 0.56f, 0.05f), Color(0xFF5CB8C9))
        drawPath(waveBand(w, h, 0.66f, -0.045f), Driftwood.Lagoon)
        drawPath(waveBand(w, h, 0.76f, 0.04f), Driftwood.DeepSea)
        drawPath(waveBand(w, h, 0.88f, -0.025f), if (night) Color(0xFF5B5440) else Driftwood.Sand)
        drawPath(waveBand(w, h, 0.95f, 0.015f), if (night) Color(0xFF4C4636) else Color(0xFFEAD0A0))
    }
}

/** A band filled from a smooth wave line (two cubic curves, never a zigzag) down to the bottom edge. */
private fun waveBand(w: Float, h: Float, top: Float, rise: Float): Path = Path().apply {
    val y = h * top
    val a = h * rise
    moveTo(0f, y)
    cubicTo(w * 0.18f, y - a, w * 0.36f, y + a, w * 0.54f, y)
    cubicTo(w * 0.72f, y - a, w * 0.86f, y + a * 0.6f, w, y)
    lineTo(w, h)
    lineTo(0f, h)
    close()
}

/** The Sea foam wave line under the Deep sea band of the inner tabs (the Trips mock-up). */
@Composable
fun WaveLine(modifier: Modifier = Modifier, color: Color = Driftwood.SeaFoam) {
    Canvas(modifier.clearAndSetSemantics { }) {
        val mid = size.height / 2
        val a = size.height * 0.4f
        val step = size.width / 6
        val p = Path().apply {
            moveTo(0f, mid)
            for (i in 0 until 6) {
                val x0 = step * i
                val up = if (i % 2 == 0) -a else a
                cubicTo(x0 + step * 0.35f, mid + up, x0 + step * 0.65f, mid + up, x0 + step, mid)
            }
        }
        drawPath(p, color, style = Stroke(4f * density, cap = StrokeCap.Round))
    }
}

/** Simple stroke icons for the tab bar and rail (no emoji glyphs). */
enum class TabIcon { Live, Battery, Trips, Faults, Settings }

@Composable
fun StrokeIcon(icon: TabIcon, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.clearAndSetSemantics { }) { drawTabIcon(icon, color) }
}

private fun DrawScope.drawTabIcon(icon: TabIcon, color: Color) {
    val s = min(size.width, size.height)
    val ox = (size.width - s) / 2
    val oy = (size.height - s) / 2
    val stroke = Stroke(s * 0.09f, cap = StrokeCap.Round, join = StrokeJoin.Round)
    fun p(x: Float, y: Float) = Offset(ox + s * x, oy + s * y)
    when (icon) {
        TabIcon.Live -> {
            drawCircle(color, s * 0.36f, p(0.5f, 0.5f), style = stroke)
            drawCircle(color, s * 0.13f, p(0.5f, 0.5f))
        }
        TabIcon.Battery -> {
            drawRoundRect(color, p(0.12f, 0.3f), Size(s * 0.66f, s * 0.4f), CornerRadius(s * 0.08f), style = stroke)
            drawLine(color, p(0.88f, 0.43f), p(0.88f, 0.57f), stroke.width, StrokeCap.Round)
            drawLine(color, p(0.27f, 0.5f), p(0.55f, 0.5f), stroke.width * 1.3f, StrokeCap.Round)
        }
        TabIcon.Trips -> for (y in listOf(0.36f, 0.64f)) {
            val path = Path().apply {
                moveTo(ox + s * 0.1f, oy + s * y)
                cubicTo(ox + s * 0.3f, oy + s * (y - 0.12f), ox + s * 0.4f, oy + s * (y + 0.12f), ox + s * 0.5f, oy + s * y)
                cubicTo(ox + s * 0.6f, oy + s * (y - 0.12f), ox + s * 0.7f, oy + s * (y + 0.12f), ox + s * 0.9f, oy + s * y)
            }
            drawPath(path, color, style = stroke)
        }
        TabIcon.Faults -> {
            val tri = Path().apply {
                moveTo(ox + s * 0.5f, oy + s * 0.14f)
                lineTo(ox + s * 0.9f, oy + s * 0.84f)
                lineTo(ox + s * 0.1f, oy + s * 0.84f)
                close()
            }
            drawPath(tri, color, style = stroke)
            drawLine(color, p(0.5f, 0.4f), p(0.5f, 0.6f), stroke.width, StrokeCap.Round)
            drawCircle(color, stroke.width * 0.6f, p(0.5f, 0.72f))
        }
        TabIcon.Settings -> {
            drawCircle(color, s * 0.24f, p(0.5f, 0.5f), style = stroke)
            for (i in 0 until 8) {
                val a = Math.PI * i / 4
                val c = p(0.5f, 0.5f)
                drawLine(
                    color,
                    Offset(c.x + (s * 0.3f * cos(a)).toFloat(), c.y + (s * 0.3f * sin(a)).toFloat()),
                    Offset(c.x + (s * 0.42f * cos(a)).toFloat(), c.y + (s * 0.42f * sin(a)).toFloat()),
                    stroke.width, StrokeCap.Round,
                )
            }
        }
    }
}

/** The Driftwood logo mark (brand/driftwood.md): a Deep sea disc, a Sunshine sun, a Sea foam and a Shell wave. */
@Composable
fun DriftwoodMark(modifier: Modifier = Modifier) {
    Canvas(modifier.clearAndSetSemantics { }) {
        val k = min(size.width, size.height) / 96f
        drawCircle(Driftwood.DeepSea, 46f * k, Offset(48f * k, 48f * k))
        drawCircle(Driftwood.Sunshine, 12f * k, Offset(62f * k, 34f * k))
        val front = Path().apply {
            moveTo(10f * k, 58f * k)
            cubicTo(22f * k, 50f * k, 34f * k, 66f * k, 48f * k, 58f * k)
            cubicTo(62f * k, 50f * k, 74f * k, 50f * k, 86f * k, 58f * k)
        }
        drawPath(front, Driftwood.SeaFoam, style = Stroke(7f * k, cap = StrokeCap.Round))
        val back = Path().apply {
            moveTo(16f * k, 72f * k)
            cubicTo(28f * k, 65f * k, 40f * k, 79f * k, 52f * k, 72f * k)
            cubicTo(64f * k, 65f * k, 72f * k, 65f * k, 82f * k, 72f * k)
        }
        drawPath(back, Driftwood.Shell, style = Stroke(6f * k, cap = StrokeCap.Round))
    }
}
