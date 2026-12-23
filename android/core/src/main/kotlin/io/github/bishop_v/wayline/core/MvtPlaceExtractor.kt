package io.github.bishop_v.wayline.core

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.GZIPInputStream
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.roundToLong
import kotlin.math.sinh

/** What a downloaded map holds: places to search, and which files of the map's fonts its names are written with. */
class ExtractedPlaces(
    val places: List<Place>,
    /** The first code point of each block of 256 that the names use. */
    val glyphRanges: Set<Int>,
    /** Whether some names need the separate Devanagari font. */
    val devanagari: Boolean,
)

/** The code points that a map's names use, kept while its tiles are read. */
internal class NameLetters {
    val ranges = sortedSetOf<Int>()
    var devanagari = false

    fun add(text: String) {
        var index = 0
        while (index < text.length) {
            val point = text.codePointAt(index)
            // The map draws nothing beyond this, so there are no font files for it either.
            if (point <= 0xFFFF) ranges.add(point and 0xFF.inv())
            index += Character.charCount(point)
        }
    }
}

/**
 * Extracts searchable point places (`pois` and `places` vector tile layers) from a local PMTiles archive
 * so offline place search works in any city without any server-side files or `config/region.json`.
 */
object MvtPlaceExtractor {
    private val targetLayers = setOf("pois", "places")

    fun extractFromArchive(archiveFile: File, bounds: Bounds): List<Place> = readArchive(archiveFile, bounds).places

    fun readArchive(archiveFile: File, bounds: Bounds): ExtractedPlaces {
        // A place is in the tiles of many zooms, a little further off its spot in each wider one. Keep the closest.
        val best = LinkedHashMap<String, Pair<Int, Place>>()
        val letters = NameLetters()

        PmTiles.forEachTile(archiveFile) { z, x, y, rawBytes, compression ->
            val tileBytes = when (compression) {
                PMTILES_COMPRESSION_GZIP -> runCatching {
                    GZIPInputStream(ByteArrayInputStream(rawBytes)).use { it.readBytes() }
                }.getOrNull() ?: return@forEachTile
                PMTILES_COMPRESSION_NONE -> rawBytes
                else -> return@forEachTile
            }
            for (place in decodeTile(tileBytes, z, x, y, letters)) {
                val key = "${place.id}|${place.name}"
                val known = best[key]
                if (known == null || z >= known.first) best[key] = z to place
            }
        }
        // Two features can still be the same place, such as a park's point and its entrance sign.
        val seen = HashSet<String>()
        val ids = HashSet<String>()
        val places = best.values.sortedByDescending { it.first }.map { it.second }.filter { place ->
            val latBucket = (place.point.lat * 2000.0).roundToLong()
            val lonBucket = (place.point.lon * 2000.0).roundToLong()
            place.point in bounds && seen.add("${place.name.lowercase()}|$latBucket|$lonBucket")
        }.map { place ->
            // Lists on screen need every id to be different, whatever the archive numbers its features by.
            if (ids.add(place.id)) place else place.copy(id = "${place.id}:${place.name}:${place.point.toLatLonParam()}")
        }
        return ExtractedPlaces(places, letters.ranges, letters.devanagari)
    }

    fun decodeTile(tileBytes: ByteArray, z: Int, tileX: Long, tileY: Long): List<Place> =
        decodeTile(tileBytes, z, tileX, tileY, null)

    private fun decodeTile(tileBytes: ByteArray, z: Int, tileX: Long, tileY: Long, letters: NameLetters?): List<Place> {
        val out = ArrayList<Place>()
        val tileReader = ProtoReader(tileBytes, 0, tileBytes.size)
        while (tileReader.hasNext()) {
            val tag = tileReader.readTag() ?: break
            val field = tag ushr 3
            val wire = tag and 0x7
            if (field == 3 && wire == 2) {
                val slice = tileReader.readBytesSlice()
                parseLayer(tileBytes, slice.first, slice.second, z, tileX, tileY, out, letters)
            } else {
                tileReader.skipField(wire)
            }
        }
        return out
    }

    private fun parseLayer(
        buf: ByteArray,
        start: Int,
        end: Int,
        z: Int,
        tileX: Long,
        tileY: Long,
        out: MutableList<Place>,
        letters: NameLetters?,
    ) {
        var name = ""
        var extent = 4096
        val keys = ArrayList<String>()
        val values = ArrayList<String?>()
        val rawFeatures = ArrayList<Pair<Int, Int>>()

        val r = ProtoReader(buf, start, end)
        while (r.hasNext()) {
            val tag = r.readTag() ?: break
            val field = tag ushr 3
            val wire = tag and 0x7
            when {
                field == 1 && wire == 2 -> name = r.readString()
                field == 2 && wire == 2 -> rawFeatures += r.readBytesSlice()
                field == 3 && wire == 2 -> keys += r.readString()
                field == 4 && wire == 2 -> {
                    val vSlice = r.readBytesSlice()
                    values += parseValue(buf, vSlice.first, vSlice.second)
                }
                field == 5 && wire == 0 -> extent = r.readVarint().toInt().coerceAtLeast(1)
                else -> r.skipField(wire)
            }
        }

        if (letters != null) {
            for (value in values) if (value != null) letters.add(value)
            if (keys.any { it.startsWith("pgf:") }) letters.devanagari = true
        }
        if (name !in targetLayers || rawFeatures.isEmpty()) return

        for ((fStart, fEnd) in rawFeatures) {
            val place = parseFeature(buf, fStart, fEnd, keys, values, extent, z, tileX, tileY)
            if (place != null) out += place
        }
    }

    private fun parseValue(buf: ByteArray, start: Int, end: Int): String? {
        val r = ProtoReader(buf, start, end)
        var text: String? = null
        while (r.hasNext()) {
            val tag = r.readTag() ?: break
            val field = tag ushr 3
            val wire = tag and 0x7
            when {
                field == 1 && wire == 2 -> text = r.readString()
                field == 4 && wire == 0 -> text = r.readVarint().toString()
                field == 5 && wire == 0 -> text = r.readVarint().toString()
                field == 6 && wire == 0 -> {
                    val v = r.readVarint()
                    text = ((v ushr 1) xor -(v and 1L)).toString()
                }
                field == 7 && wire == 0 -> text = (r.readVarint() != 0L).toString()
                else -> r.skipField(wire)
            }
        }
        return text
    }

    private fun parseFeature(
        buf: ByteArray,
        start: Int,
        end: Int,
        keys: List<String>,
        values: List<String?>,
        extent: Int,
        z: Int,
        tileX: Long,
        tileY: Long,
    ): Place? {
        var featureId: Long? = null
        var geomType = 0
        val tags = ArrayList<Int>()
        val geom = ArrayList<Int>()

        val r = ProtoReader(buf, start, end)
        while (r.hasNext()) {
            val tag = r.readTag() ?: break
            val field = tag ushr 3
            val wire = tag and 0x7
            when {
                field == 1 && wire == 0 -> featureId = r.readVarint()
                field == 2 && wire == 2 -> r.readPackedVarints(tags)
                field == 2 && wire == 0 -> tags += r.readVarint().toInt()
                field == 3 && wire == 0 -> geomType = r.readVarint().toInt()
                field == 4 && wire == 2 -> r.readPackedVarints(geom)
                field == 4 && wire == 0 -> geom += r.readVarint().toInt()
                else -> r.skipField(wire)
            }
        }

        // Only decode point features (POINT == 1).
        if (geomType != 1 || geom.size < 3) return null

        var nameEn: String? = null
        var nameDefault: String? = null
        var kind = "place"
        var i = 0
        while (i + 1 < tags.size) {
            val k = keys.getOrNull(tags[i])
            val v = values.getOrNull(tags[i + 1])?.takeIf { it.isNotBlank() }
            if (k != null && v != null) {
                when (k) {
                    "name:en" -> nameEn = v
                    "name" -> nameDefault = v
                    "kind" -> kind = v
                }
            }
            i += 2
        }
        val label = (nameEn ?: nameDefault)?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (kind == "building" && nameEn == null && nameDefault == null) return null

        // First MoveTo command gives the tile pixel position.
        val cmdWord = geom[0]
        val cmd = cmdWord and 0x7
        val count = cmdWord ushr 3
        if (cmd != 1 || count < 1 || geom.size < 3) return null
        val px = unZigZag(geom[1])
        val py = unZigZag(geom[2])

        val n = (1L shl z).toDouble()
        val lon = ((tileX + px / extent.toDouble()) / n) * 360.0 - 180.0
        val yNorm = (tileY + py / extent.toDouble()) / n
        val lat = Math.toDegrees(atan(sinh(PI * (1.0 - 2.0 * yNorm))))
        val point = LonLat(lon, lat)
        val stableId = "offline:${featureId ?: "$label:${point.toLatLonParam()}"}"
        return Place(
            id = stableId,
            name = label,
            point = point,
            kind = kind,
        )
    }

    private fun unZigZag(value: Int): Int = (value ushr 1) xor -(value and 1)

    private class ProtoReader(
        private val buf: ByteArray,
        private var pos: Int,
        private val end: Int,
    ) {
        fun hasNext(): Boolean = pos < end

        fun readTag(): Int? {
            if (pos >= end) return null
            return readVarint().toInt()
        }

        fun readVarint(): Long {
            var result = 0L
            var shift = 0
            while (pos < end) {
                val b = buf[pos++].toInt() and 0xFF
                result = result or ((b.toLong() and 0x7FL) shl shift)
                if ((b and 0x80) == 0) return result
                shift += 7
            }
            return result
        }

        fun readBytesSlice(): Pair<Int, Int> {
            val len = readVarint().toInt().coerceAtLeast(0)
            val start = pos
            val sliceEnd = minOf(end.toLong(), start.toLong() + len).toInt()
            pos = sliceEnd
            return start to sliceEnd
        }

        fun readString(): String {
            val (s, e) = readBytesSlice()
            return String(buf, s, e - s, Charsets.UTF_8)
        }

        fun readPackedVarints(target: MutableList<Int>) {
            val (s, e) = readBytesSlice()
            val sub = ProtoReader(buf, s, e)
            while (sub.hasNext()) target += sub.readVarint().toInt()
        }

        fun skipField(wireType: Int) {
            when (wireType) {
                0 -> readVarint()
                1 -> pos = minOf(end, pos + 8)
                2 -> {
                    val len = readVarint().toInt().coerceAtLeast(0)
                    pos = minOf(end.toLong(), pos.toLong() + len).toInt()
                }
                5 -> pos = minOf(end, pos + 4)
                else -> pos = end
            }
        }
    }

    /** Builds a synthetic MVT v2.1 single-point tile for unit tests. */
    internal fun encodeSinglePointTile(
        layerName: String,
        name: String,
        kind: String,
        px: Int,
        py: Int,
        extent: Int = 4096,
        featureId: Long = 1L,
    ): ByteArray {
        fun varint(v: Long): ByteArray {
            val out = ByteArrayOutputStream()
            var n = v
            while (n >= 0x80L) {
                out.write(((n and 0x7FL) or 0x80L).toInt())
                n = n ushr 7
            }
            out.write(n.toInt())
            return out.toByteArray()
        }
        fun fieldBytes(fieldNum: Int, payload: ByteArray): ByteArray {
            val out = ByteArrayOutputStream()
            out.write(varint(((fieldNum shl 3) or 2).toLong()))
            out.write(varint(payload.size.toLong()))
            out.write(payload)
            return out.toByteArray()
        }
        fun fieldVarint(fieldNum: Int, value: Long): ByteArray {
            val out = ByteArrayOutputStream()
            out.write(varint(((fieldNum shl 3) or 0).toLong()))
            out.write(varint(value))
            return out.toByteArray()
        }
        fun zigZag(n: Int): Long = ((n shl 1) xor (n shr 31)).toLong() and 0xFFFFFFFFL

        val geomBytes = ByteArrayOutputStream().apply {
            write(varint(((1 shl 3) or 1).toLong())) // MoveTo(count=1) -> 9
            write(varint(zigZag(px)))
            write(varint(zigZag(py)))
        }.toByteArray()

        val tagBytes = ByteArrayOutputStream().apply {
            write(varint(0L)); write(varint(0L)) // key 0 -> val 0 ("name")
            write(varint(1L)); write(varint(1L)) // key 1 -> val 1 ("kind")
        }.toByteArray()

        val featurePayload = ByteArrayOutputStream().apply {
            write(fieldVarint(1, featureId))
            write(fieldBytes(2, tagBytes))
            write(fieldVarint(3, 1L)) // POINT
            write(fieldBytes(4, geomBytes))
        }.toByteArray()

        val valName = fieldBytes(1, name.toByteArray(Charsets.UTF_8))
        val valKind = fieldBytes(1, kind.toByteArray(Charsets.UTF_8))

        val layerPayload = ByteArrayOutputStream().apply {
            write(fieldVarint(15, 2L)) // version 2
            write(fieldBytes(1, layerName.toByteArray(Charsets.UTF_8)))
            write(fieldBytes(2, featurePayload))
            write(fieldBytes(3, "name".toByteArray(Charsets.UTF_8)))
            write(fieldBytes(3, "kind".toByteArray(Charsets.UTF_8)))
            write(fieldBytes(4, valName))
            write(fieldBytes(4, valKind))
            write(fieldVarint(5, extent.toLong()))
        }.toByteArray()

        return fieldBytes(3, layerPayload)
    }
}
