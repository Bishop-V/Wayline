package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable

enum class TravelMode(val label: String, internal val motisMode: String) {
    CAR("Drive", "CAR"),
    TRANSIT("Transit", "TRANSIT"),
    WALK("Walk", "WALK"),
    BIKE("Bike", "BIKE"),
}

@Serializable
data class TripStop(val name: String = "", val lat: Double, val lon: Double)

@Serializable
data class Leg(
    val mode: String,
    val duration: Double,
    val distance: Double? = null,
    val startTime: String,
    val endTime: String,
    val from: TripStop,
    val to: TripStop,
    val routeShortName: String? = null,
    val routeLongName: String? = null,
    val headsign: String? = null,
    val agencyName: String? = null,
    val routeColor: String? = null,
    val legGeometry: EncodedLine,
) {
    val isTransit get() = mode !in streetModes
    val line: List<LonLat> get() = Polyline.decode(legGeometry)

    /** "201 Somerset" or the mode when the leg has no route name. */
    val label: String
        get() = routeShortName?.takeIf { it.isNotBlank() } ?: routeLongName?.takeIf { it.isNotBlank() }
            ?: mode.lowercase().replaceFirstChar { it.uppercase() }

    companion object {
        val streetModes = setOf("WALK", "BIKE", "CAR", "BIKE_RENTAL", "CAR_PARKING", "FLEX", "RENTAL", "ODM")
    }
}

/** One way to make a trip: a street route from MOTIS, or a transit trip from the server (see Transit.kt). */
@Serializable
data class Journey(
    val duration: Double,
    val startTime: String,
    val endTime: String,
    val legs: List<Leg>,
    val transfers: Int = 0,
    /** The time zones where a transit trip starts and ends, when the planner knows them. */
    val startTimeZone: String? = null,
    val endTimeZone: String? = null,
    /** Whether Transitous planned the trip, which asks apps to credit it. */
    val fromTransitous: Boolean = false,
) {
    val distanceMeters get() = legs.sumOf { it.distance ?: 0.0 }
    val walkingSeconds get() = legs.filter { it.mode == "WALK" }.sumOf { it.duration }
    val bounds get() = Bounds.around(legs.flatMap { it.line })

    /** Transit route names in order, for example "201 › 3", or null for a street route. */
    val transitSummary: String?
        get() = legs.filter { it.isTransit }.map { it.label }.takeIf { it.isNotEmpty() }?.joinToString(" › ")
}

@Serializable
internal data class PlanResponse(val direct: List<Journey> = emptyList())
