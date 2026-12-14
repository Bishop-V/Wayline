package io.github.bishop_v.wayline.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class PlaceHoursTest {
    private val calgary = ZoneId.of("America/Edmonton")

    @Test
    fun returnsNullWhenZoneMissing() {
        val evaluated = PlaceHours.evaluate(
            "Mo-Fr 09:00-17:00",
            now = Instant.parse("2026-12-14T18:00:00Z"),
            zone = null,
        )
        assertNull(evaluated)
    }

    @Test
    fun evaluatesOpenStatusAndTransitionWithinDay() {
        // 2026-12-14 is Monday; 18:00 UTC is 11:00 MST in Edmonton.
        val evaluated = PlaceHours.evaluate(
            "Mo-Fr 09:00-17:00; Sa 10:00-14:00; Su off",
            now = Instant.parse("2026-12-14T18:00:00Z"),
            clock24h = false,
            zone = calgary,
        )
        assertNotNull(evaluated)
        evaluated!!
        assertTrue(evaluated.open)
        assertEquals("Closes 5 p.m.", evaluated.transition)
        assertEquals("Monday", evaluated.schedule[0].day)
        assertTrue(evaluated.schedule[0].current)
        assertEquals("9 a.m.–5 p.m.", evaluated.schedule[0].hours)
        assertEquals("Sunday", evaluated.schedule[6].day)
        assertEquals("Closed", evaluated.schedule[6].hours)
    }

    @Test
    fun evaluatesTwentyFourSevenInAnyClockFormat() {
        val evaluated = PlaceHours.evaluate(
            "24/7",
            now = Instant.parse("2026-12-14T18:00:00Z"),
            clock24h = true,
            zone = calgary,
        )!!
        assertTrue(evaluated.open)
        assertEquals("", evaluated.transition)
        assertTrue(evaluated.schedule.all { it.hours == "Open 24 hours" })
    }

    @Test
    fun handlesOvernightHoursAndClosedLookahead() {
        // Tuesday 00:30 MST = 2026-12-15T07:30:00Z -> still inside Monday 18:00-02:00 period.
        val openLate = PlaceHours.evaluate(
            "Mo-Sa 18:00-02:00; Su closed",
            now = Instant.parse("2026-12-15T07:30:00Z"),
            clock24h = true,
            zone = calgary,
        )!!
        assertTrue(openLate.open)
        assertEquals("Closes 02:00", openLate.transition)

        // Monday 09:00 MST = 2026-12-14T16:00:00Z -> opens today at 18:00.
        val closedNow = PlaceHours.evaluate(
            "Mo-Sa 18:00-02:00; Su closed",
            now = Instant.parse("2026-12-14T16:00:00Z"),
            clock24h = true,
            zone = calgary,
        )!!
        assertFalse(closedNow.open)
        assertEquals("Opens 18:00", closedNow.transition)
    }
}
