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

    /** Whether two zones show different times at a moment. */
    fun clocksDiffer(first: ZoneId, second: ZoneId, at: Instant) = first.rules.getOffset(at) != second.rules.getOffset(at)

    /** A time on a zone's clock, with the zone named when asked: "12:57 PM CET". */
    fun clock(time: Instant, zone: ZoneId, named: Boolean, locale: Locale = Locale.getDefault()): String =
        DateTimeFormatter.ofPattern(if (named) "h:mm a z" else "h:mm a", locale).withZone(zone).format(time)

    /** A trip's start and end, each on its own clock. Both zones are named when the clocks differ: "9:31 AM GMT – 12:57 PM CET". */
    fun tripTimes(start: Instant, startZone: ZoneId, end: Instant, endZone: ZoneId, locale: Locale = Locale.getDefault()): String {
        val named = clocksDiffer(startZone, endZone, end)
        return clock(start, startZone, named, locale) + " – " + clock(end, endZone, named, locale)
    }
}
