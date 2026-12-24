package io.github.bishop_v.wayline.core

import kotlin.math.cos
import kotlin.math.hypot

/** A position in degrees. Longitude comes first, as in GeoJSON and the web app. */
data class LonLat(val lon: Double, val lat: Double) {
    /** "lat,lon" with six decimals, the form MOTIS expects. */
    fun toLatLonParam(): String = "%.6f,%.6f".format(java.util.Locale.ROOT, lat, lon)
}

/** West, south, east, north in degrees. */
data class Bounds(val west: Double, val south: Double, val east: Double, val north: Double) {
    operator fun contains(point: LonLat): Boolean {
        val inLon = if (west <= east) point.lon in west..east else (point.lon >= west || point.lon <= east)
        return inLon && point.lat in south..north
    }

    val center: LonLat
        get() {
            val lon = if (west <= east) {
                (west + east) / 2.0
            } else {
                val raw = (west + (east + 360.0)) / 2.0
                if (raw > 180.0) raw - 360.0 else raw
            }
            return LonLat(lon, (south + north) / 2.0)
        }

    companion object {
        fun of(values: List<Double>): Bounds {
            require(values.size == 4) { "Bounds need west, south, east and north" }
            return Bounds(values[0], values[1], values[2], values[3])
        }

        /** The smallest box around the points, or null when there are none. */
        fun around(points: Iterable<LonLat>): Bounds? {
            var bounds: Bounds? = null
            for (point in points) {
                bounds = bounds?.let {
                    Bounds(minOf(it.west, point.lon), minOf(it.south, point.lat), maxOf(it.east, point.lon), maxOf(it.north, point.lat))
                } ?: Bounds(point.lon, point.lat, point.lon, point.lat)
            }
            return bounds
        }
    }
}

/** Approximate ground distance in metres, good enough for short distances like "is this address nearby". */
fun approximateMeters(a: LonLat, b: LonLat): Double =
    111_195.0 * hypot((b.lon - a.lon) * cos(Math.toRadians(a.lat)), b.lat - a.lat)
