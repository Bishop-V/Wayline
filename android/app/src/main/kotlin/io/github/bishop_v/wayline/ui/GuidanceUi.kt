package io.github.bishop_v.wayline.ui

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.foundation.background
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
import androidx.compose.material.icons.automirrored.filled.VolumeDown
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.AltRoute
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

private fun maneuverIcon(instruction: NavInstruction): ImageVector {
    if (instruction.type == "arrive") return Icons.Filled.Flag
    return when (instruction.modifier) {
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

/** Top banner shown during active turn-by-turn guidance with maneuver icon, distance, and instruction. */
@Composable
fun GuidanceTopBanner(
    guidance: GuidanceState,
    modifier: Modifier = Modifier,
) {
    val instruction = guidance.progress.instruction
    val distanceText = if (guidance.arrived) "Arrived" else NavigationCore.formatSpokenDistance(guidance.progress.distanceToManeuver)
    Surface(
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

/** Bottom bar shown during active turn-by-turn guidance with ETA, remaining stats, sound, overview, and End. */
@Composable
fun GuidanceBottomBar(
    guidance: GuidanceState,
    zone: ZoneId,
    onNextSound: () -> Unit,
    onToggleOverview: () -> Unit,
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val eta = guidance.etaText(System.currentTimeMillis(), zone)
    val duration = Format.duration(guidance.progress.remainingDuration)
    val distance = Format.distance(guidance.progress.remainingDistance)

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
