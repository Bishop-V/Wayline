package io.github.bishop_v.wayline.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import java.time.Instant

enum class TravelMode(val label: String, internal val motisMode: String) {
    CAR("Drive", "CAR"),
    TRANSIT("Transit", "TRANSIT"),
    WALK("Walk", "WALK"),
    BIKE("Bike", "BIKE"),
}

@Serializable
data class TripStop(
    val name: String = "",
    val lat: Double,
    val lon: Double,
    /** The platform or track, where the timetable gives one. */
    val track: String? = null,
    /** The time zone a transit stop's times are read in, when the planner knows it. */
    val timeZone: String? = null,
) {
    val point get() = LonLat(lon, lat)

    companion object {
        fun at(name: String, point: LonLat) = TripStop(name, point.lat, point.lon)
    }
}

/** A step as the timetable planner sends it: a direction and a street, which read as one instruction. */
@Serializable
data class MotisStep(
    val relativeDirection: String? = null,
    val streetName: String? = null,
    val distance: Double = 0.0,
    val polyline: EncodedLine? = null,
)

/** One instruction in a leg's step list: "Turn left onto Main Street", and where it happens. */
data class TripStep(val instruction: String, val distance: Double, val location: LonLat?)

internal fun stepInstruction(direction: String?, street: String?): String {
    val name = street?.takeIf { it.isNotBlank() }
    val verb = when (direction) {
        "DEPART" -> "Head"
        "LEFT" -> "Turn left"
        "RIGHT" -> "Turn right"
        "SLIGHTLY_LEFT" -> "Bear left"
        "SLIGHTLY_RIGHT" -> "Bear right"
        "HARD_LEFT" -> "Turn sharp left"
        "HARD_RIGHT" -> "Turn sharp right"
        "UTURN_LEFT", "UTURN_RIGHT" -> "Make a U-turn"
        "CIRCLE_CLOCKWISE", "CIRCLE_COUNTERCLOCKWISE" -> "At the roundabout, continue"
        "ELEVATOR" -> "Take the elevator"
        "STAIRS" -> "Take the stairs"
        else -> "Continue"
    }
    if (name == null) return verb
    return verb + (if (direction == "DEPART") " along " else " onto ") + name
}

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
    val legGeometry: EncodedLine = EncodedLine("", 6, 0),
    @SerialName("steps") val motisSteps: List<MotisStep> = emptyList(),
    val intermediateStops: List<TripStop> = emptyList(),
    @Transient private val points: List<LonLat>? = null,
    @Transient private val streetSteps: List<TripStep>? = null,
) {
    val isTransit get() = mode !in streetModes
    val line: List<LonLat> get() = points ?: Polyline.decode(legGeometry)

    /** Stops the vehicle calls at, counting the one where you get off. */
    val stopCount get() = intermediateStops.size + 1

    val steps: List<TripStep>
        get() = streetSteps ?: motisSteps.map { step ->
            TripStep(
                stepInstruction(step.relativeDirection, step.streetName),
                step.distance,
                step.polyline?.let { runCatching { Polyline.decode(it).firstOrNull() }.getOrNull() },
            )
        }

    /** "201 Somerset" or the mode when the leg has no route name. */
    val label: String
        get() = routeShortName?.takeIf { it.isNotBlank() } ?: routeLongName?.takeIf { it.isNotBlank() }
            ?: mode.lowercase().replaceFirstChar { it.uppercase() }

    companion object {
        val streetModes = setOf("WALK", "BIKE", "CAR", "BIKE_RENTAL", "CAR_PARKING", "FLEX", "RENTAL", "ODM")

        fun street(
            mode: String, duration: Double, distance: Double?, startTime: String, endTime: String,
            from: TripStop, to: TripStop, points: List<LonLat>, steps: List<TripStep>,
        ) = Leg(mode, duration, distance, startTime, endTime, from, to, points = points, streetSteps = steps)
    }
}

/** One way to make a trip: a street route from MOTIS or the street router, or a transit trip from the server (see Transit.kt). */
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
    /** The street route this journey came from, so guidance follows exactly the route that was picked. */
    @Transient val navigationRoute: OsrmRoute? = null,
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

/** When the trip should happen. */
sealed interface TripTiming {
    data object Now : TripTiming
    data class DepartAt(val time: Instant) : TripTiming
    data class ArriveBy(val time: Instant) : TripTiming
}

/** Roads a drive should keep off. */
enum class RouteAvoid(val id: String, val label: String) {
    TOLLS("tolls", "Avoid tolls"),
    HIGHWAYS("highways", "Avoid highways"),
    FERRIES("ferries", "Avoid ferries"),
}

/** The trip options the web app has: roads to avoid when driving, and step-free trips. */
data class TripOptions(val avoid: Set<RouteAvoid> = emptySet(), val wheelchair: Boolean = false) {
    /** How many options differ from the defaults, for the Options button. */
    val count get() = avoid.size + if (wheelchair) 1 else 0
}

private fun streetLegMode(mode: TravelMode) = when (mode) {
    TravelMode.CAR -> "CAR"
    TravelMode.BIKE -> "BIKE"
    TravelMode.WALK, TravelMode.TRANSIT -> "WALK"
}

/**
 * A street route from the routing service as a journey the route list and map draw, one leg between each pair of
 * stops. Mirrors routeToJourney in src/valhalla.ts.
 */
fun routeToJourney(route: OsrmRoute, stops: List<TripStop>, mode: TravelMode, timing: TripTiming, now: Instant = Instant.now()): Journey {
    val start = when (timing) {
        TripTiming.Now -> now
        is TripTiming.DepartAt -> timing.time
        is TripTiming.ArriveBy -> timing.time.minusMillis((route.duration * 1000).toLong())
    }
    var elapsed = 0.0
    val legs = route.legs.mapIndexed { index, leg ->
        val line = ArrayList<LonLat>()
        for (step in leg.steps) {
            for (point in runCatching { Polyline.decode(step.geometry, 6) }.getOrDefault(emptyList())) {
                if (line.lastOrNull() != point) line.add(point)
            }
        }
        val legStart = start.plusMillis((elapsed * 1000).toLong())
        elapsed += leg.duration
        val legEnd = start.plusMillis((elapsed * 1000).toLong())
        val steps = leg.steps.filter { it.maneuver.type != "arrive" }.map { step ->
            TripStep(
                step.maneuver.instruction?.trimEnd('.') ?: stepInstruction(null, step.name),
                step.distance,
                step.maneuver.lonLat,
            )
        }
        Leg.street(
            streetLegMode(mode), leg.duration, leg.distance, legStart.toString(), legEnd.toString(),
            stops[minOf(index, stops.size - 1)], stops[minOf(index + 1, stops.size - 1)], line, steps,
        )
    }
    return Journey(
        duration = route.duration,
        startTime = start.toString(),
        endTime = start.plusMillis((route.duration * 1000).toLong()).toString(),
        legs = legs,
        navigationRoute = route,
    )
}

/** Joins one journey per pair of stops into a single trip, anchored at the requested time. */
fun joinSegments(segments: List<Journey>, timing: TripTiming): Journey? {
    val first = segments.firstOrNull() ?: return null
    val total = segments.sumOf { it.duration }
    val start = when (timing) {
        TripTiming.Now -> Instant.parse(first.startTime)
        is TripTiming.DepartAt -> timing.time
        is TripTiming.ArriveBy -> timing.time.minusMillis((total * 1000).toLong())
    }
    var elapsed = 0.0
    val legs = ArrayList<Leg>()
    for (segment in segments) {
        val offset = start.plusMillis((elapsed * 1000).toLong()).toEpochMilli() - Instant.parse(segment.startTime).toEpochMilli()
        for (leg in segment.legs) {
            legs.add(
                leg.copy(
                    startTime = Instant.parse(leg.startTime).plusMillis(offset).toString(),
                    endTime = Instant.parse(leg.endTime).plusMillis(offset).toString(),
                ),
            )
        }
        elapsed += segment.duration
    }
    return Journey(total, start.toString(), start.plusMillis((total * 1000).toLong()).toString(), legs)
}
