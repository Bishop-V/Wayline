package io.github.bishop_v.wayline.ui

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.DirectionsWalk
import androidx.compose.material.icons.automirrored.filled.VolumeDown
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.AltRoute
import androidx.compose.material.icons.filled.BatterySaver
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Straight
import androidx.compose.material.icons.filled.TurnLeft
import androidx.compose.material.icons.filled.TurnRight
import androidx.compose.material.icons.filled.TurnSharpLeft
import androidx.compose.material.icons.filled.TurnSharpRight
import androidx.compose.material.icons.filled.TurnSlightLeft
import androidx.compose.material.icons.filled.TurnSlightRight
import androidx.compose.material.icons.filled.UTurnLeft
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.Format
import io.github.bishop_v.wayline.core.GuidanceSound
import io.github.bishop_v.wayline.core.GuidanceState
import io.github.bishop_v.wayline.core.NavInstruction
import io.github.bishop_v.wayline.core.NavigationCore
import java.time.ZoneId
import java.util.Locale

private fun maneuverIcon(type: String, modifier: String?): ImageVector {
    if (type == "arrive") return Icons.Filled.Flag
    return when (modifier) {
        "left" -> Icons.Filled.TurnLeft
        "right" -> Icons.Filled.TurnRight
        "slight left" -> Icons.Filled.TurnSlightLeft
        "slight right" -> Icons.Filled.TurnSlightRight
        "sharp left" -> Icons.Filled.TurnSharpLeft
        "sharp right" -> Icons.Filled.TurnSharpRight
        "uturn" -> Icons.Filled.UTurnLeft
        else -> Icons.Filled.Straight
    }
}

private fun maneuverIcon(instruction: NavInstruction): ImageVector =
    maneuverIcon(instruction.type, instruction.modifier)

/** Top banner shown during active turn-by-turn guidance with maneuver icon, distance, and instruction. */
@Composable
fun GuidanceTopBanner(
    guidance: GuidanceState,
    onOpenSteps: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val instruction = guidance.progress.instruction
    val distanceText = if (guidance.arrived) "Arrived" else NavigationCore.formatSpokenDistance(guidance.progress.distanceToManeuver)
    Surface(
        onClick = { if (!guidance.arrived) onOpenSteps() },
        enabled = !guidance.arrived,
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp),
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.primary,
        contentColor = MaterialTheme.colorScheme.onPrimary,
        shadowElevation = 6.dp,
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(48.dp)
                        .background(MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.16f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = maneuverIcon(instruction),
                        contentDescription = null,
                        modifier = Modifier.size(28.dp),
                    )
                }
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        text = distanceText,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = instruction.text,
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!instruction.then.isNullOrBlank() && !guidance.arrived) {
                        Text(
                            text = "Then ${instruction.then}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.86f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (!guidance.arrived) {
                    Icon(
                        imageVector = androidx.compose.material.icons.Icons.Filled.ExpandMore,
                        contentDescription = "Show upcoming steps",
                        tint = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.86f),
                    )
                }
            }
            guidance.drive?.lanes?.takeIf { it.isNotEmpty() }?.let { LaneStrip(it) }
            if (guidance.rerouting) {
                LinearProgressIndicator(
                    modifier = Modifier.fillMaxWidth(),
                    color = MaterialTheme.colorScheme.onPrimary,
                    trackColor = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.2f),
                )
            }
        }
    }
}

/** Bottom bar shown during active turn-by-turn guidance with ETA, remaining stats, sound, overview, power saving, and End. */
@Composable
fun GuidanceBottomBar(
    guidance: GuidanceState,
    zone: ZoneId,
    onNextSound: () -> Unit,
    onToggleOverview: () -> Unit,
    onTogglePowerSaving: () -> Unit = {},
    onWalkFromHere: () -> Unit = {},
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val eta = guidance.etaText(System.currentTimeMillis(), zone)
    val duration = Format.duration(guidance.progress.remainingDuration)
    val distance = Format.distance(guidance.progress.remainingDistance)
    val arrival = guidance.arrival
    val showWalkFromHere = guidance.mode == io.github.bishop_v.wayline.core.TravelMode.CAR &&
        (guidance.arrived || arrival?.hasData == true)

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = 8.dp,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (guidance.rerouting) {
                Text(
                    text = "Rerouting…",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            if (showWalkFromHere) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val summaryParts = buildList {
                        if (arrival?.entrances?.any { it.kind == io.github.bishop_v.wayline.core.ArrivalEntranceKind.MAIN } == true) {
                            add("Main entrance")
                        } else if (arrival?.entrances?.isNotEmpty() == true) {
                            add("Entrance mapped")
                        }
                        val lotCount = arrival?.parking?.size ?: 0
                        if (lotCount > 0) {
                            add(if (lotCount == 1) "1 parking lot nearby" else "$lotCount parking lots nearby")
                        }
                    }
                    if (summaryParts.isNotEmpty()) {
                        Text(
                            text = summaryParts.joinToString(" · "),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    } else {
                        Spacer(Modifier.weight(1f))
                    }
                    androidx.compose.material3.FilledTonalButton(
                        onClick = onWalkFromHere,
                    ) {
                        Icon(
                            imageVector = androidx.compose.material.icons.Icons.AutoMirrored.Filled.DirectionsWalk,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text("Walk from here")
                    }
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = if (guidance.arrived) "You have arrived" else duration,
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = if (guidance.arrived) guidance.destination.name else "$distance · $eta arrival",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                IconButton(onClick = onNextSound) {
                    Icon(
                        imageVector = when (guidance.sound) {
                            GuidanceSound.ALL -> Icons.AutoMirrored.Filled.VolumeUp
                            GuidanceSound.ALERTS -> Icons.AutoMirrored.Filled.VolumeDown
                            GuidanceSound.MUTED -> Icons.AutoMirrored.Filled.VolumeOff
                        },
                        contentDescription = "Sound: ${guidance.sound.label}",
                        tint = if (guidance.sound == GuidanceSound.MUTED) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                    )
                }
                if (!guidance.arrived) {
                    IconButton(onClick = onTogglePowerSaving) {
                        Icon(
                            imageVector = Icons.Filled.BatterySaver,
                            contentDescription = "Power Saving mode",
                            tint = if (guidance.powerSaving) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                IconButton(onClick = onToggleOverview) {
                    Icon(
                        imageVector = if (guidance.overview) Icons.Filled.MyLocation else Icons.Filled.AltRoute,
                        contentDescription = if (guidance.overview) "Follow route" else "Route overview",
                        tint = MaterialTheme.colorScheme.primary,
                    )
                }
                Spacer(Modifier.width(4.dp))
                Button(
                    onClick = onEnd,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                ) {
                    Text("End")
                }
            }
        }
    }
}

/** Modal sheet listing upcoming turns during active navigation so the user can preview any step on the map. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun GuidanceStepsSheet(
    guidance: GuidanceState,
    onPreviewStep: (io.github.bishop_v.wayline.core.LonLat) -> Unit,
    onDismiss: () -> Unit,
) {
    val steps = NavigationCore.upcomingSteps(guidance.trip, guidance.progress.stepIndex)
    androidx.compose.material3.ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "Steps",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = if (steps.size == 1) "1 step remaining" else "${steps.size} steps remaining",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Filled.Close, contentDescription = "Close steps")
                }
            }
            androidx.compose.foundation.lazy.LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                items(steps.size) { idx ->
                    val item = steps[idx]
                    Surface(
                        onClick = { onPreviewStep(item.point) },
                        shape = RoundedCornerShape(14.dp),
                        color = if (item.isCurrent) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = maneuverIcon(item.type, item.modifier),
                                contentDescription = null,
                                tint = if (item.isCurrent) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(24.dp),
                            )
                            Spacer(Modifier.width(12.dp))
                            Text(
                                text = item.text,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = if (item.isCurrent) FontWeight.SemiBold else FontWeight.Normal,
                                modifier = Modifier.weight(1f),
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = Format.distance(item.distance),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** Minimal OLED monochrome overlay to save battery during turn-by-turn guidance. Tap anywhere to restore full UI. */
@Composable
fun PowerSavingGuidanceOverlay(
    guidance: GuidanceState,
    zone: ZoneId,
    onExit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val instruction = guidance.progress.instruction
    val distanceText = if (guidance.arrived) "Arrived" else NavigationCore.formatSpokenDistance(guidance.progress.distanceToManeuver)
    val eta = guidance.etaText(System.currentTimeMillis(), zone)
    val remainingDuration = Format.duration(guidance.progress.remainingDuration)
    val remainingDistance = Format.distance(guidance.progress.remainingDistance)
    val totalLength = guidance.trip.length.coerceAtLeast(1.0)
    val progress = (guidance.progress.along / totalLength).toFloat().coerceIn(0f, 1f)

    Box(
        modifier = modifier
            .background(androidx.compose.ui.graphics.Color.Black)
            .clickable(onClick = onExit)
            .padding(horizontal = 28.dp, vertical = 48.dp),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().align(Alignment.TopCenter),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Spacer(Modifier.size(32.dp))
            Icon(
                imageVector = maneuverIcon(instruction),
                contentDescription = null,
                tint = androidx.compose.ui.graphics.Color.White,
                modifier = Modifier.size(72.dp),
            )
            Spacer(Modifier.size(20.dp))
            Text(
                text = distanceText,
                style = MaterialTheme.typography.displaySmall,
                fontWeight = FontWeight.Bold,
                color = androidx.compose.ui.graphics.Color.White,
            )
            Spacer(Modifier.size(8.dp))
            Text(
                text = instruction.text,
                style = MaterialTheme.typography.titleMedium,
                color = androidx.compose.ui.graphics.Color(0xFFE0E0E0),
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (!instruction.then.isNullOrBlank() && !guidance.arrived) {
                Spacer(Modifier.size(6.dp))
                Text(
                    text = "Then ${instruction.then}",
                    style = MaterialTheme.typography.bodyMedium,
                    color = androidx.compose.ui.graphics.Color(0xFFBDBDBD),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        androidx.compose.foundation.Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp)
                .size(width = 0.dp, height = 24.dp)
                .align(Alignment.Center),
        ) {
            val y = size.height / 2f
            val progressX = size.width * progress
            drawLine(
                color = androidx.compose.ui.graphics.Color(0xFF424242),
                start = androidx.compose.ui.geometry.Offset(0f, y),
                end = androidx.compose.ui.geometry.Offset(size.width, y),
                strokeWidth = 6f,
                cap = androidx.compose.ui.graphics.StrokeCap.Round,
            )
            drawLine(
                color = androidx.compose.ui.graphics.Color.White,
                start = androidx.compose.ui.geometry.Offset(progressX, y),
                end = androidx.compose.ui.geometry.Offset(size.width, y),
                strokeWidth = 6f,
                cap = androidx.compose.ui.graphics.StrokeCap.Round,
            )
            drawCircle(
                color = androidx.compose.ui.graphics.Color.White,
                radius = 10f,
                center = androidx.compose.ui.geometry.Offset(progressX, y),
            )
            drawCircle(
                color = androidx.compose.ui.graphics.Color.White,
                radius = 7f,
                center = androidx.compose.ui.geometry.Offset(size.width, y),
            )
        }

        Column(
            modifier = Modifier.fillMaxWidth().align(Alignment.BottomCenter),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = remainingDuration,
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.Bold,
                color = androidx.compose.ui.graphics.Color.White,
            )
            Spacer(Modifier.size(4.dp))
            Text(
                text = "$remainingDistance · $eta arrival",
                style = MaterialTheme.typography.bodyLarge,
                color = androidx.compose.ui.graphics.Color(0xFFD0D0D0),
            )
            Spacer(Modifier.size(20.dp))
            Text(
                text = "Tap anywhere to exit Power Saving",
                style = MaterialTheme.typography.labelMedium,
                color = androidx.compose.ui.graphics.Color(0xFF9E9E9E),
            )
        }
    }
}

/** Platform TextToSpeech wrapper used only during active guidance. */
class VoiceAnnouncer(context: Context) {
    private val audioManager = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val guidanceAudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(guidanceAudioAttributes)
        .setOnAudioFocusChangeListener {}
        .build()
    private var ready = false
    private var tts: TextToSpeech? = TextToSpeech(context.applicationContext) { status ->
        if (status == TextToSpeech.SUCCESS) {
            ready = true
            val instance = tts ?: return@TextToSpeech
            val deviceLocale = Locale.getDefault()
            val supported = instance.isLanguageAvailable(deviceLocale)
            instance.language = if (supported >= TextToSpeech.LANG_AVAILABLE) deviceLocale else Locale.US
            instance.setAudioAttributes(guidanceAudioAttributes)
            instance.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) = Unit

                override fun onDone(utteranceId: String?) {
                    abandonFocus()
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    abandonFocus()
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    abandonFocus()
                }
            })
        }
    }

    fun speak(text: String) {
        if (!ready) return
        val instance = tts ?: return
        audioManager.requestAudioFocus(focusRequest)
        val result = instance.speak(text, TextToSpeech.QUEUE_FLUSH, null, "wayline_nav_${System.currentTimeMillis()}")
        if (result == TextToSpeech.ERROR) abandonFocus()
    }

    fun stop() {
        tts?.stop()
        abandonFocus()
    }

    fun shutdown() {
        tts?.stop()
        abandonFocus()
        tts?.shutdown()
        tts = null
        ready = false
    }

    private fun abandonFocus() {
        runCatching { audioManager.abandonAudioFocusRequest(focusRequest) }
    }
}
