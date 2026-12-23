package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.pow

// Shared search models: on-device recent searches, result filters, and "Search this area" threshold.
// Mirrored in ios/Core/Sources/WaylineCore/Search.swift. Ranking always comes from the server.

/** A search query or picked place kept on-device only. Never sent to the server. */
@Serializable
data class RecentSearch(
    val id: String,
    val query: String,
    val subtitle: String? = null,
    val placeId: String? = null,
    val lat: Double? = null,
    val lon: Double? = null,
    val kind: String? = null,
    val timestampMs: Long = 0L,
)

object RecentSearches {
    const val MAX_ITEMS = 12
    private val json = Json { ignoreUnknownKeys = true }

    fun add(existing: List<RecentSearch>, item: RecentSearch): List<RecentSearch> {
        val trimmed = item.query.trim()
        if (trimmed.isEmpty()) return existing
        val normalized = trimmed.lowercase(Locale.ROOT)
        val cleaned = item.copy(query = trimmed)
        val filtered = existing.filterNot { current ->
            (cleaned.placeId != null && current.placeId == cleaned.placeId) ||
                (cleaned.placeId == null && current.placeId == null && current.query.trim().lowercase(Locale.ROOT) == normalized)
        }
        return (listOf(cleaned) + filtered).take(MAX_ITEMS)
    }

    fun remove(existing: List<RecentSearch>, id: String): List<RecentSearch> =
        existing.filterNot { it.id == id }

    fun clear(): List<RecentSearch> = emptyList()

    fun encode(items: List<RecentSearch>): String =
        json.encodeToString(items)

    fun decode(raw: String?): List<RecentSearch> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching { json.decodeFromString<List<RecentSearch>>(raw) }.getOrDefault(emptyList()).take(MAX_ITEMS)
    }
}

/** Filters applied on top of server-ranked search results without re-ranking them. */
data class SearchFilter(
    val openNow: Boolean = false,
    val minRating: Double? = null,
    val maxPrice: Int? = null,
    val category: String? = null,
) {
    val isEmpty: Boolean
        get() = !openNow && minRating == null && maxPrice == null && category == null

    val activeCount: Int
        get() = (if (openNow) 1 else 0) +
            (if (minRating != null) 1 else 0) +
            (if (maxPrice != null) 1 else 0) +
            (if (category != null) 1 else 0)

    fun clear(): SearchFilter = SearchFilter()

    /** Keeps matching places in the exact order returned by the server. */
    fun apply(
        places: List<Place>,
        now: Instant = Instant.now(),
        zoneFor: (LonLat) -> ZoneId? = { null },
    ): List<Place> {
        if (isEmpty) return places
        return places.filter { place ->
            if (openNow) {
                val hours = place.openingHours ?: return@filter false
                val evaluated = PlaceHours.evaluate(hours, now = now, zone = zoneFor(place.point))
                if (evaluated?.open != true) return@filter false
            }
            if (minRating != null) {
                val rating = place.rating ?: return@filter false
                if (rating < minRating) return@filter false
            }
            if (maxPrice != null) {
                val price = place.priceLevel ?: return@filter false
                if (price > maxPrice) return@filter false
            }
            if (category != null) {
                if (!place.kind.equals(category, ignoreCase = true)) return@filter false
            }
            true
        }
    }

    companion object {
        val ratingOptions = listOf(3.0, 4.0, 4.5)
        val priceOptions = listOf(1, 2, 3, 4)

        fun availablePrices(places: List<Place>): List<Int> =
            places.mapNotNull { it.priceLevel }.filter { it in 1..4 }.distinct().sorted()

        fun hasRatings(places: List<Place>): Boolean =
            places.any { it.rating != null }

        fun availableCategories(places: List<Place>): List<String> =
            places.map { it.kind }
                .filter { it.isNotBlank() && it != "address" && it != "Coordinates" && it != "place" }
                .distinct()
                .take(8)
    }
}

/** Decides when to show the "Search this area" button after the map moves from the last searched view. */
object SearchAreaPrompt {
    const val MIN_MOVE_METERS = 350.0
    const val DEFAULT_MOVE_METERS = 500.0
    const val MIN_ZOOM_DELTA = 1.5

    fun shouldShow(
        searchCenter: LonLat?,
        currentCenter: LonLat,
        searchZoom: Double? = null,
        currentZoom: Double? = null,
    ): Boolean {
        if (searchCenter == null) return false
        if (searchZoom != null && currentZoom != null && abs(currentZoom - searchZoom) >= MIN_ZOOM_DELTA) {
            return true
        }
        val threshold = if (currentZoom != null) {
            max(MIN_MOVE_METERS, 2_000.0 * 2.0.pow(13.0 - currentZoom))
        } else {
            DEFAULT_MOVE_METERS
        }
        return approximateMeters(searchCenter, currentCenter) >= threshold
    }
}
