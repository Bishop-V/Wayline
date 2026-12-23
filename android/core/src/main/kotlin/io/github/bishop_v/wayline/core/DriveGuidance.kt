package io.github.bishop_v.wayline.core

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// What guidance adds while driving: the lanes before a turn, and the speed limit beside your speed.
// Mirrors src/drive-guidance.ts and DriveGuidance.swift. Both come from OpenStreetMap by way of the route: lanes from
// `turn:lanes`, limits from `maxspeed`.

data class Lane(
    /** The arrows painted on the lane, such as `left`, `straight` or `slight right`. */
    val directions: List<String>,
    /** Whether the lane leads where the route goes. */
    val usable: Boolean,
    /** The arrow to follow, in a lane that has several. */
    val follow: String? = null,
)

enum class SpeedUnit(val label: String) { KILOMETRES("km/h"), MILES("mph") }

data class SpeedLimit(
    val value: Int,
    val unit: SpeedUnit,
    /** Square signs, as in North America, or round ones with a red ring, as in most other places. */
    val square: Boolean,
)

/** What the guidance screen adds while driving. */
data class DriveStatus(
    val lanes: List<Lane> = emptyList(),
    val limit: SpeedLimit? = null,
    val speed: Int? = null,
    val unit: SpeedUnit = SpeedUnit.KILOMETRES,
) {
    val over: Boolean get() = limit != null && speed != null && speed > limit.value
}

/** What is read out: everything, only news such as a new route, or nothing. */
enum class GuidanceSound(val label: String) {
    ALL("All directions"), ALERTS("Alerts only"), MUTED("Muted");

    val next: GuidanceSound get() = entries[(ordinal + 1) % entries.size]
}

/** A point on a lane arrow's 24 by 24 grid. */
data class ArrowPoint(val x: Double, val y: Double)

/** One lane arrow: the line from the bottom of the lane, then its head. [dim] is for arrows the route doesn't follow. */
data class LaneArrow(val line: List<ArrowPoint>, val head: List<ArrowPoint>, val dim: Boolean = false)

/** A lane's arrows in the order to draw them, and how far to move them to the middle of the lane. */
data class LaneDrawing(val arrows: List<LaneArrow>, val shift: Double)

object DriveGuidance {
    private const val KILOMETRES_PER_MILE = 1.609344

    /** The lanes to draw this far before the turn, from left to right. Empty where nobody has mapped them. */
    fun lanesAhead(step: OsrmStep?, distanceToManeuver: Double): List<Lane> {
        val banner = step?.bannerInstructions.orEmpty()
            .sortedBy { it.distanceAlongGeometry }
            .firstOrNull { distanceToManeuver <= it.distanceAlongGeometry + 1.0 }
        return banner?.sub?.components.orEmpty().filter { it.type == "lane" }
            .map { Lane(it.directions, it.active, it.activeDirection) }
    }

    private val counts = listOf("no", "one", "two", "three", "four", "five", "six")
    private val places = listOf("", "first", "second", "third", "fourth", "fifth", "sixth")

    /** Which lanes to use, in words. Nothing when every lane will do, or when words would be harder to follow than the arrows. */
    fun laneAdvice(lanes: List<Lane>): String? {
        val first = lanes.indexOfFirst { it.usable }
        val last = lanes.indexOfLast { it.usable }
        val count = last - first + 1
        if (first < 0 || count == lanes.size || lanes.subList(first, last + 1).any { !it.usable }) return null
        val right = lanes.size - 1 - last
        val which = when {
            first == 0 -> "left"
            right == 0 -> "right"
            first == right -> "middle"
            else -> null
        }
        if (which != null) return if (count == 1) "Use the $which lane" else counts.getOrNull(count)?.let { "Use the $which $it lanes" }
        if (count > 1) return null
        return places.getOrNull(min(first, right) + 1)?.let { "Use the $it lane from the ${if (first < right) "left" else "right"}" }
    }

    /** What a screen reader says for the lane arrows. */
    fun laneDescription(lanes: List<Lane>): String = laneAdvice(lanes)
        ?: if (lanes.all { it.usable }) {
            "Any lane"
        } else {
            "Lanes to use, from the left: " + lanes.indices.filter { lanes[it].usable }.joinToString(", ") { "${it + 1}" }
        }

    private fun points(vararg pairs: Pair<Int, Int>) = pairs.map { (x, y) -> ArrowPoint(x.toDouble(), y.toDouble()) }

    // Arrows in the same lane share the foot of the line, and their heads keep clear of each other.
    private val arrows = mapOf(
        "straight" to LaneArrow(points(12 to 21, 12 to 4), points(8 to 8, 12 to 4, 16 to 8)),
        "slight right" to LaneArrow(points(12 to 21, 12 to 19, 21 to 10), points(16 to 10, 21 to 10, 21 to 15)),
        "right" to LaneArrow(points(12 to 21, 12 to 15, 21 to 15), points(17 to 11, 21 to 15, 17 to 19)),
        "sharp right" to LaneArrow(points(12 to 21, 12 to 10, 20 to 18), points(20 to 13, 20 to 18, 15 to 18)),
        "uturn" to LaneArrow(points(12 to 21, 12 to 4, 4 to 4, 4 to 12), points(1 to 9, 4 to 12, 7 to 9)),
    )

    /** The arrow for a direction. A lane with no arrow painted on it, or one this doesn't know, gets a plain line. */
    fun laneArrow(direction: String): LaneArrow {
        arrows[direction]?.let { return it }
        val other = arrows[direction.replace("left", "right")] ?: return LaneArrow(points(12 to 21, 12 to 4), emptyList())
        fun mirror(points: List<ArrowPoint>) = points.map { ArrowPoint(24.0 - it.x, it.y) }
        return LaneArrow(mirror(other.line), mirror(other.head))
    }

    fun laneDrawing(lane: Lane): LaneDrawing {
        val shown = lane.directions.ifEmpty { listOf("none") }
        val (followed, others) = shown.partition { it == lane.follow }
        // The arrow to follow lies over the others.
        val drawn = (others + followed).map { laneArrow(it).copy(dim = followed.isNotEmpty() && it != lane.follow) }
        val across = drawn.flatMap { arrow -> (arrow.line + arrow.head).map { it.x } }
        return LaneDrawing(drawn, 12.0 - (across.min() + across.max()) / 2.0)
    }

    /** Shares a leg's limits out to its steps. A list that doesn't match the leg's segments is left out, not guessed at. */
    internal fun withLimits(steps: List<NavStep>, limits: List<OsrmMaxSpeed>?): List<NavStep> {
        val moving = steps.filter { it.step.maneuver.type != "arrive" }
        if (limits.isNullOrEmpty() || limits.size != moving.sumOf { it.points.size - 1 }) return steps
        var first = 0
        return steps.map { step ->
            if (step.step.maneuver.type == "arrive") return@map step
            val count = step.points.size - 1
            step.copy(limits = limits.subList(first, first + count)).also { first += count }
        }
    }

    /** Speeds in the unit this country's signs use. */
    fun speedUnit(step: OsrmStep?): SpeedUnit = if (step?.speedLimitUnit == "mph") SpeedUnit.MILES else SpeedUnit.KILOMETRES

    private fun inUnit(kilometres: Double, unit: SpeedUnit): Int =
        (if (unit == SpeedUnit.MILES) kilometres / KILOMETRES_PER_MILE else kilometres).roundToInt()

    /** A speed from the phone, in metres a second, as a speedometer would show it. */
    fun shownSpeed(metresPerSecond: Double, unit: SpeedUnit): Int = inUnit(max(0.0, metresPerSecond) * 3.6, unit)

    /** The posted limit at a point of the trip. Nothing where the road has none, or where nobody has mapped it. */
    fun speedLimitAt(trip: NavTrip, stepIndex: Int, along: Double): SpeedLimit? {
        val current = trip.steps.getOrNull(stepIndex) ?: return null
        if (current.limits.isEmpty()) return null
        val next = current.offsets.indexOfFirst { it > along - current.start }
        val limit = if (next < 0) current.limits.last() else current.limits[max(0, next - 1)]
        val speed = limit.speed
        if (speed == null || speed <= 0.0 || limit.none || limit.unknown) return null
        val unit = speedUnit(current.step)
        return SpeedLimit(
            value = inUnit(if (limit.unit == "mph") speed * KILOMETRES_PER_MILE else speed, unit),
            unit = unit,
            square = current.step.speedLimitSign == "mutcd",
        )
    }

    /** Lanes, limit and speed at a point of the trip. Away from the route only the speed is known. */
    fun status(trip: NavTrip, progress: NavProgress, metresPerSecond: Double?, onRoute: Boolean = true): DriveStatus {
        val step = trip.steps.getOrNull(progress.stepIndex)?.step
        val unit = speedUnit(step)
        return DriveStatus(
            lanes = if (onRoute) lanesAhead(step, progress.distanceToManeuver) else emptyList(),
            limit = if (onRoute) speedLimitAt(trip, progress.stepIndex, progress.along) else null,
            speed = metresPerSecond?.takeIf { it.isFinite() }?.let { shownSpeed(it, unit) },
            unit = unit,
        )
    }
}

/** Adds which lane to use to the spoken instructions, once before each turn. */
class LaneVoice {
    private val spoken = HashSet<Int>()

    /** The words for an announcement that is due. Lanes come close to the turn, and never with the words that open a step. */
    fun words(trip: NavTrip, stepIndex: Int, due: OsrmVoiceInstruction): String {
        val step = trip.steps[stepIndex].step
        val farthest = step.voiceInstructions.maxOfOrNull { it.distanceAlongGeometry } ?: due.distanceAlongGeometry
        val near = due.distanceAlongGeometry <= 1000.0 && due.distanceAlongGeometry < farthest
        val advice = if (near && stepIndex !in spoken) DriveGuidance.laneAdvice(DriveGuidance.lanesAhead(step, 0.0)) else null
        if (advice == null) return due.announcement
        spoken.add(stepIndex)
        return due.announcement.trimEnd('.', ' ') + ". $advice."
    }

    fun clear() = spoken.clear()
}
