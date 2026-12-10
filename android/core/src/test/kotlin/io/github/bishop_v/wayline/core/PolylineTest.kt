package io.github.bishop_v.wayline.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class PolylineTest {
    private fun assertNear(expected: LonLat, actual: LonLat) {
        assertEquals(expected.lon, actual.lon, 1e-9)
        assertEquals(expected.lat, actual.lat, 1e-9)
    }

    @Test
    fun decodesGoogleExampleAtFiveDigits() {
        val points = Polyline.decode("_p~iF~ps|U_ulLnnqC_mqNvxq`@", precision = 5)
        assertEquals(3, points.size)
        assertNear(LonLat(-120.2, 38.5), points[0])
        assertNear(LonLat(-120.95, 40.7), points[1])
        assertNear(LonLat(-126.453, 43.252), points[2])
    }

    @Test
    fun stopsAtTheGivenLength() {
        assertEquals(2, Polyline.decode("_p~iF~ps|U_ulLnnqC_mqNvxq`@", precision = 5, length = 2).size)
    }

    @Test
    fun rejectsBrokenGeometry() {
        assertFailsWith<IllegalArgumentException> { Polyline.decode("_p~iF~ps|U_", precision = 5) }
    }
}
