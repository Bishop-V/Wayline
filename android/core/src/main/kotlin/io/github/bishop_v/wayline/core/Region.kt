package io.github.bishop_v.wayline.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.Instant
import java.time.ZoneId

/** A capability that a deployment provides only in some areas, as in the web app's config/region.json. */
@Serializable
enum class Service {
    @SerialName("search") SEARCH,
    @SerialName("routing") ROUTING,
    @SerialName("transit") TRANSIT,
}

@Serializable
data class CoverageArea(val id: String, val name: String, val bounds: List<Double>, val services: List<Service>) {
    val box get() = Bounds.of(bounds)
}

@Serializable
data class FixedTimeZone(val from: String, val id: String)

/** The parts of config/region.json the app reads. The build copies that file into the app. */
@Serializable
data class RegionConfig(
    val id: String,
    val name: String,
    val administrativeArea: String? = null,
    val area: String? = null,
    val timeZone: String,
    val fixedTimeZone: FixedTimeZone? = null,
    val center: List<Double>,
    val mapBounds: List<Double>,
    val minZoom: Double,
    val maxZoom: Double,
    val coverage: List<CoverageArea>,
    val archive: String,
)

class Region(val config: RegionConfig) {
    val name get() = config.name
    val center get() = LonLat(config.center[0], config.center[1])

    /** Where the basemap draws. */
    val mapBounds = Bounds.of(config.mapBounds)

    fun onMap(point: LonLat) = point in mapBounds

    /** The coverage area that provides a service at the point, if any. */
    fun coverageAt(point: LonLat, service: Service) =
        config.coverage.firstOrNull { service in it.services && point in it.box }

    /** The names of the areas that provide a service, for messages such as "within Calgary and Edmonton". */
    fun coverageNames(service: Service): String {
        val names = config.coverage.filter { service in it.services }.map { it.name }
        return when (names.size) {
            0 -> ""
            1 -> names[0]
            2 -> names[0] + " and " + names[1]
            else -> names.dropLast(1).joinToString(", ") + ", and " + names.last()
        }
    }

    /** The time zone for clock times shown in this region at an instant. */
    fun zoneAt(instant: Instant): ZoneId {
        val fixed = config.fixedTimeZone
        return if (fixed != null && !instant.isBefore(Instant.parse(fixed.from))) ZoneId.of(fixed.id) else ZoneId.of(config.timeZone)
    }

    /** A named zone's clock at a moment, or the region's own for its zone, an unknown one or none. */
    fun zoneAt(instant: Instant, timeZone: String?): ZoneId =
        if (timeZone == null || timeZone == config.timeZone) zoneAt(instant)
        else runCatching { ZoneId.of(timeZone) }.getOrElse { zoneAt(instant) }

    companion object {
        private val json = Json { ignoreUnknownKeys = true }
        fun parse(text: String) = Region(json.decodeFromString<RegionConfig>(text))
    }
}
