package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.text.Normalizer
import java.util.Locale

@Serializable
data class OfflineArea(
    val id: String,
    val name: String,
    val west: Double,
    val south: Double,
    val east: Double,
    val north: Double,
    val archiveFile: String,
    val placesFile: String,
    val sizeBytes: Long,
    val tileCount: Int,
    val placeCount: Int,
    val createdAtEpochMs: Long,
    val maxZoom: Int,
) {
    val bounds: Bounds
        get() = Bounds(west = west, south = south, east = east, north = north)
}

@Serializable
data class OfflinePlaceRecord(
    val id: String,
    val name: String,
    val lon: Double,
    val lat: Double,
    val kind: String,
) {
    fun toPlace(): Place = Place(
        id = id,
        name = name,
        point = LonLat(lon, lat),
        kind = kind,
    )

    companion object {
        fun fromPlace(place: Place) = OfflinePlaceRecord(
            id = place.id,
            name = place.name,
            lon = place.point.lon,
            lat = place.point.lat,
            kind = place.kind,
        )
    }
}

/** The files of the map's fonts and icons that a downloaded area draws with, as paths on the server. */
object OfflineMapAssets {
    const val FONT = "Noto Sans Regular"
    const val DEVANAGARI_FONT = "Noto Sans Devanagari Regular v1"

    /** Digits, Latin letters and punctuation, which any map needs. */
    private val always = listOf(0x0, 0x100, 0x2000)

    /** The files for names written with these blocks of 256 code points. */
    fun paths(glyphRanges: Set<Int>, devanagari: Boolean): List<String> {
        val icons = listOf("light", "dark").flatMap { theme ->
            listOf("", "@2x").flatMap { scale -> listOf("json", "png").map { "maps/sprites/$theme$scale.$it" } }
        }
        val fonts = if (devanagari) listOf(FONT, DEVANAGARI_FONT) else listOf(FONT)
        val ranges = (always + glyphRanges).distinct().sorted()
        return icons + fonts.flatMap { font -> ranges.map { "maps/fonts/$font/$it-${it + 255}.pbf" } }
    }
}

object OfflineAreaStore {
    private val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }

    fun encodeAreas(areas: List<OfflineArea>): String = json.encodeToString(areas)

    fun decodeAreas(raw: String): List<OfflineArea> =
        runCatching { json.decodeFromString<List<OfflineArea>>(raw) }.getOrDefault(emptyList())

    /** Files in the areas folder that no saved area uses, such as those of a download the phone cut short. */
    fun leftovers(files: List<String>, areas: List<OfflineArea>): List<String> {
        val used = areas.flatMap { listOf(it.archiveFile, it.placesFile) }.toSet()
        return files.filter { it !in used }
    }

    fun encodePlaces(places: List<Place>): String =
        json.encodeToString(places.map(OfflinePlaceRecord::fromPlace))

    fun decodePlaces(raw: String): List<Place> =
        runCatching { json.decodeFromString<List<OfflinePlaceRecord>>(raw).map { it.toPlace() } }
            .getOrDefault(emptyList())
}

object FormatBytes {
    fun format(bytes: Long): String {
        val safe = maxOf(0L, bytes)
        return when {
            safe < 1024L -> "$safe B"
            safe < 1024L * 1024L -> String.format(Locale.US, "%.0f KB", safe / 1024.0)
            safe < 1024L * 1024L * 1024L -> String.format(Locale.US, "%.1f MB", safe / (1024.0 * 1024.0))
            else -> String.format(Locale.US, "%.2f GB", safe / (1024.0 * 1024.0 * 1024.0))
        }
    }
}

/** Ensures free space covers temporary assembly and the places index before starting an offline download. */
object OfflineStorageCheck {
    const val HEADROOM_BYTES = 10L * 1024L * 1024L

    fun requiredBytes(estimatedBytes: Long): Long = maxOf(0L, estimatedBytes) * 2L + HEADROOM_BYTES

    fun insufficientSpaceMessage(estimatedBytes: Long, availableBytes: Long): String? {
        val required = requiredBytes(estimatedBytes)
        if (availableBytes >= required) return null
        return "Not enough free storage (need ${FormatBytes.format(required)}, ${FormatBytes.format(availableBytes)} available)."
    }
}

enum class SelectionHandle {
    TOP_LEFT,
    TOP_RIGHT,
    BOTTOM_LEFT,
    BOTTOM_RIGHT,
    MOVE,
}

/** Normalized [0..1] screen rectangle for selecting a custom offline download box. */
data class OfflineSelectionBox(
    val left: Double = 0.12,
    val top: Double = 0.22,
    val right: Double = 0.88,
    val bottom: Double = 0.72,
) {
    fun dragged(handle: SelectionHandle, dx: Double, dy: Double): OfflineSelectionBox {
        var l = left
        var t = top
        var r = right
        var b = bottom
        when (handle) {
            SelectionHandle.TOP_LEFT -> {
                l = (l + dx).coerceIn(MIN_MARGIN, r - MIN_SPAN)
                t = (t + dy).coerceIn(MIN_MARGIN, b - MIN_SPAN)
            }
            SelectionHandle.TOP_RIGHT -> {
                r = (r + dx).coerceIn(l + MIN_SPAN, MAX_MARGIN)
                t = (t + dy).coerceIn(MIN_MARGIN, b - MIN_SPAN)
            }
            SelectionHandle.BOTTOM_LEFT -> {
                l = (l + dx).coerceIn(MIN_MARGIN, r - MIN_SPAN)
                b = (b + dy).coerceIn(t + MIN_SPAN, MAX_MARGIN)
            }
            SelectionHandle.BOTTOM_RIGHT -> {
                r = (r + dx).coerceIn(l + MIN_SPAN, MAX_MARGIN)
                b = (b + dy).coerceIn(t + MIN_SPAN, MAX_MARGIN)
            }
            SelectionHandle.MOVE -> {
                val width = r - l
                val height = b - t
                l = (l + dx).coerceIn(MIN_MARGIN, MAX_MARGIN - width)
                t = (t + dy).coerceIn(MIN_MARGIN, MAX_MARGIN - height)
                r = l + width
                b = t + height
            }
        }
        return OfflineSelectionBox(left = l, top = t, right = r, bottom = b)
    }

    companion object {
        const val MIN_MARGIN = 0.05
        const val MAX_MARGIN = 0.95
        const val MIN_SPAN = 0.22
    }
}

/**
 * Offline search across extracted MVT places in downloaded areas, including quick category queries.
 */
object OfflinePlaceSearch {
    private val combiningMarks = Regex("\\p{M}+")
    private val categoryKinds: Map<String, Set<String>> = mapOf(
        "restaurants" to setOf("restaurant", "fast_food", "cafe", "bar"),
        "restaurant" to setOf("restaurant", "fast_food"),
        "food" to setOf("restaurant", "fast_food", "cafe", "bar", "bakery", "supermarket"),
        "coffee" to setOf("cafe"),
        "cafe" to setOf("cafe"),
        "parks" to setOf("park", "garden", "forest", "nature_reserve", "beach", "zoo"),
        "park" to setOf("park", "garden", "forest", "nature_reserve"),
        "transit" to setOf("station", "bus_stop", "tram_stop", "bus_station", "ferry_terminal", "light_rail", "subway_entrance"),
    )

    internal fun normalize(text: String): String {
        val nfd = Normalizer.normalize(text.trim(), Normalizer.Form.NFD)
        return combiningMarks.replace(nfd, "").lowercase(Locale.ROOT)
    }

    fun search(
        query: String,
        places: List<Place>,
        near: LonLat? = null,
        limit: Int = 30,
    ): List<Place> {
        val q = normalize(query)
        if (q.isEmpty()) return emptyList()
        val matchingKinds = categoryKinds[q]
        val words = q.split(Regex("\\s+")).filter { it.isNotEmpty() }

        return places.mapNotNull { place ->
            val name = normalize(place.name)
            val kind = place.kind.lowercase(Locale.ROOT)
            val score = when {
                name == q -> 0
                name.startsWith(q) -> 1
                matchingKinds != null && kind in matchingKinds -> 2
                name.contains(q) -> 3
                words.size > 1 && words.all { it in name } -> 4
                kind.replace('_', ' ') == q -> 5
                else -> return@mapNotNull null
            }
            val dist = near?.let { approximateMeters(it, place.point) } ?: 0.0
            Triple(score, dist, place)
        }
            .sortedWith(compareBy<Triple<Int, Double, Place>>({ it.first }, { it.second }, { it.third.name }))
            .take(limit)
            .map { it.third }
    }
}
