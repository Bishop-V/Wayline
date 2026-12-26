package io.github.bishop_v.wayline.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ArrivalGuidanceTest {
    private val dest = LonLat(lon = 0.0, lat = 0.0)

    private fun squareBuilding(id: Long, offsetLon: Double = 0.0): List<OsmElement> = listOf(
        OsmElement("node", 1, lat = -0.0001, lon = -0.0001 + offsetLon),
        OsmElement("node", 2, lat = -0.0001, lon = 0.0001 + offsetLon, tags = mapOf("entrance" to "main", "name" to "Front")),
        OsmElement("node", 3, lat = 0.0001, lon = 0.0001 + offsetLon, tags = mapOf("entrance" to "yes")),
        OsmElement("node", 4, lat = 0.0001, lon = -0.0001 + offsetLon, tags = mapOf("entrance" to "service")),
        OsmElement("way", id, nodes = listOf(1, 2, 3, 4, 1), tags = mapOf("building" to "yes")),
    )

    @Test
    fun nearArrivalUsesHysteresis() {
        assertTrue(ArrivalGuidanceRules.nearArrival(350.0, showing = false))
        assertFalse(ArrivalGuidanceRules.nearArrival(351.0, showing = false))
        assertTrue(ArrivalGuidanceRules.nearArrival(440.0, showing = true))
        assertFalse(ArrivalGuidanceRules.nearArrival(451.0, showing = true))
    }

    @Test
    fun isPublicParkingFiltersRestrictedAccess() {
        assertTrue(ArrivalGuidanceRules.isPublicParking(mapOf("amenity" to "parking")))
        assertTrue(ArrivalGuidanceRules.isPublicParking(mapOf("amenity" to "parking", "access" to "yes")))
        assertFalse(ArrivalGuidanceRules.isPublicParking(mapOf("amenity" to "parking", "access" to "private")))
        assertFalse(ArrivalGuidanceRules.isPublicParking(mapOf("amenity" to "parking", "access" to "customers")))
        assertFalse(ArrivalGuidanceRules.isPublicParking(mapOf("amenity" to "cafe")))
    }

    @Test
    fun extractFindsBuildingEntrancesAndCapsParking() {
        val parking = (1..7).map { i ->
            OsmElement(
                type = "node",
                id = 100L + i,
                lat = 0.0002 * i,
                lon = 0.0,
                tags = mapOf("amenity" to "parking", "name" to "Lot $i"),
            )
        }
        val elements = squareBuilding(50) + parking

        val driving = ArrivalGuidanceRules.extract(elements, dest, includeParking = true)
        assertNotNull(driving)
        assertNotNull(driving!!.building)
        assertEquals(2, driving.entrances.size)
        assertEquals(ArrivalEntranceKind.MAIN, driving.entrances.first().kind)
        assertEquals("Front", driving.entrances.first().label)
        assertEquals(5, driving.parking.size)
        assertEquals("Lot 1", driving.parking.first().name)
        assertEquals(driving.entrances.first().point, ArrivalGuidanceRules.bestWalkTarget(driving, dest))

        val walking = ArrivalGuidanceRules.extract(elements, dest, includeParking = false)
        assertNotNull(walking)
        assertTrue(walking!!.parking.isEmpty())
        assertEquals(2, walking.entrances.size)
    }

    @Test
    fun extractOmitsBuildingWithoutEntrances() {
        val elements = listOf(
            OsmElement("node", 1, lat = -0.0001, lon = -0.0001),
            OsmElement("node", 2, lat = -0.0001, lon = 0.0001),
            OsmElement("node", 3, lat = 0.0001, lon = 0.0001),
            OsmElement("node", 4, lat = 0.0001, lon = -0.0001),
            OsmElement("way", 50, nodes = listOf(1, 2, 3, 4, 1), tags = mapOf("building" to "yes")),
        )
        assertNull(ArrivalGuidanceRules.extract(elements, dest, includeParking = false))
    }

    @Test
    fun guidanceSessionPowerSavingRecenterAndSteps() {
        val step1 = OsrmStep(
            geometry = Polyline.encode(listOf(LonLat(0.0, 0.0), LonLat(0.001, 0.0))),
            maneuver = OsrmManeuver(type = "depart", location = listOf(0.0, 0.0), instruction = "Head east on Main St"),
            distance = 111.0,
            duration = 10.0,
        )
        val step2 = OsrmStep(
            geometry = Polyline.encode(listOf(LonLat(0.001, 0.0), LonLat(0.001, 0.001))),
            maneuver = OsrmManeuver(type = "turn", modifier = "left", location = listOf(0.001, 0.0), instruction = "Turn left onto 1st Ave"),
            distance = 111.0,
            duration = 10.0,
        )
        val route = OsrmRoute(
            distance = 222.0,
            duration = 20.0,
            legs = listOf(OsrmLeg(steps = listOf(step1, step2), distance = 222.0, duration = 20.0)),
        )
        val place = Place(id = "p1", name = "Library", point = LonLat(0.001, 0.001), kind = "library")
        val session = GuidanceSession()
        val initial = session.start(route, place, TravelMode.CAR)
        assertFalse(initial.powerSaving)
        assertFalse(initial.recenterNeeded)

        val steps = NavigationCore.upcomingSteps(initial.trip, 0)
        assertEquals(2, steps.size)
        assertTrue(steps[0].isCurrent)
        assertFalse(steps[1].isCurrent)
        assertEquals("Head east on Main St", steps[0].text)

        val powered = session.togglePowerSaving()!!
        assertTrue(powered.powerSaving)

        val panned = session.onUserPanMap()!!
        assertTrue(panned.recenterNeeded)

        val recentered = session.recenter()!!
        assertFalse(recentered.recenterNeeded)
        assertFalse(recentered.overview)

        // Arriving turns Power Saving mode off so the full UI is restored.
        val arrived = session.onLocation(LocationFix(point = LonLat(0.001, 0.001), timestampMs = 1000L))!!.first
        assertTrue(arrived.arrived)
        assertFalse(arrived.powerSaving)
        assertFalse(session.setPowerSaving(true)!!.powerSaving)
    }
}
