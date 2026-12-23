package io.github.bishop_v.wayline.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class MvtPlaceExtractorTest {
    @Test
    fun aBrokenTileDoesNotStopTheApp() {
        // A layer that says it is longer than any number of bytes, and one cut off halfway.
        val huge = byteArrayOf(0x1A, -1, -1, -1, -1, -1, -1, -1, -1, -1, 0x01, 0x0A)
        assertTrue(MvtPlaceExtractor.decodeTile(huge, z = 10, tileX = 1L, tileY = 1L).isEmpty())
        val good = MvtPlaceExtractor.encodeSinglePointTile(layerName = "pois", name = "Cafe", kind = "cafe", px = 1, py = 1)
        for (length in good.indices) MvtPlaceExtractor.decodeTile(good.copyOf(length), z = 10, tileX = 1L, tileY = 1L)
    }

    @Test
    fun decodesPoiAndPlacePointsWithAccurateCoordinates() {
        val rawTile = MvtPlaceExtractor.encodeSinglePointTile(
            layerName = "pois",
            name = "Café Florian",
            kind = "cafe",
            px = 2048,
            py = 2048,
            extent = 4096,
            featureId = 777L,
        )
        val decoded = MvtPlaceExtractor.decodeTile(rawTile, z = 0, tileX = 0, tileY = 0)
        assertEquals(1, decoded.size)
        val place = decoded.single()
        assertEquals("Café Florian", place.name)
        assertEquals("cafe", place.kind)
        // Center of tile (0,0) at z=0 is (lon=0, lat=0).
        assertTrue(kotlin.math.abs(place.point.lon) < 0.001)
        assertTrue(kotlin.math.abs(place.point.lat) < 0.001)
    }

    @Test
    fun ignoresUnknownVectorLayers() {
        val rawTile = MvtPlaceExtractor.encodeSinglePointTile(
            layerName = "roads",
            name = "Highway 1",
            kind = "highway",
            px = 1000,
            py = 1000,
        )
        val decoded = MvtPlaceExtractor.decodeTile(rawTile, z = 10, tileX = 10, tileY = 10)
        assertTrue(decoded.isEmpty())
    }
}
