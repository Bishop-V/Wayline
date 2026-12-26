package io.github.bishop_v.wayline.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.text.Normalizer
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.cos
import kotlin.math.hypot

/** Detailed OpenStreetMap metadata fetched on demand for a selected place. */
data class PlaceDetails(
    val osmId: String? = null,
    val address: String? = null,
    val openingHours: String? = null,
    val wheelchair: String? = null,
    val phone: String? = null,
    val website: String? = null,
    val operator: String? = null,
    val network: String? = null,
    val cuisine: String? = null,
    val checkDate: String? = null,
    val practicalDetails: PracticalDetails? = null,
)

@Serializable
data class OsmElement(
    val type: String = "",
    val id: Long = 0,
    val lat: Double? = null,
    val lon: Double? = null,
    val nodes: List<Long> = emptyList(),
    val tags: Map<String, String> = emptyMap(),
) {
    val osmId: String?
        get() = if (type.isNotEmpty() && id > 0) "$type/$id" else null
}

@Serializable
data class OsmMapResponse(
    val elements: List<OsmElement> = emptyList(),
)

/** Mirrors src/osm-details.ts placeFieldsFromTags without copying any third-party datasets. */
fun placeDetailsFromTags(tags: Map<String, String>, osmId: String? = null): PlaceDetails {
    fun tag(vararg keys: String): String? = keys.firstNotNullOfOrNull { key ->
        tags[key]?.trim()?.takeIf { it.isNotEmpty() }
    }

    val streetLine = listOfNotNull(tag("addr:housenumber"), tag("addr:street"))
        .joinToString(" ")
        .takeIf { it.isNotEmpty() }
    val unit = tag("addr:unit")?.let { "Unit $it" }
    val streetAndUnit = listOfNotNull(streetLine, unit).joinToString(", ").takeIf { it.isNotEmpty() }
    val address = listOfNotNull(
        streetAndUnit,
        tag("addr:city"),
        tag("addr:province", "addr:state"),
        tag("addr:postcode"),
    ).joinToString(", ").takeIf { it.isNotEmpty() }

    return PlaceDetails(
        osmId = osmId,
        address = address,
        openingHours = tag("opening_hours"),
        wheelchair = tag("wheelchair"),
        phone = tag("contact:phone", "phone"),
        website = tag("contact:website", "website"),
        operator = tag("operator"),
        network = tag("network"),
        cuisine = tag("cuisine"),
        checkDate = tag("check_date", "survey:date"),
        practicalDetails = GoodToKnow.extractPracticalDetails(tags),
    )
}

/**
 * Fetches rich place details (opening hours, accessibility, phone, website, Good to know facts)
 * from the OpenStreetMap v0.6 API in any city. Errors return null because details are optional.
 */
class OsmApi(
    baseUrl: String = "https://api.openstreetmap.org",
    private val client: OkHttpClient,
    private val userAgent: String,
) {
    private val base = (if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/").toHttpUrl()
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun fetchDetails(place: Place): PlaceDetails? {
        val explicitId = parseOsmId(place.osmId) ?: parseOsmId(place.id)
        if (explicitId != null) {
            fetchById("${explicitId.first}/${explicitId.second}")?.let { return it }
        }
        if (place.isDroppedPin) return null
        return fetchFromBbox(place)
    }

    suspend fun fetchById(osmId: String): PlaceDetails? {
        val parsed = parseOsmId(osmId) ?: return null
        val url = base.newBuilder()
            .addPathSegments("api/0.6/${parsed.first}/${parsed.second}.json")
            .build()
        val response = getJson<OsmMapResponse>(url) ?: return null
        val element = response.elements.firstOrNull {
            it.type == parsed.first && it.id == parsed.second
        } ?: response.elements.firstOrNull() ?: return null
        if (element.tags.isEmpty()) return null
        return placeDetailsFromTags(element.tags, element.osmId ?: "${parsed.first}/${parsed.second}")
    }

    suspend fun fetchArrivalGuidance(destination: LonLat, includeParking: Boolean): ArrivalGuidance? {
        if (!destination.lat.isFinite() || !destination.lon.isFinite()) return null
        val box = ArrivalGuidanceRules.boundingBox(destination, includeParking)
        val bbox = String.format(Locale.ROOT, "%.6f,%.6f,%.6f,%.6f", box.west, box.south, box.east, box.north)
        val url = base.newBuilder()
            .addPathSegments("api/0.6/map.json")
            .addQueryParameter("bbox", bbox)
            .build()
        val response = getJson<OsmMapResponse>(url) ?: return null
        return ArrivalGuidanceRules.extract(response.elements, destination, includeParking)
    }

    private suspend fun fetchFromBbox(place: Place): PlaceDetails? {
        val point = place.point
        if (!point.lat.isFinite() || !point.lon.isFinite()) return null
        val meters = 45.0
        val latDelta = meters / METERS_PER_DEGREE
        val cosLat = cos(Math.toRadians(point.lat)).coerceAtLeast(0.1)
        val lonDelta = meters / (METERS_PER_DEGREE * cosLat)
        val bbox = String.format(
            Locale.ROOT,
            "%.6f,%.6f,%.6f,%.6f",
            point.lon - lonDelta,
            point.lat - latDelta,
            point.lon + lonDelta,
            point.lat + latDelta,
        )
        val url = base.newBuilder()
            .addPathSegments("api/0.6/map.json")
            .addQueryParameter("bbox", bbox)
            .build()
        val response = getJson<OsmMapResponse>(url) ?: return null
        val matched = matchElement(place, response.elements) ?: return null
        return placeDetailsFromTags(matched.tags, matched.osmId)
    }

    private suspend inline fun <reified T> getJson(url: okhttp3.HttpUrl): T? {
        return try {
            val request = Request.Builder()
                .url(url)
                .header("User-Agent", userAgent)
                .header("Accept", "application/json")
                .build()
            val response = client.newCall(request).awaitResponse()
            // The body can still be arriving, so read it off the main thread.
            val body = withContext(Dispatchers.IO) {
                response.use { if (it.isSuccessful) it.body?.string() else null }
            } ?: return null
            json.decodeFromString<T>(body)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Throwable) {
            null
        }
    }

    companion object {
        private const val METERS_PER_DEGREE = 111_320.0
        private val osmIdRegex = Regex("(?:^|:)(node|way|relation)/(\\d+)$")
        private val combiningMarks = Regex("\\p{M}+")
        private val nonWord = Regex("[^\\p{L}\\p{N}]+")
        private val transitRailValues = setOf("station", "halt", "tram_stop", "platform", "subway_entrance")

        internal fun parseOsmId(raw: String?): Pair<String, Long>? {
            if (raw.isNullOrBlank()) return null
            val match = osmIdRegex.find(raw.trim()) ?: return null
            val id = match.groupValues[2].toLongOrNull() ?: return null
            return match.groupValues[1] to id
        }

        internal fun normalizeName(raw: String?): String {
            if (raw.isNullOrBlank()) return ""
            val nfd = Normalizer.normalize(raw, Normalizer.Form.NFD)
            return combiningMarks.replace(nfd, "")
                .lowercase(Locale.ROOT)
                .let { nonWord.replace(it, " ") }
                .trim()
        }

        internal fun matchElement(place: Place, elements: List<OsmElement>): OsmElement? {
            if (elements.isEmpty()) return null
            val nodePositions = HashMap<Long, LonLat>()
            for (el in elements) {
                if (el.type == "node" && el.lat != null && el.lon != null) {
                    nodePositions[el.id] = LonLat(el.lon, el.lat)
                }
            }

            fun positionOf(el: OsmElement): LonLat? {
                if (el.lat != null && el.lon != null) return LonLat(el.lon, el.lat)
                val pts = el.nodes.mapNotNull { nodePositions[it] }
                if (pts.isEmpty()) return null
                return LonLat(pts.map { it.lon }.average(), pts.map { it.lat }.average())
            }

            fun metersFromPlace(pos: LonLat?): Double {
                if (pos == null) return 999.0
                val cosLat = cos(Math.toRadians(place.point.lat)).coerceAtLeast(0.1)
                val dx = (pos.lon - place.point.lon) * METERS_PER_DEGREE * cosLat
                val dy = (pos.lat - place.point.lat) * METERS_PER_DEGREE
                return hypot(dx, dy)
            }

            fun isTransitElement(tags: Map<String, String>): Boolean =
                tags["public_transport"] != null ||
                    tags["highway"] == "bus_stop" ||
                    tags["railway"] in transitRailValues ||
                    tags["amenity"] == "bus_station"

            fun hasUsefulTags(tags: Map<String, String>): Boolean =
                tags["opening_hours"] != null ||
                    tags["wheelchair"] != null ||
                    tags["contact:phone"] != null ||
                    tags["phone"] != null ||
                    tags["contact:website"] != null ||
                    tags["website"] != null ||
                    tags["addr:street"] != null ||
                    tags["addr:housenumber"] != null ||
                    GoodToKnow.extractPracticalDetails(tags) != null ||
                    tags["amenity"] != null ||
                    tags["shop"] != null ||
                    tags["tourism"] != null ||
                    tags["leisure"] != null ||
                    isTransitElement(tags)

            val targetName = normalizeName(place.name)
            val candidates = elements.mapNotNull { el ->
                if (el.tags.isEmpty()) return@mapNotNull null
                val dist = metersFromPlace(positionOf(el))
                if (dist > 55.0) return@mapNotNull null
                val names = listOfNotNull(
                    el.tags["name"],
                    el.tags["official_name"],
                    el.tags["short_name"],
                    el.tags["brand"],
                ).map(::normalizeName).filter { it.isNotEmpty() }
                Triple(el, dist, names)
            }

            if (targetName.isNotEmpty()) {
                candidates
                    .filter { (_, _, names) -> targetName in names }
                    .minByOrNull { (_, dist, _) -> dist }
                    ?.let { return it.first }
            }

            if (place.isTransitStop) {
                candidates
                    .filter { (el, dist, _) -> dist <= 35.0 && isTransitElement(el.tags) }
                    .minByOrNull { (_, dist, _) -> dist }
                    ?.let { return it.first }
            }

            if (targetName.isNotEmpty()) {
                candidates
                    .filter { (_, dist, names) ->
                        dist <= 35.0 && names.any { n -> n.contains(targetName) || targetName.contains(n) }
                    }
                    .minByOrNull { (_, dist, _) -> dist }
                    ?.let { return it.first }
            }

            return candidates
                .filter { (el, dist, names) -> dist <= 35.0 && names.isNotEmpty() && hasUsefulTags(el.tags) }
                .minByOrNull { (_, dist, _) -> dist }
                ?.first
        }
    }
}

private suspend fun Call.awaitResponse(): Response = suspendCancellableCoroutine { cont ->
    cont.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
            cont.resumeWithException(e)
        }

        override fun onResponse(call: Call, response: Response) {
            cont.resume(response)
        }
    })
}
