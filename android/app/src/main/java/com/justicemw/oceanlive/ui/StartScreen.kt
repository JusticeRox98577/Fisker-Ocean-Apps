package com.justicemw.oceanlive.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.justicemw.oceanlive.R

/** What the app opens on: the OBD dashboard, or Driftwood (the car-screen launcher's remote side). */
@Composable
fun StartScreen(onObd: () -> Unit, onNova: () -> Unit) {
    Column(Modifier.fillMaxSize().navigationBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            Modifier.widthIn(max = 720.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // The beach scene, with the name on a Shell panel over its sand (brand/driftwood.md).
            Box {
                BeachScene(Modifier.fillMaxWidth().height(210.dp).clip(RoundedCornerShape(bottomStart = 28.dp, bottomEnd = 28.dp)))
                Column(
                    Modifier.padding(top = 148.dp).fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(Panel)
                        .border(1.dp, CardEdge, RoundedCornerShape(24.dp)).padding(horizontal = 18.dp, vertical = 14.dp),
                ) {
                    Text(
                        stringResource(R.string.home_title), color = Ink, fontSize = 34.sp, fontWeight = FontWeight.Bold,
                        fontFamily = Sora, lineHeight = 36.sp, modifier = Modifier.semantics { heading() },
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(stringResource(R.string.home_subtitle), color = Dim, fontSize = 16.sp)
                }
            }
            Choice(TabIcon.Live, stringResource(R.string.home_obd_title), stringResource(R.string.home_obd_body), onObd)
            Choice(null, stringResource(R.string.home_nova_title), stringResource(R.string.home_nova_body), onNova)
        }
    }
}

@Composable
private fun Choice(icon: TabIcon?, title: String, body: String, onClick: () -> Unit) {
    Card(Modifier.clip(RoundedCornerShape(20.dp)).clickable(role = Role.Button, onClick = onClick)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // OBD: the Live ring icon; Driftwood: its wave mark (a Sea foam wave over a Deep sea disc).
            if (icon != null) StrokeIcon(icon, Aqua, Modifier.padding(end = 16.dp).size(34.dp))
            else DriftwoodMark(Modifier.padding(end = 16.dp).size(34.dp))
            Column(Modifier.weight(1f)) {
                Text(title, color = Ink, fontSize = 20.sp, fontWeight = FontWeight.Bold, fontFamily = Sora)
                Spacer(Modifier.height(4.dp))
                Text(body, color = Dim, fontSize = 14.sp, lineHeight = 20.sp)
            }
            Text("›", color = Aqua, fontSize = 28.sp, modifier = Modifier.padding(start = 8.dp))
        }
    }
}

/** The Nova section, on its own page. */
@Composable
fun NovaScreen(onBack: () -> Unit, onPlanTrip: (() -> Unit)? = null) {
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
                stringResource(R.string.home_nova_title), color = Ink, fontSize = 28.sp, fontWeight = FontWeight.Bold,
                fontFamily = Sora, modifier = Modifier.semantics { heading() },
            )
            onPlanTrip?.let { PlanTripCard(it) }
            NovaSection()
        }
    }
}

/** The way into "Plan a trip": pick the route and chargers on the phone, Driftwood starts it. */
@Composable
fun PlanTripCard(onOpen: () -> Unit) {
    Spacer(Modifier.height(12.dp))
    Card(Modifier.clip(RoundedCornerShape(20.dp)).clickable(role = Role.Button, onClick = onOpen)) {
        Text(stringResource(R.string.plan_entry), color = Ink, fontSize = 17.sp, fontWeight = FontWeight.Bold)
        Text(stringResource(R.string.plan_entry_body), color = Dim, fontSize = 14.sp, modifier = Modifier.padding(top = 4.dp))
        Text(stringResource(R.string.plan_title) + " ›", color = Aqua, fontSize = 15.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))
    }
}
