package io.github.bishop_v.wayline.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class StartViewTest {
    // Points inside whatever the region covers, so the test holds for any city.
    private val region = Region(RegionConfig(
        id = "test", name = "Test", timeZone = "UTC", center = listOf(10.0, 50.0),
        mapBounds = listOf(9.0, 49.0, 11.0, 51.0), minZoom = 8.0, maxZoom = 18.0, coverage = emptyList(), archive = "test.pmtiles",
    ))
    private val here = LonLat(9.5, 49.5)
    private val there = LonLat(10.5, 50.5)

    @Test
    fun opensAtTheLastKnownPosition() {
        assertEquals(StartView(here, StartViews.LOCATION_ZOOM), StartViews.choose(region, here, StartView(there, 9.0)))
    }

    @Test
    fun opensWhereTheMapWasLeftWithoutALocation() {
        assertEquals(StartView(there, 9.0), StartViews.choose(region, null, StartView(there, 9.0)))
    }

    @Test
    fun skipsPointsOffTheMap() {
        val far = LonLat(-120.0, 49.0)
        assertEquals(StartView(region.center, StartViews.DEFAULT_ZOOM), StartViews.choose(region, far, StartView(far, 12.0)))
    }

    @Test
    fun farMovesJump() {
        assertTrue(StartViews.tooFarToAnimate(200.0, 1000.0, 11.0))
        assertTrue(StartViews.tooFarToAnimate(4000.0, 1000.0, 0.0))
        assertFalse(StartViews.tooFarToAnimate(300.0, 1000.0, 2.0))
    }
}
