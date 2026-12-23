package io.github.bishop_v.wayline.core

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class FormatTest {
    @Test
    fun durations() {
        assertEquals("1 min", Format.duration(20.0))
        assertEquals("12 min", Format.duration(12 * 60.0 + 10))
        assertEquals("1 hr", Format.duration(3600.0))
        assertEquals("2 hr 5 min", Format.duration(2 * 3600.0 + 5 * 60))
    }

    @Test
    fun distances() {
        assertEquals("850 m", Format.distance(847.0))
        assertEquals("1.2 km", Format.distance(1_234.0))
        assertEquals("15 km", Format.distance(14_620.0))
    }

    @Test
    fun clockTimes() {
        assertEquals("5:07 PM", Format.clock("2026-12-10T23:07:00Z", ZoneId.of("Etc/GMT+6"), Locale.US))
    }

    @Test
    fun namesTheZonesOfATripBetweenClocks() {
        val start = Instant.parse("2026-12-10T09:31:00Z")
        val end = Instant.parse("2026-12-10T11:57:00Z")
        val paris = ZoneId.of("Europe/Paris")
        val across = Format.tripTimes(start, ZoneId.of("Europe/London"), end, paris, Locale.US)
        assertTrue(Regex("9:31\\sAM GMT – 12:57\\sPM (CET|GMT\\+1)").matches(across), across)
        // Two zones on the same clock read as one.
        assertEquals("10:31 AM – 12:57 PM", Format.tripTimes(start, paris, end, ZoneId.of("Europe/Berlin"), Locale.US))
    }
}
