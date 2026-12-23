package io.github.bishop_v.wayline.core

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals

class TripsTest {
    private val a = TripStop.at("Start", LonLat(0.0, 0.0))
    private val b = TripStop.at("Stop", LonLat(0.01, 0.0))
    private val c = TripStop.at("End", LonLat(0.02, 0.0))

    private fun step(from: LonLat, to: LonLat, type: String = "turn", instruction: String? = "Turn left onto Main Street.") =
        OsrmStep(
            geometry = Polyline.encode(listOf(from, to), 6),
            maneuver = OsrmManeuver(type = type, location = listOf(from.lon, from.lat), instruction = instruction),
            name = "Main Street",
            distance = 100.0,
            duration = 60.0,
        )

    @Test
    fun streetRouteBecomesOneLegPerStopWithSteps() {
        val route = OsrmRoute(
            distance = 200.0,
            duration = 120.0,
            legs = listOf(
                OsrmLeg(listOf(step(a.point, b.point), step(b.point, b.point, "arrive", null)), 100.0, 60.0),
                OsrmLeg(listOf(step(b.point, c.point)), 100.0, 60.0),
            ),
        )
        val arrive = Instant.parse("2026-12-23T12:00:00Z")
        val journey = routeToJourney(route, listOf(a, b, c), TravelMode.CAR, TripTiming.ArriveBy(arrive))
        assertEquals(2, journey.legs.size)
        assertEquals("Stop", journey.legs[0].to.name)
        assertEquals("End", journey.legs[1].to.name)
        assertEquals("2026-12-23T11:58:00Z", journey.startTime)
        assertEquals(arrive.toString(), journey.endTime)
        assertEquals(listOf("Turn left onto Main Street"), journey.legs[0].steps.map { it.instruction })
        assertEquals(route, journey.navigationRoute)
        assertEquals(2, journey.legs[0].line.size)
    }

    @Test
    fun segmentsJoinIntoOneTripAnchoredAtTheDepartureTime() {
        val leg = Leg.street("WALK", 60.0, 100.0, "2026-12-23T09:00:00Z", "2026-12-23T09:01:00Z", a, b, emptyList(), emptyList())
        val first = Journey(60.0, "2026-12-23T09:00:00Z", "2026-12-23T09:01:00Z", listOf(leg))
        val second = Journey(60.0, "2026-12-23T10:00:00Z", "2026-12-23T10:01:00Z", listOf(leg.copy(startTime = "2026-12-23T10:00:00Z", endTime = "2026-12-23T10:01:00Z")))
        val joined = joinSegments(listOf(first, second), TripTiming.DepartAt(Instant.parse("2026-12-23T12:00:00Z")))!!
        assertEquals(120.0, joined.duration)
        assertEquals("2026-12-23T12:00:00Z", joined.startTime)
        assertEquals("2026-12-23T12:01:00Z", joined.legs[1].startTime)
        assertEquals("2026-12-23T12:02:00Z", joined.endTime)
    }

    @Test
    fun motisStepsReadAsInstructions() {
        assertEquals("Turn left onto Main Street", stepInstruction("LEFT", "Main Street"))
        assertEquals("Head along 5 Avenue", stepInstruction("DEPART", "5 Avenue"))
        assertEquals("Continue", stepInstruction(null, ""))
    }
}

class PlaceMediaTest {
    private fun place(id: String, osmId: String? = null) = Place(id = id, name = "Cafe", point = LonLat(1.0, 2.0), kind = "cafe", osmId = osmId)

    @Test
    fun serverIdsComeFromTheOpenStreetMapObject() {
        assertEquals("osm:node:7", serverPlaceId(place("osm:node:7")))
        assertEquals("osm:way:45", serverPlaceId(place("map:x", "way/45")))
        assertEquals(null, serverPlaceId(place("map:x")))
        assertEquals(null, serverPlaceId(place("map:x", "area/1")))
    }

    @Test
    fun departuresGroupByKindOfServiceInTheWebOrder() {
        val bus = Departure("2026-12-14T18:05:00Z", mode = "BUS", headsign = "A")
        val train = Departure("2026-12-14T18:05:00Z", mode = "REGIONAL_RAIL", headsign = "B")
        val tram = Departure("2026-12-14T18:05:00Z", mode = "TRAM", headsign = "C")
        val groups = departureGroups(listOf(bus, tram, train, bus.copy(headsign = "D")))
        assertEquals(listOf(ServiceKind.RAIL, ServiceKind.LIGHT_RAIL, ServiceKind.BUS), groups.map { it.first })
        assertEquals(listOf("A", "D"), groups.last().second.map { it.headsign })
    }

    @Test
    fun reviewRatingsReadAsStars() {
        assertEquals(5, PlaceReview("s", rating = 100, license = "CC-BY-4.0", url = "u").stars)
        assertEquals(1, PlaceReview("s", rating = 0, license = "CC-BY-4.0", url = "u").stars)
        assertEquals(4, PlaceReview("s", rating = 80, license = "CC-BY-4.0", url = "u").stars)
    }
}
