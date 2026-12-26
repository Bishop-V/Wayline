package io.github.bishop_v.wayline.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.ZoneId
import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sin
import kotlin.math.sqrt

// Turn-by-turn guidance models, state machine and Ferrostar adapter interface shared with iOS.
// Mirrors src/navigation-core.ts and uses the OSRM route shape returned by POST /api/wayline/v1/routes/navigation
// (and Valhalla with `format: "osrm"`, `banner_instructions`, and `voice_instructions`), which Ferrostar reads.

@Serializable
data class OsrmManeuver(
    val type: String,
    val modifier: String? = null,
    val location: List<Double> = emptyList(),
    @SerialName("bearing_before") val bearingBefore: Double? = null,
    @SerialName("bearing_after") val bearingAfter: Double? = null,
    val instruction: String? = null,
    val exit: Int? = null,
) {
    val lonLat: LonLat
        get() = if (location.size >= 2) LonLat(location[0], location[1]) else LonLat(0.0, 0.0)
}

@Serializable
data class OsrmVoiceInstruction(
    val distanceAlongGeometry: Double,
    val announcement: String,
    val ssmlAnnouncement: String? = null,
)

/** One part of a banner. Those of type `lane` are the road's lanes before the turn, from left to right. */
@Serializable
data class OsrmBannerComponent(
    val type: String = "",
    val directions: List<String> = emptyList(),
    val active: Boolean = false,
    @SerialName("active_direction") val activeDirection: String? = null,
)

@Serializable
data class OsrmBannerText(
    val text: String,
    val type: String? = null,
    val modifier: String? = null,
    val degrees: Double? = null,
    val components: List<OsrmBannerComponent> = emptyList(),
)

@Serializable
data class OsrmBannerInstruction(
    val distanceAlongGeometry: Double,
    val primary: OsrmBannerText,
    val secondary: OsrmBannerText? = null,
    val sub: OsrmBannerText? = null,
)

@Serializable
data class OsrmStep(
    val geometry: String = "",
    val maneuver: OsrmManeuver,
    val name: String? = null,
    val ref: String? = null,
    val mode: String? = null,
    val distance: Double = 0.0,
    val duration: Double = 0.0,
    val voiceInstructions: List<OsrmVoiceInstruction> = emptyList(),
    val bannerInstructions: List<OsrmBannerInstruction> = emptyList(),
    /** How this country writes speeds (`km/h` or `mph`) and shapes its signs (`vienna`, round, or `mutcd`, square). */
    val speedLimitUnit: String? = null,
    val speedLimitSign: String? = null,
)

/** The posted limit on one stretch of a leg. `none` is a road without a limit, `unknown` one nobody has tagged. */
@Serializable
data class OsrmMaxSpeed(
    val speed: Double? = null,
    val unit: String? = null,
    val none: Boolean = false,
    val unknown: Boolean = false,
)

/** What a leg says about each segment between its points. */
@Serializable
data class OsrmAnnotation(val maxspeed: List<OsrmMaxSpeed> = emptyList())

@Serializable
data class OsrmLeg(
    val steps: List<OsrmStep> = emptyList(),
    val distance: Double = 0.0,
    val duration: Double = 0.0,
    val summary: String? = null,
    val annotation: OsrmAnnotation? = null,
)

@Serializable
data class OsrmRoute(
    val geometry: String? = null,
    val distance: Double = 0.0,
    val duration: Double = 0.0,
    val legs: List<OsrmLeg> = emptyList(),
)

@Serializable
internal data class OsrmRoutesResponse(
    val code: String? = null,
    val routes: List<OsrmRoute> = emptyList(),
)

data class NavStep(
    val step: OsrmStep,
    val leg: Int,
    val points: List<LonLat>,
    /** Distance from the step's first point to each of its points, in metres. */
    val offsets: List<Double>,
    /** Distance along the whole trip where this step starts, in metres. */
    val start: Double,
    val length: Double,
    /** The posted limit on each segment between the step's points, when the route has them. */
    val limits: List<OsrmMaxSpeed> = emptyList(),
)

data class NavTrip(
    val steps: List<NavStep>,
    val length: Double,
    val duration: Double,
    val points: List<LonLat>,
) {
    val bounds: Bounds? get() = Bounds.around(points)
}

data class NavPosition(
    /** Distance travelled along the trip, in metres. */
    val along: Double,
    /** Distance from the fix to the route line, in metres. */
    val offRoute: Double,
    val stepIndex: Int,
    val snapped: LonLat,
    /** Direction of the route line at the snapped point, in degrees clockwise from north. */
    val bearing: Double,
)

data class NavInstruction(
    val type: String,
    val modifier: String? = null,
    val text: String,
    val then: String? = null,
)

data class NavProgress(
    val along: Double,
    val offRoute: Double,
    val stepIndex: Int,
    val snapped: LonLat,
    val bearing: Double,
    val distanceToManeuver: Double,
    val remainingDistance: Double,
    val remainingDuration: Double,
    val instruction: NavInstruction,
    val arrived: Boolean,
)

data class LocationFix(
    val point: LonLat,
    val accuracy: Double = 10.0,
    val bearing: Double? = null,
    val speed: Double? = null,
    val timestampMs: Long = 0L,
)

data class OffRouteCheck(val offRoute: Boolean, val strikes: Int)

data class GuidanceUpdate(
    val progress: NavProgress,
    val spokenAnnouncement: String? = null,
    val shouldReroute: Boolean = false,
    val offRouteStrikes: Int = 0,
    /** Whether this fix is close enough to the route to say how far along it is. */
    val onRoute: Boolean = true,
)

/**
 * Adapter boundary for turn-by-turn guidance engines (such as Ferrostar's native controller).
 * Keeping this interface in shared core lets both apps swap between the built-in Wayline engine
 * and Ferrostar without changing UI, tests, or route-fetching code.
 */
interface NavigationEngine {
    val currentTrip: NavTrip?
    fun start(route: OsrmRoute, mode: TravelMode)
    fun update(fix: LocationFix): GuidanceUpdate?
    fun replaceRoute(route: OsrmRoute)
    fun reset()
}

/** One upcoming turn row for the tappable maneuver step list during active guidance. */
data class GuidanceStepItem(
    val stepIndex: Int,
    val type: String,
    val modifier: String? = null,
    val text: String,
    val distance: Double,
    val point: LonLat,
    val isCurrent: Boolean,
)

/** Snapshot of an active turn-by-turn guidance session for the UI and foreground notification. */
data class GuidanceState(
    val mode: TravelMode,
    val destination: Place,
    val trip: NavTrip,
    val progress: NavProgress,
    val sound: GuidanceSound = GuidanceSound.ALL,
    val overview: Boolean = false,
    val rerouting: Boolean = false,
    val offRouteStrikes: Int = 0,
    val lastAnnouncement: String? = null,
    /** Lanes, the speed limit and the speed. Only while driving. */
    val drive: DriveStatus? = null,
    /** Legs of this route already driven, so a new route only goes to the stops still ahead. */
    val legsDone: Int = 0,
    /** Minimal high-contrast monochrome mode to save battery on OLED screens. */
    val powerSaving: Boolean = false,
    /** True after the person pans the map during guidance until they tap Recenter. */
    val recenterNeeded: Boolean = false,
    /** Destination building outline, mapped entrances, and nearby public parking (when driving). */
    val arrival: ArrivalGuidance? = null,
) {
    val arrived: Boolean get() = progress.arrived

    fun etaText(nowEpochMs: Long, zone: ZoneId): String =
        NavigationCore.formatEta(nowEpochMs, progress.remainingDuration, zone)
}

/** Keeps track of which spoken instructions have already been emitted for the current route. */
class VoiceQueue {
    private val spoken = HashSet<String>()

    /** Returns the announcement due at this point, if any, and marks older ones in the same step as spoken. */
    fun due(trip: NavTrip, stepIndex: Int, distanceToManeuver: Double): OsrmVoiceInstruction? {
        val instructions = trip.steps.getOrNull(stepIndex)?.step?.voiceInstructions ?: return null
        val passed = instructions
            .mapIndexed { index, instruction -> Triple(index, instruction, "$stepIndex:$index") }
            .filter { (_, instruction, _) -> distanceToManeuver <= instruction.distanceAlongGeometry + 1.0 }
            .sortedBy { (_, instruction, _) -> instruction.distanceAlongGeometry }
        val nearest = passed.firstOrNull() ?: return null
        if (nearest.third in spoken) return null
        for (item in passed) spoken.add(item.third)
        return nearest.second
    }

    fun clear() {
        spoken.clear()
    }
}

/** Pure guidance calculations matching `src/navigation-core.ts` and Ferrostar's instruction rules. */
object NavigationCore {
    private const val EARTH_RADIUS = 6_371_008.8
    private const val RADIANS = PI / 180.0

    private val modifierWords = mapOf(
        "left" to "Turn left",
        "right" to "Turn right",
        "slight left" to "Bear left",
        "slight right" to "Bear right",
        "sharp left" to "Turn sharp left",
        "sharp right" to "Turn sharp right",
        "uturn" to "Make a U-turn",
        "straight" to "Continue straight",
    )

    fun distance(a: LonLat, b: LonLat): Double {
        val dLat = (b.lat - a.lat) * RADIANS
        val dLon = (b.lon - a.lon) * RADIANS
        val sinLat = sin(dLat / 2.0)
        val sinLon = sin(dLon / 2.0)
        val h = sinLat * sinLat + cos(a.lat * RADIANS) * cos(b.lat * RADIANS) * sinLon * sinLon
        return 2.0 * EARTH_RADIUS * asin(min(1.0, sqrt(h)))
    }

    fun bearing(a: LonLat, b: LonLat): Double {
        val dLon = (b.lon - a.lon) * RADIANS
        val y = sin(dLon) * cos(b.lat * RADIANS)
        val x = cos(a.lat * RADIANS) * sin(b.lat * RADIANS) -
            sin(a.lat * RADIANS) * cos(b.lat * RADIANS) * cos(dLon)
        return (atan2(y, x) / RADIANS + 360.0) % 360.0
    }

    fun createTrip(route: OsrmRoute): NavTrip {
        val steps = ArrayList<NavStep>()
        val points = ArrayList<LonLat>()
        var start = 0.0
        route.legs.forEachIndexed { legIndex, leg ->
            val legSteps = ArrayList<NavStep>(leg.steps.size)
            for (step in leg.steps) {
                val stepPoints = if (step.geometry.isNotEmpty()) {
                    runCatching { Polyline.decode(step.geometry, precision = 6) }.getOrNull().orEmpty().toMutableList()
                } else {
                    mutableListOf()
                }
                if (stepPoints.isEmpty()) stepPoints.add(step.maneuver.lonLat)
                val offsets = ArrayList<Double>(stepPoints.size)
                offsets.add(0.0)
                for (index in 1 until stepPoints.size) {
                    offsets.add(offsets[index - 1] + distance(stepPoints[index - 1], stepPoints[index]))
                }
                val length = offsets.last()
                legSteps.add(NavStep(step, legIndex, stepPoints, offsets, start, length))
                for (point in stepPoints) {
                    if (points.lastOrNull() != point) points.add(point)
                }
                start += length
            }
            steps.addAll(DriveGuidance.withLimits(legSteps, leg.annotation?.maxspeed))
        }
        return NavTrip(steps, start, route.duration, points)
    }

    private data class Projection(val t: Double, val snapped: LonLat, val distance: Double)

    private fun project(point: LonLat, a: LonLat, b: LonLat): Projection {
        val scale = cos(point.lat * RADIANS)
        val ax = (a.lon - point.lon) * scale
        val ay = a.lat - point.lat
        val bx = (b.lon - point.lon) * scale
        val by = b.lat - point.lat
        val dx = bx - ax
        val dy = by - ay
        val lengthSquared = dx * dx + dy * dy
        val t = if (lengthSquared != 0.0) (-(ax * dx + ay * dy) / lengthSquared).coerceIn(0.0, 1.0) else 0.0
        val snapped = LonLat(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t)
        return Projection(t, snapped, distance(point, snapped))
    }

    /**
     * Snap a location fix to the trip. Prefers the closest point at or after [previousAlong],
     * so a route that doubles back on itself does not jump ahead or behind.
     */
    fun locate(trip: NavTrip, point: LonLat, previousAlong: Double = 0.0): NavPosition {
        var best: NavPosition? = null
        var bestScore = Double.POSITIVE_INFINITY
        trip.steps.forEachIndexed { stepIndex, navStep ->
            if (navStep.start + navStep.length < previousAlong - 30.0) return@forEachIndexed
            val pts = navStep.points
            val offsets = navStep.offsets
            for (index in 1 until pts.size) {
                val segment = project(point, pts[index - 1], pts[index])
                val along = navStep.start + offsets[index - 1] + (offsets[index] - offsets[index - 1]) * segment.t
                val score = segment.distance + max(0.0, along - previousAlong - 400.0) * 0.25
                if (score < bestScore) {
                    bestScore = score
                    best = NavPosition(
                        along = along,
                        offRoute = segment.distance,
                        stepIndex = stepIndex,
                        snapped = segment.snapped,
                        bearing = bearing(pts[index - 1], pts[index]),
                    )
                }
            }
        }
        if (best != null) return best
        val last = max(0, trip.steps.size - 1)
        val end = trip.points.lastOrNull() ?: point
        return NavPosition(
            along = trip.length,
            offRoute = distance(point, end),
            stepIndex = last,
            snapped = end,
            bearing = 0.0,
        )
    }

    private fun fallbackText(step: OsrmStep): String {
        step.maneuver.instruction?.takeIf { it.isNotBlank() }?.let { return it.removeSuffix(".") }
        if (step.maneuver.type == "arrive") return "Arrive at your destination"
        val action = modifierWords[step.maneuver.modifier.orEmpty()] ?: "Continue"
        return if (!step.name.isNullOrBlank()) "$action onto ${step.name}" else action
    }

    private fun upcoming(trip: NavTrip, stepIndex: Int): NavStep? {
        if (trip.steps.isEmpty()) return null
        return trip.steps[min(stepIndex + 1, trip.steps.size - 1)]
    }

    fun instructionFor(trip: NavTrip, stepIndex: Int, distanceToManeuver: Double): NavInstruction {
        val current = trip.steps.getOrNull(stepIndex)
        val next = upcoming(trip, stepIndex)
            ?: return NavInstruction(type = "arrive", text = "Arrive at your destination")
        val banners = current?.step?.bannerInstructions.orEmpty()
        val banner = banners
            .sortedBy { it.distanceAlongGeometry }
            .firstOrNull { distanceToManeuver <= it.distanceAlongGeometry + 1.0 }
            ?: banners.firstOrNull()
        val afterNext = trip.steps.getOrNull(stepIndex + 2)
        val then = if (afterNext != null && next.length < 150.0 && next != current) fallbackText(afterNext.step) else null
        if (banner != null) {
            return NavInstruction(
                type = banner.primary.type ?: next.step.maneuver.type,
                modifier = banner.primary.modifier ?: next.step.maneuver.modifier,
                text = banner.primary.text.ifBlank { fallbackText(next.step) },
                then = banner.sub?.text?.takeIf { it.isNotBlank() } ?: then,
            )
        }
        return NavInstruction(
            type = next.step.maneuver.type,
            modifier = next.step.maneuver.modifier,
            text = fallbackText(next.step),
            then = then,
        )
    }

    fun progressAt(trip: NavTrip, position: NavPosition): NavProgress {
        val current = trip.steps.getOrNull(position.stepIndex)
            ?: return NavProgress(
                along = position.along,
                offRoute = position.offRoute,
                stepIndex = position.stepIndex,
                snapped = position.snapped,
                bearing = position.bearing,
                distanceToManeuver = 0.0,
                remainingDistance = 0.0,
                remainingDuration = 0.0,
                instruction = NavInstruction(type = "arrive", text = "Arrive at your destination"),
                arrived = true,
            )
        val distanceToManeuver = max(0.0, current.start + current.length - position.along)
        val remainingDistance = max(0.0, trip.length - position.along)
        val stepShare = if (current.length > 0.0) distanceToManeuver / current.length else 0.0
        var remainingDuration = current.step.duration * stepShare
        for (index in (position.stepIndex + 1) until trip.steps.size) {
            remainingDuration += trip.steps[index].step.duration
        }
        return NavProgress(
            along = position.along,
            offRoute = position.offRoute,
            stepIndex = position.stepIndex,
            snapped = position.snapped,
            bearing = position.bearing,
            distanceToManeuver = distanceToManeuver,
            remainingDistance = remainingDistance,
            remainingDuration = remainingDuration,
            instruction = instructionFor(trip, position.stepIndex, distanceToManeuver),
            arrived = remainingDistance <= 25.0,
        )
    }

    /** Upcoming turn rows from the current step through arrival for the tappable maneuver banner list. */
    fun upcomingSteps(trip: NavTrip, currentStepIndex: Int): List<GuidanceStepItem> {
        if (trip.steps.isEmpty()) return emptyList()
        val start = currentStepIndex.coerceIn(0, trip.steps.lastIndex)
        return (start..trip.steps.lastIndex).map { index ->
            val navStep = trip.steps[index]
            val maneuver = navStep.step.maneuver
            val text = maneuver.instruction?.trim()?.takeIf { it.isNotEmpty() }
                ?: navStep.step.bannerInstructions.firstOrNull()?.primary?.text?.trim()?.takeIf { it.isNotEmpty() }
                ?: instructionFor(trip, index, navStep.length).text
            val point = if (maneuver.location.size >= 2) maneuver.lonLat else navStep.points.firstOrNull() ?: LonLat(0.0, 0.0)
            GuidanceStepItem(
                stepIndex = index,
                type = maneuver.type,
                modifier = maneuver.modifier,
                text = text,
                distance = navStep.length,
                point = point,
                isCurrent = index == start,
            )
        }
    }

    /** Off route after three fixes in a row beyond [threshold], allowing for the fix's [accuracy]. */
    fun offRouteCheck(previous: Int, offRouteMetres: Double, accuracy: Double, threshold: Double): OffRouteCheck {
        val limit = threshold + min(accuracy, 60.0)
        val strikes = if (offRouteMetres > limit) previous + 1 else 0
        return OffRouteCheck(offRoute = strikes >= 3, strikes = strikes)
    }

    /**
     * Whether a new position should replace the current one, where a phone gives several sources of location.
     * A source always replaces itself, or a slightly worse reading would freeze guidance through a turn. Another
     * source only takes over when it's as precise, or when the current one has gone quiet, as in a tunnel.
     * iOS joins its sources itself and doesn't need this.
     */
    fun replacesFix(sameSource: Boolean, accuracy: Double, currentAccuracy: Double, gapMs: Long, navigating: Boolean): Boolean =
        sameSource || accuracy <= currentAccuracy || gapMs > if (navigating) 5_000 else 20_000

    /** Mode-specific off-route thresholds in metres, matching the web app. */
    fun offRouteThresholdFor(mode: TravelMode): Double = when (mode) {
        TravelMode.CAR -> 45.0
        TravelMode.BIKE -> 30.0
        TravelMode.WALK, TravelMode.TRANSIT -> 25.0
    }

    fun formatSpokenDistance(metres: Double): String = when {
        metres >= 1000.0 -> {
            val rounded = (metres / 100.0).roundToInt() / 10.0
            val text = String.format(java.util.Locale.ROOT, "%.1f", rounded).removeSuffix(".0")
            "$text km"
        }
        metres >= 100.0 -> "${(metres / 50.0).roundToInt() * 50} m"
        else -> "${max(5, (metres / 10.0).roundToInt() * 10)} m"
    }

    fun formatEta(nowEpochMs: Long, remainingDurationSeconds: Double, zone: ZoneId): String {
        val arrival = Instant.ofEpochMilli(nowEpochMs + max(0.0, remainingDurationSeconds).roundToLong() * 1000L)
        return Format.clock(arrival.toString(), zone)
    }

    /** Sample points along the trip spaced [metresPerTick] apart for simulated drives and tests. */
    fun simulate(trip: NavTrip, metresPerTick: Double): List<Pair<LonLat, Double>> {
        val points = trip.points
        if (points.size < 2) return points.firstOrNull()?.let { listOf(it to 0.0) } ?: emptyList()
        val result = ArrayList<Pair<LonLat, Double>>()
        var index = 1
        var travelled = 0.0
        var segmentStart = 0.0
        var segmentLength = distance(points[0], points[1])
        while (true) {
            while (travelled > segmentStart + segmentLength && index < points.size - 1) {
                segmentStart += segmentLength
                index++
                segmentLength = distance(points[index - 1], points[index])
            }
            val from = points[index - 1]
            val to = points[index]
            val t = if (segmentLength > 0.0) min(1.0, (travelled - segmentStart) / segmentLength) else 1.0
            val point = LonLat(from.lon + (to.lon - from.lon) * t, from.lat + (to.lat - from.lat) * t)
            result.add(point to bearing(from, to))
            if (index == points.size - 1 && t >= 1.0) break
            travelled += metresPerTick
        }
        return result
    }
}

/**
 * Default Wayline implementation of [NavigationEngine] matching `src/navigation-core.ts` and
 * Ferrostar's OSRM instruction rules. Can be swapped for a Ferrostar-backed implementation.
 */
class WaylineNavigationEngine : NavigationEngine {
    override var currentTrip: NavTrip? = null
        private set

    private var mode: TravelMode = TravelMode.CAR
    private var previousAlong: Double = 0.0
    private var offRouteStrikes: Int = 0
    private var arrived = false
    private val voiceQueue = VoiceQueue()
    private val laneVoice = LaneVoice()

    override fun start(route: OsrmRoute, mode: TravelMode) {
        this.mode = mode
        currentTrip = NavigationCore.createTrip(route)
        previousAlong = 0.0
        offRouteStrikes = 0
        arrived = false
        voiceQueue.clear()
        laneVoice.clear()
    }

    override fun replaceRoute(route: OsrmRoute) {
        currentTrip = NavigationCore.createTrip(route)
        previousAlong = 0.0
        offRouteStrikes = 0
        arrived = false
        voiceQueue.clear()
        laneVoice.clear()
    }

    override fun update(fix: LocationFix): GuidanceUpdate? {
        val trip = currentTrip ?: return null
        val position = NavigationCore.locate(trip, fix.point, previousAlong)
        val threshold = NavigationCore.offRouteThresholdFor(mode)
        val onRoute = position.offRoute <= threshold + min(fix.accuracy, 60.0)
        val nearest = NavigationCore.progressAt(trip, position)
        // Beside the route, the nearest point on it says nothing about how far the trip has come.
        if (onRoute) {
            previousAlong = max(previousAlong, position.along)
            arrived = arrived || nearest.arrived
        }
        val progress = nearest.copy(arrived = arrived)
        val check = if (arrived) {
            OffRouteCheck(offRoute = false, strikes = 0)
        } else {
            NavigationCore.offRouteCheck(
                previous = offRouteStrikes,
                offRouteMetres = position.offRoute,
                accuracy = fix.accuracy,
                threshold = threshold,
            )
        }
        offRouteStrikes = check.strikes
        val voice = if (onRoute) {
            voiceQueue.due(trip, progress.stepIndex, progress.distanceToManeuver)?.let {
                if (mode == TravelMode.CAR) laneVoice.words(trip, progress.stepIndex, it) else it.announcement
            }
        } else {
            null
        }
        return GuidanceUpdate(
            progress = progress,
            spokenAnnouncement = voice,
            shouldReroute = check.offRoute,
            offRouteStrikes = check.strikes,
            onRoute = onRoute,
        )
    }

    override fun reset() {
        currentTrip = null
        previousAlong = 0.0
        offRouteStrikes = 0
        arrived = false
        voiceQueue.clear()
        laneVoice.clear()
    }
}

/** Coordinates an active guidance session: sound, overview, rerouting state, and spoken output. */
class GuidanceSession(
    private val engine: NavigationEngine = WaylineNavigationEngine(),
) {
    var state: GuidanceState? = null
        private set
    private var lastRerouteMs: Long? = null

    fun start(route: OsrmRoute, destination: Place, mode: TravelMode, sound: GuidanceSound = GuidanceSound.ALL): GuidanceState {
        engine.start(route, mode)
        lastRerouteMs = null
        val trip = engine.currentTrip ?: NavigationCore.createTrip(route)
        val initialPosition = trip.points.firstOrNull()?.let { NavigationCore.locate(trip, it, 0.0) }
            ?: NavPosition(0.0, 0.0, 0, destination.point, 0.0)
        val progress = NavigationCore.progressAt(trip, initialPosition)
        val next = GuidanceState(
            mode = mode,
            destination = destination,
            trip = trip,
            progress = progress,
            sound = sound,
            overview = false,
            rerouting = false,
            offRouteStrikes = 0,
            lastAnnouncement = null,
            drive = if (mode == TravelMode.CAR) DriveGuidance.status(trip, progress, null) else null,
        )
        state = next
        return next
    }

    /** Processes a new location fix and returns the updated state plus any announcement to speak now. */
    fun onLocation(fix: LocationFix): Pair<GuidanceState, String?>? {
        val current = state ?: return null
        val update = engine.update(fix) ?: return null
        val spoken = if (current.sound == GuidanceSound.ALL) update.spokenAnnouncement else null
        // Without a wait, a failed reroute would ask the server again with every fix. The web app waits as long.
        val waited = lastRerouteMs?.let { fix.timestampMs - it >= REROUTE_WAIT_MS } ?: true
        val shouldReroute = update.shouldReroute && !current.rerouting && waited
        if (shouldReroute) lastRerouteMs = fix.timestampMs
        val leg = current.trip.steps.getOrNull(update.progress.stepIndex)?.leg ?: 0
        val next = current.copy(
            progress = update.progress,
            rerouting = current.rerouting || shouldReroute,
            offRouteStrikes = update.offRouteStrikes,
            lastAnnouncement = update.spokenAnnouncement ?: current.lastAnnouncement,
            legsDone = if (update.onRoute) max(current.legsDone, leg) else current.legsDone,
            powerSaving = if (update.progress.arrived) false else current.powerSaving,
            drive = if (current.mode == TravelMode.CAR && !update.progress.arrived) {
                DriveGuidance.status(current.trip, update.progress, fix.speed, onRoute = update.onRoute)
            } else {
                null
            },
        )
        state = next
        return next to spoken
    }

    fun onRerouted(route: OsrmRoute): GuidanceState? {
        val current = state ?: return null
        engine.replaceRoute(route)
        val trip = engine.currentTrip ?: NavigationCore.createTrip(route)
        val initialPosition = trip.points.firstOrNull()?.let { NavigationCore.locate(trip, it, 0.0) }
            ?: NavPosition(0.0, 0.0, 0, current.destination.point, 0.0)
        val progress = NavigationCore.progressAt(trip, initialPosition)
        val next = current.copy(
            trip = trip,
            progress = progress,
            rerouting = false,
            offRouteStrikes = 0,
            legsDone = 0,
            recenterNeeded = false,
            arrival = null,
        )
        state = next
        return next
    }

    fun onRerouteFailed(): GuidanceState? {
        val current = state ?: return null
        val next = current.copy(rerouting = false)
        state = next
        return next
    }

    /** Goes from all directions to alerts only, then muted, then back. */
    fun nextSound(): GuidanceState? {
        val current = state ?: return null
        val next = current.copy(sound = current.sound.next)
        state = next
        return next
    }

    fun toggleOverview(): GuidanceState? {
        val current = state ?: return null
        val next = current.copy(overview = !current.overview, recenterNeeded = false)
        state = next
        return next
    }

    fun togglePowerSaving(): GuidanceState? {
        val current = state ?: return null
        return setPowerSaving(!current.powerSaving)
    }

    fun setPowerSaving(enabled: Boolean): GuidanceState? {
        val current = state ?: return null
        val next = current.copy(powerSaving = enabled && !current.arrived)
        state = next
        return next
    }

    fun onUserPanMap(): GuidanceState? {
        val current = state ?: return null
        if (current.recenterNeeded) return current
        val next = current.copy(recenterNeeded = true)
        state = next
        return next
    }

    fun recenter(): GuidanceState? {
        val current = state ?: return null
        val next = current.copy(recenterNeeded = false, overview = false)
        state = next
        return next
    }

    fun setArrival(arrival: ArrivalGuidance?): GuidanceState? {
        val current = state ?: return null
        val next = current.copy(arrival = arrival)
        state = next
        return next
    }

    fun stop() {
        engine.reset()
        state = null
    }

    private companion object {
        const val REROUTE_WAIT_MS = 8_000L
    }
}
