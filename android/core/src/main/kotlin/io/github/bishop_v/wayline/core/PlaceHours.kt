package io.github.bishop_v.wayline.core

import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId

data class TimePeriod(val start: Int, val end: Int)
data class DaySchedule(val day: String, val current: Boolean, val hours: String)
data class EvaluatedHours(val open: Boolean, val transition: String, val schedule: List<DaySchedule>)

/** Mirrors src/place-hours.ts: parses weekly OSM opening_hours and determines open/closed status from today. */
object PlaceHours {
    private val weekdays = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
    private val dayCodes = listOf("Su", "Mo", "Tu", "We", "Th", "Fr", "Sa")
    private const val DAY_MINUTES = 24 * 60

    private val rulePattern = Regex("^(?:([A-Za-z,-]+)\\s+)?(off|closed|\\d{1,2}:\\d{2}.*)$")
    private val dayRangePattern = Regex("^([A-Z][a-z])(?:-([A-Z][a-z]))?$")
    private val timeRangePattern = Regex("^(\\d{1,2}):([0-5]\\d)\\s*-\\s*(\\d{1,2}):([0-5]\\d)$")

    fun parseWeeklyHours(value: String): List<List<TimePeriod>>? {
        val trimmed = value.trim()
        if (trimmed == "24/7") {
            return List(7) { listOf(TimePeriod(0, DAY_MINUTES)) }
        }
        val week = MutableList(7) { emptyList<TimePeriod>() }
        for (rule in trimmed.split(Regex("\\s*;\\s*"))) {
            if (rule.isBlank()) continue
            val match = rulePattern.matchEntire(rule.trim()) ?: return null
            val selector = match.groupValues[1].ifEmpty { "Su-Sa" }
            val times = match.groupValues[2]
            val days = mutableListOf<Int>()
            for (part in selector.split(',')) {
                val range = dayRangePattern.matchEntire(part) ?: return null
                val first = dayCodes.indexOf(range.groupValues[1])
                val last = dayCodes.indexOf(range.groupValues[2].ifEmpty { range.groupValues[1] })
                if (first < 0 || last < 0) return null
                val span = (last - first + 7) % 7
                for (offset in 0..span) days += (first + offset) % 7
            }
            val periods = mutableListOf<TimePeriod>()
            if (times != "off" && times != "closed") {
                for (time in times.split(',')) {
                    val range = timeRangePattern.matchEntire(time.trim()) ?: return null
                    val start = range.groupValues[1].toInt() * 60 + range.groupValues[2].toInt()
                    val rawEnd = range.groupValues[3].toInt() * 60 + range.groupValues[4].toInt()
                    if (start >= DAY_MINUTES || rawEnd >= 2 * DAY_MINUTES || start == rawEnd) return null
                    periods += TimePeriod(start, if (rawEnd < start) rawEnd + DAY_MINUTES else rawEnd)
                }
            }
            for (day in days) week[day] = periods
        }
        return week
    }

    private fun mergePeriods(periods: List<TimePeriod>): List<TimePeriod> {
        val merged = mutableListOf<TimePeriod>()
        for (period in periods.sortedBy { it.start }) {
            val last = merged.lastOrNull()
            if (last != null && period.start <= last.end) {
                merged[merged.lastIndex] = last.copy(end = maxOf(last.end, period.end))
            } else {
                merged += period
            }
        }
        return merged
    }

    fun formatTime(minutes: Int, clock24h: Boolean): String {
        val hour = (minutes / 60) % 24
        val minute = minutes % 60
        if (clock24h) return "%02d:%02d".format(java.util.Locale.ROOT, hour, minute)
        val twelveHour = if (hour % 12 == 0) 12 else hour % 12
        val clock = if (minute > 0) "$twelveHour:%02d".format(java.util.Locale.ROOT, minute) else twelveHour.toString()
        return clock + if (hour < 12) " a.m." else " p.m."
    }

    /**
     * Returns today's status and the weekly schedule starting from today in [zone].
     * When [zone] is null, returns null so the UI shows raw hours without guessing local time.
     */
    fun evaluate(
        value: String,
        now: Instant = Instant.now(),
        clock24h: Boolean = false,
        zone: ZoneId? = null,
    ): EvaluatedHours? {
        val trimmed = value.trim()
        val week = parseWeeklyHours(trimmed) ?: return null
        if (zone == null) return null

        val local = now.atZone(zone)
        // Sunday = 0 .. Saturday = 6 matching JS weekdays array.
        val today = if (local.dayOfWeek == DayOfWeek.SUNDAY) 0 else local.dayOfWeek.value
        val minute = local.hour * 60 + local.minute

        val periods = mutableListOf<TimePeriod>()
        for (offset in -1..7) {
            for (period in week[(today + offset + 7) % 7]) {
                periods += TimePeriod(period.start + offset * DAY_MINUTES, period.end + offset * DAY_MINUTES)
            }
        }
        val merged = mergePeriods(periods)
        val next = merged.firstOrNull { minute < it.end }
        val open = next != null && next.start <= minute
        val alwaysOpen = trimmed == "24/7" || merged.any { it.start <= minute && it.end >= 7 * DAY_MINUTES }
        val transition = if (alwaysOpen) {
            ""
        } else {
            val change = next?.let { if (open) it.end else it.start }
            if (change != null && change <= 7 * DAY_MINUTES + minute) {
                val days = change / DAY_MINUTES
                val day = when (days) {
                    0 -> ""
                    1 -> " tomorrow"
                    else -> " ${weekdays[(today + days) % 7]}"
                }
                "${if (open) "Closes" else "Opens"} ${formatTime(change, clock24h)}$day"
            } else {
                ""
            }
        }

        val schedule = List(7) { offset ->
            val day = (today + offset) % 7
            val hours = mergePeriods(week[day]).joinToString(", ") { period ->
                if (period.start == 0 && period.end == DAY_MINUTES) "Open 24 hours"
                else "${formatTime(period.start, clock24h)}–${formatTime(period.end, clock24h)}"
            }.ifEmpty { "Closed" }
            DaySchedule(day = weekdays[day], current = offset == 0, hours = hours)
        }
        return EvaluatedHours(open = open, transition = transition, schedule = schedule)
    }
}
