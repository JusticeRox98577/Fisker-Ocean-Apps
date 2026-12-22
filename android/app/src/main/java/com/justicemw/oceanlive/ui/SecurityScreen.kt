package com.justicemw.oceanlive.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.SecurityOutcome
import com.justicemw.oceanlive.car.SecurityState
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.obd.Ecu
import com.justicemw.oceanlive.obd.Ecus

/**
 * Security Access page (UDS 0x27). Separate from the rest of the app. Gated behind a EULA that
 * everyone must accept except the owner. Reads a seed from a module, has the access-controlled
 * signing service sign it, and sends the key back to unlock SecurityAccess.
 */
@Composable
fun SecurityScreen(
    settings: Settings,
    state: CarState,
    security: SecurityState,
    isOwner: Boolean,
    blockedReason: String?,
    onAcceptEula: () -> Unit,
    onSetToken: (String) -> Unit,
    onUnlock: (Ecu, Int) -> Unit,
    onDismissResult: () -> Unit,
    onBack: () -> Unit,
) {
    val scroll = rememberScrollState()
    Column(
        Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 18.dp, vertical = 8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            TextButton(onClick = onBack) { Text("‹ Back", color = Aqua, fontSize = 16.sp) }
            Spacer(Modifier.height(0.dp).weight(1f))
        }
        Text("Security Access", color = Ink, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        Text(
            "Advanced. Unlocks UDS SecurityAccess (service 0x27) on a module. Use only on a car you own or are authorized to service.",
            color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp, bottom = 8.dp),
        )

        if (!isOwner && !settings.eulaAccepted) {
            EulaGate(onAccept = onAcceptEula, onDecline = onBack)
        } else {
            SecurityTool(
                settings = settings,
                state = state,
                security = security,
                blockedReason = blockedReason,
                onSetToken = onSetToken,
                onUnlock = onUnlock,
                onDismissResult = onDismissResult,
            )
        }
    }
}

@Composable
private fun EulaGate(onAccept: () -> Unit, onDecline: () -> Unit) {
    SectionTitle("Before you continue")
    Card {
        Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
            Text(EULA_TEXT, color = Ink, fontSize = 13.sp)
        }
    }
    Spacer(Modifier.height(12.dp))
    Button(
        onClick = onAccept,
        modifier = Modifier.fillMaxWidth(),
        colors = ButtonDefaults.buttonColors(containerColor = Aqua, contentColor = OnPrimary),
    ) { Text("I Agree", fontWeight = FontWeight.SemiBold) }
    TextButton(onClick = onDecline, modifier = Modifier.fillMaxWidth()) { Text("Decline", color = Dim) }
}

@Composable
private fun SecurityTool(
    settings: Settings,
    state: CarState,
    security: SecurityState,
    blockedReason: String?,
    onSetToken: (String) -> Unit,
    onUnlock: (Ecu, Int) -> Unit,
    onDismissResult: () -> Unit,
) {
    // Nothing is picked to start with, so a module is only ever unlocked on purpose.
    var selected by remember { mutableStateOf<Ecu?>(null) }
    var level by remember { mutableStateOf(1) }
    var confirming by remember { mutableStateOf(false) }

    SectionTitle("Signing token")
    Card {
        OutlinedTextField(
            value = settings.securityToken,
            onValueChange = onSetToken,
            label = { Text("Account token") },
            singleLine = true,
            visualTransformation = if (settings.securityToken.isBlank()) VisualTransformation.None else PasswordVisualTransformation(),
            // Tells the keyboard it's a secret, so it isn't suggested, learned or synced.
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth(),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Aqua, unfocusedBorderColor = CardEdge,
                focusedLabelColor = Aqua, unfocusedLabelColor = Dim,
                focusedTextColor = Ink, unfocusedTextColor = Ink, cursorColor = Aqua,
            ),
        )
        Text(
            "The token your operator issued you. It is tied to your VIN; the service refuses other cars.",
            color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp),
        )
    }

    SectionTitle("Vehicle")
    Card {
        val vinText = state.vin?.let { "VIN: $it" } ?: "VIN not read yet — connect to the car first."
        Text(vinText, color = if (state.vin != null) Ink else Warn, fontSize = 14.sp)
        Text(
            "Unlock sends this VIN, the module, the level, its seed and your token to sign.oceanlive.org, which logs each request.",
            color = Dim, fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp),
        )
    }

    SectionTitle("Module")
    Card {
        Column(Modifier.heightIn(max = 260.dp).verticalScroll(rememberScrollState())) {
            Ecus.scanList.forEach { ecu ->
                EcuRow("${ecu.code} · ${ecu.name}", selected?.code == ecu.code) { selected = ecu }
            }
        }
    }

    SectionTitle("Level")
    Card {
        Chips(LEVELS, level - 1) { level = it + 1 }
    }

    SectionTitle("Unlock")
    Card {
        Text(
            "The car must be in Park, unplugged, with the climate off. SecurityAccess unlocks privileged diagnostics — only you are responsible for what follows.",
            color = Dim, fontSize = 13.sp, modifier = Modifier.padding(bottom = 8.dp),
        )
        blockedReason?.let {
            Text(it, color = Warn, fontSize = 13.sp, modifier = Modifier.padding(bottom = 8.dp))
        }
        val ecu = selected
        val canRun = ecu != null && state.connected && settings.securityToken.isNotBlank() &&
            state.vin != null && blockedReason == null && !security.running
        Button(
            onClick = { confirming = true },
            enabled = canRun,
            modifier = Modifier.fillMaxWidth(),
            colors = ButtonDefaults.buttonColors(
                containerColor = Aqua, contentColor = OnPrimary,
                disabledContainerColor = CardEdge, disabledContentColor = Dim,
            ),
        ) {
            Text(
                when {
                    security.running -> security.step ?: "Working…"
                    ecu == null -> "Pick a module first"
                    else -> "Unlock ${ecu.code} (level $level)"
                },
                fontWeight = FontWeight.SemiBold,
            )
        }
        if (confirming && ecu != null) {
            AlertDialog(
                onDismissRequest = { confirming = false },
                title = { Text("Unlock ${ecu.code} (${ecu.name})?") },
                text = {
                    Text(
                        "This unlocks privileged diagnostics on this module, at level ${LEVELS[level - 1]}. " +
                            "The car must be in Park, unplugged, with the climate off. " +
                            "After too many failed tries the module can refuse for a while.",
                    )
                },
                confirmButton = {
                    TextButton(enabled = canRun, onClick = { confirming = false; onUnlock(ecu, level) }) {
                        Text("Unlock", color = if (canRun) Bad else Dim, fontWeight = FontWeight.Bold)
                    }
                },
                dismissButton = { TextButton(onClick = { confirming = false }) { Text("Cancel", color = Dim) } },
                containerColor = CardBg,
            )
        }

        security.outcome?.let { outcome ->
            Spacer(Modifier.height(10.dp))
            val (text, color) = outcomeText(outcome)
            Text(text, color = color, fontSize = 14.sp)
            TextButton(onClick = onDismissResult) { Text("Dismiss", color = Dim) }
        }
    }
    Spacer(Modifier.height(24.dp))
}

private val LEVELS = listOf("1 · App", "2 · Coding", "3 · FBL")

@Composable
private fun EcuRow(label: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 3.dp).clip(RoundedCornerShape(10.dp))
            .background(if (selected) Aqua.copy(alpha = 0.12f) else Color.Transparent)
            .border(1.dp, if (selected) Aqua.copy(alpha = 0.6f) else CardEdge, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick).padding(10.dp),
    ) { Text(label, color = if (selected) Aqua else Ink, fontSize = 14.sp) }
}

private fun outcomeText(o: SecurityOutcome): Pair<String, Color> = when (o) {
    SecurityOutcome.Unlocked -> "Unlocked. The module accepted the key." to Good
    SecurityOutcome.AlreadyUnlocked -> "Already unlocked (the module returned a zero seed)." to Good
    is SecurityOutcome.Refused -> "The module refused it — ${nrcText(o.nrc)} (NRC 0x${"%02X".format(o.nrc)})." to Bad
    is SecurityOutcome.ServerError ->
        (if (o.code == 0) o.message else "Signing service: ${o.message} (HTTP ${o.code}).") to Bad
    SecurityOutcome.NoSeed -> "No seed in the module's reply." to Bad
    SecurityOutcome.NoAnswer -> "The module didn't answer." to Bad
    SecurityOutcome.Network -> "Couldn't reach the signing service." to Bad
    is SecurityOutcome.Blocked -> o.reason to Warn
}

private fun nrcText(nrc: Int): String = when (nrc) {
    0x33 -> "security access denied"
    0x35 -> "invalid key"
    0x36 -> "too many attempts"
    0x37 -> "required time delay not expired"
    else -> "rejected"
}

/** Changed this? Raise EULA_VERSION (car/SecurityAccess.kt) too, so everyone is asked again. */
internal const val EULA_TEXT =
    "Ocean Live — Security Access Add-On. End User License Agreement and Assumption of Risk.\n\n" +
    "This feature performs UDS SecurityAccess (service 0x27) on vehicle modules, unlocking privileged " +
    "diagnostic access. The rest of Ocean Live only reads and clears codes or restarts modules.\n\n" +
    "1. You may use this ONLY on a vehicle you own, or are explicitly and lawfully authorized to service, " +
    "and only for the VIN(s) assigned to your account.\n\n" +
    "2. Use it only with the car parked, in Park, unplugged, climate off, and in a safe location. You are " +
    "solely responsible for the vehicle's condition and for anyone's safety.\n\n" +
    "3. Unlocking or modifying modules can damage the vehicle, affect safety systems, void warranties, and " +
    "may be regulated where you live. You assume ALL risk and are responsible for compliance with the law.\n\n" +
    "4. The feature and signing service are provided \"AS IS\", without warranty of any kind. To the maximum " +
    "extent permitted by law, the author is not liable for any damages, injury, or loss arising from your use.\n\n" +
    "5. You agree to indemnify and hold the author harmless from any claims arising from your use or any " +
    "violation of this agreement or the law.\n\n" +
    "6. Access is granted per-account and per-VIN and may be limited or revoked at any time. Every request is " +
    "logged. Sharing or extracting keys terminates your access and may be unlawful.\n\n" +
    "7. Ocean Live is independent, owner-made software, not affiliated with or endorsed by the vehicle " +
    "manufacturer.\n\n" +
    "By tapping I Agree you accept this agreement. If you do not agree, do not use this feature; the rest of " +
    "the app works without it."
