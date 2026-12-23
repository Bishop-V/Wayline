package io.github.bishop_v.wayline.core

import java.io.File
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RegionTest {
    // The app ships the web app's own config/region.json, so test against the real file.
    private val region = Region.parse(File("../../config/region.json").readText())

    @Test
    fun readsTheWebAppsRegion() {
        assertTrue(region.name.isNotBlank())
        assertTrue(region.onMap(region.center))
        assertFalse(region.onMap(LonLat(0.0, 0.0)))
        assertTrue(region.config.archive.endsWith(".pmtiles"))
    }

    @Test
    fun findsCoverageByService() {
        val config = RegionConfig(
            id = "test", name = "Test", timeZone = "UTC", center = listOf(0.5, 0.5), mapBounds = listOf(0.0, 0.0, 3.0, 1.0),
            minZoom = 5.0, maxZoom = 15.0, archive = "test.pmtiles",
            coverage = listOf(
                CoverageArea("a", "Alpha", listOf(0.0, 0.0, 1.0, 1.0), listOf(Service.SEARCH, Service.TRANSIT)),
                CoverageArea("b", "Beta", listOf(2.0, 0.0, 3.0, 1.0), listOf(Service.SEARCH)),
            ),
        )
        val test = Region(config)
        assertEquals("Alpha", test.coverageAt(LonLat(0.5, 0.5), Service.TRANSIT)?.name)
        assertNull(test.coverageAt(LonLat(2.5, 0.5), Service.TRANSIT))
        assertEquals("Alpha and Beta", test.coverageNames(Service.SEARCH))
    }

    @Test
    fun usesTheFixedTimeZoneFromItsStartDate() {
        val fixed = region.config.fixedTimeZone ?: return
        assertEquals(fixed.id, region.zoneAt(Instant.parse(fixed.from)).id)
        assertEquals(region.config.timeZone, region.zoneAt(Instant.parse(fixed.from).minusSeconds(1)).id)
    }

    @Test
    fun usesAStopsOwnTimeZone() {
        val now = Instant.parse("2026-12-10T12:00:00Z")
        assertEquals("Asia/Tokyo", region.zoneAt(now, "Asia/Tokyo").id)
        for (zone in listOf(null, region.config.timeZone, "Not/AZone")) assertEquals(region.zoneAt(now), region.zoneAt(now, zone))
    }
}
