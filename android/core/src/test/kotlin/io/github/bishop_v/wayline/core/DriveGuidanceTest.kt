package io.github.bishop_v.wayline.core

import kotlinx.serialization.json.Json
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

// The same routes and checks as tests/drive-guidance.test.ts and DriveGuidanceTests.swift, recorded from Valhalla on a
// made-up town.
class DriveGuidanceTest {
    private val routes = Json { ignoreUnknownKeys = true }.decodeFromString<OsrmRoutesResponse>(
        File("../../server/crates/wayline-routing/tests/fixtures/navigation-lanes.json").readText(),
    ).routes
    private val town = NavigationCore.createTrip(routes[0])
    private val exit = NavigationCore.createTrip(routes[1])
    private val motorway = NavigationCore.createTrip(routes[2])

    private fun lanes(usable: String) = usable.map { Lane(listOf("straight"), usable = it == 'x') }
    private fun NavTrip.limitAt(step: Int, metres: Double) = DriveGuidance.speedLimitAt(this, step, steps[step].start + metres)

    @Test
    fun lanesComeUpCloseToTheTurnWithTheArrowToFollow() {
        val (main, mill, harbour) = town.steps.map { it.step }
        assertEquals(emptyList(), DriveGuidance.lanesAhead(main, 850.0))
        assertEquals(
            listOf(
                Lane(listOf("left"), usable = false),
                Lane(listOf("straight"), usable = false),
                Lane(listOf("straight"), usable = false),
                Lane(listOf("straight", "right"), usable = true, follow = "right"),
            ),
            DriveGuidance.lanesAhead(main, 400.0),
        )
        assertEquals(listOf(true, true, false), DriveGuidance.lanesAhead(mill, 100.0).map { it.usable })
        assertEquals(emptyList(), DriveGuidance.lanesAhead(harbour, 100.0))
    }

    @Test
    fun laneAdviceIsShortAndLeftOutWhereItWouldNotHelp() {
        val expected = mapOf(
            "---x" to "Use the right lane",
            "xx-" to "Use the left two lanes",
            "-xxx" to "Use the right three lanes",
            "-x-" to "Use the middle lane",
            "-xx-" to "Use the middle two lanes",
            "-x---" to "Use the second lane from the left",
            "--x-" to "Use the second lane from the right",
        )
        for ((usable, words) in expected) assertEquals(words, DriveGuidance.laneAdvice(lanes(usable)), usable)
        for (usable in listOf("", "x", "xxx", "---", "x-x", "-xx---")) assertNull(DriveGuidance.laneAdvice(lanes(usable)), usable)
        assertEquals("Any lane", DriveGuidance.laneDescription(lanes("xx")))
        assertEquals("Lanes to use, from the left: 1, 3", DriveGuidance.laneDescription(lanes("x-x")))
    }

    @Test
    fun theLaneIsSaidOnceBeforeATurnAndNotWithTheWordsThatOpenAStep() {
        val voice = VoiceQueue()
        val laneVoice = LaneVoice()
        fun said(step: Int, distance: Double) = voice.due(town, step, distance)?.let { laneVoice.words(town, step, it) }
        assertEquals("Drive east on Main Street.", said(0, 900.0))
        assertEquals("In 500 meters, Turn right onto Mill Lane. Use the right lane.", said(0, 480.0))
        assertEquals("Turn right onto Mill Lane.", said(0, 130.0))
        assertEquals("In 300 meters, Turn left onto Harbour Road. Use the left two lanes.", said(1, 260.0))
        assertEquals("You have arrived at your destination.", said(2, 120.0))
    }

    @Test
    fun theSpeedLimitFollowsTheRoadAndIsHiddenWhereThereIsNone() {
        assertEquals(SpeedLimit(50, SpeedUnit.KILOMETRES, square = false), town.limitAt(0, 10.0))
        assertEquals(30, town.limitAt(1, 10.0)?.value)
        assertEquals(48, town.limitAt(2, 10.0)?.value)
        assertNull(town.limitAt(2, 900.0), "nobody has mapped a limit here")
        assertNull(town.limitAt(3, 0.0))
        assertEquals(60, motorway.limitAt(0, 100.0)?.value)
        assertEquals(100, motorway.limitAt(0, 600.0)?.value)
        assertNull(motorway.limitAt(0, 1500.0), "a motorway without a limit")
    }

    @Test
    fun limitsAndSpeedsUseTheUnitsOfTheCountryTheRoadIsIn() {
        assertEquals(SpeedLimit(62, SpeedUnit.MILES, square = true), exit.limitAt(0, 600.0))
        assertEquals(50, DriveGuidance.shownSpeed(13.9, SpeedUnit.KILOMETRES))
        assertEquals(30, DriveGuidance.shownSpeed(13.4112, SpeedUnit.MILES))
        assertEquals(0, DriveGuidance.shownSpeed(-1.0, SpeedUnit.KILOMETRES))
    }

    @Test
    fun limitsThatDoNotMatchTheRoadAreLeftOut() {
        val leg = routes[0].legs[0]
        val short = leg.copy(annotation = OsrmAnnotation(leg.annotation!!.maxspeed.drop(1)))
        assertNull(NavigationCore.createTrip(routes[0].copy(legs = listOf(short))).limitAt(0, 10.0))
        assertNull(NavigationCore.createTrip(routes[0].copy(legs = listOf(leg.copy(annotation = null)))).limitAt(0, 10.0))
    }

    @Test
    fun arrowsMirrorAndTheOneToFollowIsDrawnLast() {
        assertEquals(ArrowPoint(3.0, 15.0), DriveGuidance.laneArrow("left").line.last())
        assertEquals(ArrowPoint(4.0, 18.0), DriveGuidance.laneArrow("sharp left").line.last())
        assertEquals(emptyList(), DriveGuidance.laneArrow("none").head)
        val both = DriveGuidance.laneDrawing(Lane(listOf("right", "straight"), usable = true, follow = "right"))
        assertEquals(listOf(true, false), both.arrows.map { it.dim })
        assertEquals(DriveGuidance.laneArrow("right").line, both.arrows[1].line)
        assertEquals(-2.5, both.shift)
        assertEquals(0.0, DriveGuidance.laneDrawing(Lane(emptyList(), usable = false)).shift)
        assertEquals(4.5, DriveGuidance.laneDrawing(Lane(listOf("left"), usable = false)).shift)
    }

    @Test
    fun aDriveShowsLanesLimitAndSpeedAndOnlyWarnsAboveTheLimit() {
        val session = GuidanceSession()
        val harbour = Place("test:harbour", "Harbour", town.points.last(), "town")
        val start = session.start(routes[0], harbour, TravelMode.CAR)
        assertEquals(50, start.drive?.limit?.value)
        assertNull(start.drive?.speed)
        val road = town.points.first()
        fun drive(east: Double, speed: Double, north: Double = 0.0) =
            session.onLocation(LocationFix(LonLat(road.lon + east, road.lat + north), accuracy = 5.0, speed = speed))!!.first.drive!!
        val steady = drive(0.0036, 13.9)
        assertEquals(50, steady.speed)
        assertTrue(!steady.over && steady.lanes.isEmpty())
        val fast = drive(0.0060, 14.2)
        assertTrue(fast.over)
        assertEquals(4, fast.lanes.size)
        val lost = drive(0.0062, 14.2, north = 0.002)
        assertEquals(DriveStatus(speed = 51), lost)
    }
}
