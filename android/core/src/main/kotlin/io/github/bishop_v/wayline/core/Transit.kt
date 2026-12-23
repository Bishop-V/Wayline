package io.github.bishop_v.wayline.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Transit trips and departure boards as the Wayline server's transit module answers them
// (server/crates/wayline-transit). Keep in step with ios/Core/Sources/WaylineCore/Transit.swift.

/** A line's own colours, with text the server checked is readable on them. */
@Serializable
data class LineColors(val background: String, val text: String)

/** Where a departure leaves from, such as "Platform 3", and where it was timetabled when that changed. */
@Serializable
data class DeparturePlatform(val label: String, @SerialName("changed_from") val changedFrom: String? = null)

/** One upcoming departure on a station's board. */
@Serializable
data class Departure(
    val departure: String,
    val mode: String = "",
    @SerialName("line_name") val lineName: String = "",
    val headsign: String = "",
    @SerialName("stop_name") val stopName: String = "",
    @SerialName("scheduled_departure") val scheduledDeparture: String? = null,
    @SerialName("time_zone") val timeZone: String? = null,
    @SerialName("real_time") val realTime: Boolean = false,
    val cancelled: Boolean = false,
    @SerialName("trip_cancelled") val tripCancelled: Boolean = false,
    val platform: DeparturePlatform? = null,
    val colors: LineColors? = null,
) {
    val isCancelled: Boolean get() = cancelled || tripCancelled

    /** The time to show: when it leaves, or when a cancelled one was due to. */
    val time: String get() = if (isCancelled) scheduledDeparture ?: departure else departure
}

@Serializable
internal data class DeparturesResponse(val departures: List<Departure> = emptyList())

@Serializable
internal data class TripStopDto(
    val name: String = "",
    val location: List<Double>,
    val track: String? = null,
    @SerialName("time_zone") val timeZone: String? = null,
) {
    fun toStop() = TripStop(name, lat = location[1], lon = location[0], track = track, timeZone = timeZone)
}

@Serializable
internal data class TripStepDto(
    val direction: String,
    @SerialName("street_name") val streetName: String? = null,
    @SerialName("distance_m") val distance: Double,
    val location: List<Double>? = null,
) {
    fun toStep() = TripStep(
        stepInstruction(direction.uppercase().replace('-', '_'), streetName), distance, location?.let { LonLat(it[0], it[1]) },
    )
}

@Serializable
internal data class TripLegDto(
    val mode: String,
    @SerialName("duration_s") val duration: Double,
    @SerialName("distance_m") val distance: Double? = null,
    @SerialName("start_time") val startTime: String,
    @SerialName("end_time") val endTime: String,
    val from: TripStopDto,
    val to: TripStopDto,
    @SerialName("line_name") val lineName: String? = null,
    val headsign: String? = null,
    @SerialName("agency_name") val agencyName: String? = null,
    val colors: LineColors? = null,
    val shape: String = "",
    val steps: List<TripStepDto> = emptyList(),
    @SerialName("intermediate_stops") val intermediateStops: List<TripStopDto> = emptyList(),
) {
    fun toLeg() = Leg(
        mode = mode, duration = duration, distance = distance, startTime = startTime, endTime = endTime,
        from = from.toStop(), to = to.toStop(), routeShortName = lineName, headsign = headsign, agencyName = agencyName,
        routeColor = colors?.background, legGeometry = EncodedLine(shape),
        intermediateStops = intermediateStops.map { it.toStop() }, streetSteps = steps.map { it.toStep() },
    )
}

@Serializable
internal data class TripDto(
    @SerialName("duration_s") val duration: Double,
    @SerialName("start_time") val startTime: String,
    @SerialName("end_time") val endTime: String,
    @SerialName("start_time_zone") val startTimeZone: String? = null,
    @SerialName("end_time_zone") val endTimeZone: String? = null,
    val transfers: Int = 0,
    val legs: List<TripLegDto> = emptyList(),
)

@Serializable
internal data class TripsResponse(@SerialName("answered_by") val answeredBy: String = "local", val trips: List<TripDto> = emptyList()) {
    fun toJourneys() = trips.map { trip ->
        Journey(
            duration = trip.duration, startTime = trip.startTime, endTime = trip.endTime, legs = trip.legs.map { it.toLeg() },
            transfers = trip.transfers, startTimeZone = trip.startTimeZone, endTimeZone = trip.endTimeZone,
            fromTransitous = answeredBy == "transitous",
        )
    }
}

@Serializable
internal data class ProblemDto(val detail: String? = null)

/** How many stops the server answers on one board. */
internal const val MAX_BOARD_STOPS = 24

/**
 * The kind of service a board around a position is for, so neighbouring stops of another kind don't join it. Stops
 * known by id show every kind that serves them.
 */
internal fun boardKind(place: Place): String? = when (place.kind) {
    "tram_stop", "light_rail" -> "light-rail"
    "bus_stop", "bus_station" -> "bus"
    else -> null
}
