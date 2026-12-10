package io.github.bishop_v.wayline.core

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.roundToLong

object Format {
    /** "45 s" is never shown; short trips read "1 min". */
    fun duration(seconds: Double): String {
        val minutes = maxOf(1L, (seconds / 60).roundToLong())
        if (minutes < 60) return "$minutes min"
        val hours = minutes / 60
        val rest = minutes % 60
        return if (rest == 0L) "$hours hr" else "$hours hr $rest min"
    }

    fun distance(meters: Double): String = when {
        meters < 950 -> "${(meters / 10).roundToInt() * 10} m"
        meters < 9_950 -> String.format(Locale.ROOT, "%.1f km", meters / 1000)
        else -> "${(meters / 1000).roundToInt()} km"
    }

    fun clock(time: String, zone: ZoneId, locale: Locale = Locale.getDefault()): String =
        DateTimeFormatter.ofPattern("h:mm a", locale).withZone(zone).format(Instant.parse(time))
}
