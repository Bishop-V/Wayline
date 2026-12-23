package io.github.bishop_v.wayline.core

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class NavigationTest {
    private val destination = Place(
        id = "test:dest",
        name = "Central Station",
        point = LonLat(10.0025, 45.0040),
        kind = "station",
    )

    // Recorded test drive fixture mirrored identically in ios/Core/Tests/WaylineCoreTests/NavigationTests.swift.
    // Route goes north on River Rd (300 m), turns right onto Oak Ave (200 m), turns left onto Station Way (150 m), arrives.
    private fun recordedRoute(): OsrmRoute {
        val p0 = LonLat(10.0000, 45.0000)
        val p1 = LonLat(10.0000, 45.0027)
        val p2 = LonLat(10.0025, 45.0027)
        val p3 = LonLat(10.0025, 45.0040)

        val step0 = OsrmStep(
            geometry = Polyline.encode(listOf(p0, p1)),
            maneuver = OsrmManeuver(type = "depart", modifier = "straight", location = listOf(p0.lon, p0.lat), instruction = "Head north on River Rd."),
            name = "River Rd",
            distance = 300.0,
            duration = 30.0,
            bannerInstructions = listOf(
                OsrmBannerInstruction(
                    distanceAlongGeometry = 300.0,
                    primary = OsrmBannerText(text = "Turn right onto Oak Ave", type = "turn", modifier = "right"),
                ),
            ),
            voiceInstructions = listOf(
                OsrmVoiceInstruction(distanceAlongGeometry = 290.0, announcement = "Head north on River Rd, then turn right onto Oak Ave"),
                OsrmVoiceInstruction(distanceAlongGeometry = 100.0, announcement = "In 100 metres, turn right onto Oak Ave"),
            ),
        )
        val step1 = OsrmStep(
            geometry = Polyline.encode(listOf(p1, p2)),
            maneuver = OsrmManeuver(type = "turn", modifier = "right", location = listOf(p1.lon, p1.lat), instruction = "Turn right onto Oak Ave."),
            name = "Oak Ave",
            distance = 200.0,
            duration = 20.0,
            bannerInstructions = listOf(
                OsrmBannerInstruction(
                    distanceAlongGeometry = 200.0,
                    primary = OsrmBannerText(text = "Turn left onto Station Way", type = "turn", modifier = "left"),
                ),
            ),
            voiceInstructions = listOf(
                OsrmVoiceInstruction(distanceAlongGeometry = 120.0, announcement = "In 120 metres, turn left onto Station Way"),
            ),
        )
        val step2 = OsrmStep(
            geometry = Polyline.encode(listOf(p2, p3)),
            maneuver = OsrmManeuver(type = "turn", modifier = "left", location = listOf(p2.lon, p2.lat), instruction = "Turn left onto Station Way."),
            name = "Station Way",
            distance = 145.0,
            duration = 15.0,
            bannerInstructions = listOf(
                OsrmBannerInstruction(
                    distanceAlongGeometry = 145.0,
                    primary = OsrmBannerText(text = "Arrive at Central Station", type = "arrive"),
                ),
            ),
            voiceInstructions = listOf(
                OsrmVoiceInstruction(distanceAlongGeometry = 60.0, announcement = "Your destination is ahead"),
            ),
        )
        val step3 = OsrmStep(
            geometry = Polyline.encode(listOf(p3, p3)),
            maneuver = OsrmManeuver(type = "arrive", location = listOf(p3.lon, p3.lat), instruction = "Arrive at your destination."),
            distance = 0.0,
            duration = 0.0,
        )
        return OsrmRoute(
            distance = 645.0,
            duration = 65.0,
            legs = listOf(OsrmLeg(steps = listOf(step0, step1, step2, step3), distance = 645.0, duration = 65.0)),
        )
    }

    private fun reroutedRoute(): OsrmRoute {
        val r0 = LonLat(9.9985, 45.0010)
        val r1 = LonLat(10.0025, 45.0010)
        val r2 = LonLat(10.0025, 45.0040)
        return OsrmRoute(
            distance = 650.0,
            duration = 60.0,
            legs = listOf(
                OsrmLeg(
                    steps = listOf(
                        OsrmStep(
                            geometry = Polyline.encode(listOf(r0, r1)),
                            maneuver = OsrmManeuver(type = "depart", modifier = "straight", location = listOf(r0.lon, r0.lat)),
                            name = "Elm St",
                            distance = 315.0,
                            duration = 30.0,
                            bannerInstructions = listOf(
                                OsrmBannerInstruction(
                                    distanceAlongGeometry = 315.0,
                                    primary = OsrmBannerText(text = "Turn left onto Station Way", type = "turn", modifier = "left"),
                                ),
                            ),
                            voiceInstructions = listOf(
                                OsrmVoiceInstruction(distanceAlongGeometry = 200.0, announcement = "Continue on Elm St, then turn left onto Station Way"),
                            ),
                        ),
                        OsrmStep(
                            geometry = Polyline.encode(listOf(r1, r2)),
                            maneuver = OsrmManeuver(type = "turn", modifier = "left", location = listOf(r1.lon, r1.lat)),
                            name = "Station Way",
                            distance = 335.0,
                            duration = 30.0,
                            bannerInstructions = listOf(
                                OsrmBannerInstruction(
                                    distanceAlongGeometry = 335.0,
                                    primary = OsrmBannerText(text = "Arrive at Central Station", type = "arrive"),
                                ),
                            ),
                            voiceInstructions = listOf(
                                OsrmVoiceInstruction(distanceAlongGeometry = 60.0, announcement = "You have arrived near Central Station"),
                            ),
                        ),
                    ),
                    distance = 650.0,
                    duration = 60.0,
                ),
            ),
        )
    }

    @Test
    fun recordedTestDriveProducesExactInstructionsAndReroutesOnWrongTurn() {
        val session = GuidanceSession()
        val initial = session.start(recordedRoute(), destination, TravelMode.CAR)
        assertEquals("Turn right onto Oak Ave", initial.progress.instruction.text)
        assertEquals("turn", initial.progress.instruction.type)
        assertEquals("right", initial.progress.instruction.modifier)
        assertFalse(initial.arrived)

        // Start driving north along River Rd.
        val fix1 = session.onLocation(LocationFix(LonLat(10.0000, 45.0002), accuracy = 5.0))!!
        assertEquals("Turn right onto Oak Ave", fix1.first.progress.instruction.text)
        assertEquals("Head north on River Rd, then turn right onto Oak Ave", fix1.second)

        // Same step before next announcement threshold: voice should not repeat.
        val fix2 = session.onLocation(LocationFix(LonLat(10.0000, 45.0010), accuracy = 5.0))!!
        assertNull(fix2.second)

        // Wrong turn west onto a side street (3 fixes ~120 m off route > 45 m + 5 m threshold).
        val off1 = session.onLocation(LocationFix(LonLat(9.9985, 45.0010), accuracy = 5.0))!!
        assertEquals(1, off1.first.offRouteStrikes)
        assertFalse(off1.first.rerouting)

        val off2 = session.onLocation(LocationFix(LonLat(9.9985, 45.0010), accuracy = 5.0))!!
        assertEquals(2, off2.first.offRouteStrikes)
        assertFalse(off2.first.rerouting)

        val off3 = session.onLocation(LocationFix(LonLat(9.9985, 45.0010), accuracy = 5.0))!!
        assertEquals(3, off3.first.offRouteStrikes)
        assertTrue(off3.first.rerouting)
        assertNull(off3.second)

        // Apply rerouted route.
        val rerouted = session.onRerouted(reroutedRoute())!!
        assertFalse(rerouted.rerouting)
        assertEquals(0, rerouted.offRouteStrikes)
        assertEquals("Turn left onto Station Way", rerouted.progress.instruction.text)

        // Proceed east on Elm St.
        val backOnTrack = session.onLocation(LocationFix(LonLat(10.0005, 45.0010), accuracy = 5.0))!!
        assertEquals("Continue on Elm St, then turn left onto Station Way", backOnTrack.second)
        assertEquals("left", backOnTrack.first.progress.instruction.modifier)

        // Turn north onto Station Way and approach destination.
        val finalLeg = session.onLocation(LocationFix(LonLat(10.0025, 45.0036), accuracy = 5.0))!!
        assertEquals("Arrive at Central Station", finalLeg.first.progress.instruction.text)
        assertEquals("You have arrived near Central Station", finalLeg.second)
        assertFalse(finalLeg.first.arrived)

        // Arrive within 25 m.
        val arrived = session.onLocation(LocationFix(LonLat(10.0025, 45.0039), accuracy = 5.0))!!
        assertTrue(arrived.first.arrived)
    }

    /** Straight north through one stop, about 111 m to the stop and as far again to the end. */
    private fun routeWithAStop(): OsrmRoute {
        fun leg(from: LonLat, to: LonLat) = OsrmLeg(
            steps = listOf(
                OsrmStep(
                    geometry = Polyline.encode(listOf(from, to)),
                    maneuver = OsrmManeuver(type = "depart", modifier = "straight", location = listOf(from.lon, from.lat)),
                    name = "Mill Ln",
                    distance = 111.0,
                    duration = 12.0,
                    voiceInstructions = listOf(OsrmVoiceInstruction(distanceAlongGeometry = 111.0, announcement = "Continue on Mill Ln")),
                ),
            ),
            distance = 111.0,
            duration = 12.0,
        )
        val stop = LonLat(10.0, 45.001)
        return OsrmRoute(distance = 222.0, duration = 24.0, legs = listOf(leg(LonLat(10.0, 45.0), stop), leg(stop, LonLat(10.0, 45.002))))
    }

    @Test
    fun triesAnotherRouteAfterAWaitAndOnlyCountsStopsReallyPassed() {
        val session = GuidanceSession()
        session.start(routeWithAStop(), destination, TravelMode.CAR)

        // A street beside the second leg: nothing is said, and the stop still lies ahead.
        val beside = session.onLocation(LocationFix(LonLat(9.995, 45.0015), accuracy = 5.0, timestampMs = 1_000))!!
        assertNull(beside.second)
        assertEquals(0, beside.first.legsDone)

        val passed = session.onLocation(LocationFix(LonLat(10.0, 45.0013), accuracy = 5.0, timestampMs = 2_000))!!
        assertEquals("Continue on Mill Ln", passed.second)
        assertEquals(1, passed.first.legsDone)

        fun wrongTurn(timestampMs: Long) =
            session.onLocation(LocationFix(LonLat(9.995, 45.0015), accuracy = 5.0, timestampMs = timestampMs))!!.first
        assertFalse(wrongTurn(3_000).rerouting)
        assertFalse(wrongTurn(4_000).rerouting)
        assertTrue(wrongTurn(5_000).rerouting)
        session.onRerouteFailed()
        assertFalse(wrongTurn(6_000).rerouting, "Asked again straight after a failure")
        assertFalse(wrongTurn(12_000).rerouting)
        val again = wrongTurn(13_000)
        assertTrue(again.rerouting)
        assertEquals(1, again.legsDone)
        assertEquals(0, session.onRerouted(reroutedRoute())!!.legsDone)
    }

    @Test
    fun arrivesOnlyOnTheRouteAndStaysArrived() {
        val session = GuidanceSession()
        session.start(routeWithAStop(), destination, TravelMode.CAR)
        assertFalse(session.onLocation(LocationFix(LonLat(9.995, 45.002), accuracy = 5.0))!!.first.arrived)
        assertTrue(session.onLocation(LocationFix(LonLat(10.0, 45.002), accuracy = 5.0))!!.first.arrived)
        // Walking on from the car doesn't bring the trip back.
        repeat(4) {
            val away = session.onLocation(LocationFix(LonLat(9.995, 45.001), accuracy = 5.0))!!
            assertTrue(away.first.arrived)
            assertFalse(away.first.rerouting)
        }
    }

    @Test
    fun aSourceOfLocationReplacesItselfButNotAMorePreciseOne() {
        fun replaces(same: Boolean, accuracy: Double, gapMs: Long, navigating: Boolean = true) =
            NavigationCore.replacesFix(same, accuracy, currentAccuracy = 5.0, gapMs = gapMs, navigating = navigating)
        assertTrue(replaces(same = true, accuracy = 12.0, gapMs = 1_000))
        assertFalse(replaces(same = false, accuracy = 40.0, gapMs = 1_000))
        assertTrue(replaces(same = false, accuracy = 4.0, gapMs = 1_000))
        assertTrue(replaces(same = false, accuracy = 40.0, gapMs = 6_000))
        assertFalse(replaces(same = false, accuracy = 40.0, gapMs = 6_000, navigating = false))
    }

    @Test
    fun soundAndOverviewButtonsBehaveProperly() {
        val session = GuidanceSession()
        val start = session.start(recordedRoute(), destination, TravelMode.WALK)
        assertEquals(GuidanceSound.ALL, start.sound)
        assertFalse(start.overview)

        assertEquals(GuidanceSound.ALERTS, session.nextSound()!!.sound)

        val update = session.onLocation(LocationFix(LonLat(10.0000, 45.0002), accuracy = 5.0))!!
        assertNull(update.second)
        assertNotNull(update.first.lastAnnouncement)
        assertNull(update.first.drive, "lanes and limits are for driving")
        assertEquals(GuidanceSound.MUTED, session.nextSound()!!.sound)
        assertEquals(GuidanceSound.ALL, session.nextSound()!!.sound)

        val overview = session.toggleOverview()!!
        assertTrue(overview.overview)

        session.stop()
        assertNull(session.state)
    }

    @Test
    fun formatsSpokenDistancesThresholdsAndEta() {
        assertEquals("1.2 km", NavigationCore.formatSpokenDistance(1240.0))
        assertEquals("2 km", NavigationCore.formatSpokenDistance(2010.0))
        assertEquals("250 m", NavigationCore.formatSpokenDistance(240.0))
        assertEquals("40 m", NavigationCore.formatSpokenDistance(38.0))
        assertEquals("5 m", NavigationCore.formatSpokenDistance(2.0))

        assertEquals(45.0, NavigationCore.offRouteThresholdFor(TravelMode.CAR))
        assertEquals(30.0, NavigationCore.offRouteThresholdFor(TravelMode.BIKE))
        assertEquals(25.0, NavigationCore.offRouteThresholdFor(TravelMode.WALK))

        val eta = NavigationCore.formatEta(0L, 600.0, ZoneOffset.UTC)
        assertTrue(eta.contains("12:10"))
    }

    @Test
    fun decodesOsrmRouteJsonWithSnakeCaseBearings() {
        val json = """
            {"distance":120,"duration":15,"legs":[{"distance":120,"duration":15,"steps":[
              {"geometry":"${Polyline.encode(listOf(LonLat(10.0, 45.0), LonLat(10.0, 45.001)))}",
               "maneuver":{"type":"depart","modifier":"straight","location":[10.0,45.0],"bearing_before":0,"bearing_after":90},
               "name":"Main St","distance":120,"duration":15,
               "bannerInstructions":[{"distanceAlongGeometry":120,"primary":{"text":"Continue on Main St","type":"depart","modifier":"straight"}}],
               "voiceInstructions":[{"distanceAlongGeometry":100,"announcement":"Continue on Main St"}]}
            ]}]}
        """.trimIndent()
        val route = Json { ignoreUnknownKeys = true }.decodeFromString<OsrmRoute>(json)
        val maneuver = route.legs[0].steps[0].maneuver
        assertEquals(0.0, maneuver.bearingBefore)
        assertEquals(90.0, maneuver.bearingAfter)
        assertEquals(LonLat(10.0, 45.0), maneuver.lonLat)
    }

    @Test
    fun navigationRoutesUsesWaylineServerAndFallsBackToValhalla() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val api = WaylineApi(server.url("/wayline/").toString())
            val payload = """{"routes":[{"distance":100,"duration":12,"legs":[]}]}"""
            server.enqueue(MockResponse().setResponseCode(404))
            server.enqueue(MockResponse().setResponseCode(200).addHeader("Content-Type", "application/json").setBody(payload))

            val routes = api.navigationRoutes(LonLat(10.0, 45.0), LonLat(10.002, 45.002), TravelMode.CAR, heading = 45.0)
            assertEquals(1, routes.size)
            assertEquals(100.0, routes[0].distance)

            val first = server.takeRequest()
            assertEquals("/wayline/api/wayline/v1/routes/navigation", first.path)
            assertEquals("POST", first.method)
            assertTrue(first.body.readUtf8().contains(""""mode":"drive""""))

            val second = server.takeRequest()
            assertEquals("/wayline/api/valhalla/route", second.path)
            assertEquals("POST", second.method)
            assertTrue(second.body.readUtf8().contains(""""format":"osrm""""))
        } finally {
            server.shutdown()
        }
    }
}
