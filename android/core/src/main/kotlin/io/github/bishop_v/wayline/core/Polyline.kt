package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable
import kotlin.math.pow

/** An encoded polyline as MOTIS returns it. Length is the number of points. */
@Serializable
data class EncodedLine(val points: String, val precision: Int = 6, val length: Int = Int.MAX_VALUE)

object Polyline {
    /** Decodes Google's encoded polyline format at the given precision. */
    fun decode(points: String, precision: Int = 6, length: Int = Int.MAX_VALUE): List<LonLat> {
        val factor = 10.0.pow(precision)
        val result = ArrayList<LonLat>()
        var offset = 0
        var lat = 0L
        var lon = 0L
        fun readDelta(): Long {
            var value = 0L
            var shift = 0
            while (offset < points.length && shift <= 60) {
                val byte = points[offset++].code - 63
                if (byte !in 0..63) break
                value = value or ((byte and 0x1f).toLong() shl shift)
                if (byte < 0x20) return if (value and 1L != 0L) (value shr 1).inv() else value shr 1
                shift += 5
            }
            throw IllegalArgumentException("Unexpected route geometry")
        }
        while (offset < points.length && result.size < length) {
            lat += readDelta()
            lon += readDelta()
            result.add(LonLat(lon / factor, lat / factor))
        }
        return result
    }

    fun decode(line: EncodedLine) = decode(line.points, line.precision, line.length)
}
