package io.github.bishop_v.wayline.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlin.math.roundToInt

/** A freely licensed photo of a place, with the credit to show beside it. */
@Serializable
data class PlacePhoto(
    val url: String,
    val page: String,
    val author: String? = null,
    val license: String,
    @SerialName("license_url") val licenseUrl: String? = null,
) {
    /** "Jane Doe · CC BY-SA 4.0", as the web app credits a photo. */
    val credit get() = listOfNotNull(author?.takeIf { it.isNotBlank() }, license.takeIf { it.isNotBlank() }).joinToString(" · ")
}

@Serializable
internal data class PlacePhotosResponse(val photos: List<PlacePhoto> = emptyList())

/** One review of a place from Mangrove, the open review service. */
@Serializable
data class PlaceReview(
    val signature: String,
    val nickname: String? = null,
    /** Out of 100, as Mangrove keeps it. */
    val rating: Int? = null,
    val opinion: String? = null,
    val issued: String? = null,
    val license: String,
    val url: String,
) {
    /** The rating in whole stars, 1 to 5. */
    val stars get() = rating?.let { (it / 20.0).roundToInt().coerceIn(1, 5) }
}

@Serializable
data class RatingSummary(val average: Double? = null, val count: Int = 0)

@Serializable
data class PlaceReviews(val reviews: List<PlaceReview> = emptyList(), val summary: RatingSummary = RatingSummary())

/** The server's id for a place from OpenStreetMap, such as `osm:node:123`, or null when the place has none. */
fun serverPlaceId(place: Place): String? {
    if (place.id.startsWith("osm:")) return place.id
    val parts = place.osmId?.split('/') ?: return null
    if (parts.size != 2 || parts[0] !in setOf("node", "way", "relation") || parts[1].toLongOrNull() == null) return null
    return "osm:${parts[0]}:${parts[1]}"
}

/** Kinds of transit service, in the order a station page groups its departures. Mirrors src/transit-lines.ts. */
enum class ServiceKind(val group: String) {
    RAIL("Trains"),
    METRO("Metro and subway"),
    LIGHT_RAIL("Light rail and trams"),
    BUS("Buses"),
    FERRY("Ferries"),
    CABLE("Cable cars and funiculars"),
    AIR("Flights"),
    OTHER("Other services"),
    ;

    companion object {
        fun of(mode: String) = when (mode) {
            "RAIL", "HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "REGIONAL_FAST_RAIL", "REGIONAL_RAIL", "SUBURBAN" -> RAIL
            "SUBWAY", "METRO" -> METRO
            "TRAM" -> LIGHT_RAIL
            "BUS", "COACH" -> BUS
            "FERRY" -> FERRY
            "FUNICULAR", "AERIAL_LIFT", "AREAL_LIFT", "CABLE_CAR" -> CABLE
            "AIRPLANE" -> AIR
            else -> OTHER
        }
    }
}

/** Departures grouped by kind of service, keeping each group's time order. */
fun departureGroups(departures: List<Departure>): List<Pair<ServiceKind, List<Departure>>> =
    ServiceKind.entries.mapNotNull { kind ->
        departures.filter { ServiceKind.of(it.mode) == kind }.takeIf { it.isNotEmpty() }?.let { kind to it }
    }

/** The address to view or edit the place on OpenStreetMap, and to report a problem with the map there. */
fun osmLinks(place: Place): Pair<String, String> {
    val map = "map=17/${place.point.lat}/${place.point.lon}"
    val view = place.osmId?.let { "https://www.openstreetmap.org/$it" } ?: "https://www.openstreetmap.org/#$map"
    return view to "https://www.openstreetmap.org/note/new#$map"
}
