import Foundation

// What guidance adds while driving: the lanes before a turn, and the speed limit beside your speed.
// Mirrors src/drive-guidance.ts and DriveGuidance.kt. Both come from OpenStreetMap by way of the route: lanes from
// `turn:lanes`, limits from `maxspeed`.

public struct Lane: Equatable, Sendable {
    /// The arrows painted on the lane, such as `left`, `straight` or `slight right`.
    public var directions: [String]
    /// Whether the lane leads where the route goes.
    public var usable: Bool
    /// The arrow to follow, in a lane that has several.
    public var follow: String?

    public init(directions: [String], usable: Bool, follow: String? = nil) {
        self.directions = directions
        self.usable = usable
        self.follow = follow
    }
}

public enum SpeedUnit: String, Sendable {
    case kilometres = "km/h"
    case miles = "mph"
}

public struct SpeedLimit: Equatable, Sendable {
    public var value: Int
    public var unit: SpeedUnit
    /// Square signs, as in North America, or round ones with a red ring, as in most other places.
    public var square: Bool

    public init(value: Int, unit: SpeedUnit, square: Bool) {
        self.value = value
        self.unit = unit
        self.square = square
    }
}

/// What the guidance screen adds while driving.
public struct DriveStatus: Equatable, Sendable {
    public var lanes: [Lane]
    public var limit: SpeedLimit?
    public var speed: Int?
    public var unit: SpeedUnit

    public var over: Bool {
        guard let limit, let speed else { return false }
        return speed > limit.value
    }

    public init(lanes: [Lane] = [], limit: SpeedLimit? = nil, speed: Int? = nil, unit: SpeedUnit = .kilometres) {
        self.lanes = lanes
        self.limit = limit
        self.speed = speed
        self.unit = unit
    }
}

/// What is read out: everything, only news such as a new route, or nothing.
public enum GuidanceSound: String, Sendable {
    case all = "All directions"
    case alerts = "Alerts only"
    case muted = "Muted"

    public var label: String { rawValue }

    public var next: GuidanceSound {
        switch self {
        case .all: return .alerts
        case .alerts: return .muted
        case .muted: return .all
        }
    }
}

/// A point on a lane arrow's 24 by 24 grid.
public struct ArrowPoint: Equatable, Sendable {
    public var x: Double
    public var y: Double

    public init(_ x: Double, _ y: Double) {
        self.x = x
        self.y = y
    }
}

/// One lane arrow: the line from the bottom of the lane, then its head. `dim` is for arrows the route doesn't follow.
public struct LaneArrow: Equatable, Sendable {
    public var line: [ArrowPoint]
    public var head: [ArrowPoint]
    public var dim = false
}

/// A lane's arrows in the order to draw them, and how far to move them to the middle of the lane.
public struct LaneDrawing: Equatable, Sendable {
    public var arrows: [LaneArrow]
    public var shift: Double
}

public enum DriveGuidance {
    private static let kilometresPerMile = 1.609344

    /// The lanes to draw this far before the turn, from left to right. Empty where nobody has mapped them.
    public static func lanesAhead(step: OsrmStep?, distanceToManeuver: Double) -> [Lane] {
        let banner = (step?.bannerInstructions ?? [])
            .sorted { $0.distanceAlongGeometry < $1.distanceAlongGeometry }
            .first { distanceToManeuver <= $0.distanceAlongGeometry + 1 }
        return (banner?.sub?.components ?? []).filter { $0.type == "lane" }
            .map { Lane(directions: $0.directions, usable: $0.active, follow: $0.activeDirection) }
    }

    private static let counts = ["no", "one", "two", "three", "four", "five", "six"]
    private static let places = ["", "first", "second", "third", "fourth", "fifth", "sixth"]

    /// Which lanes to use, in words. Nothing when every lane will do, or when words would be harder to follow than the arrows.
    public static func laneAdvice(_ lanes: [Lane]) -> String? {
        guard let first = lanes.firstIndex(where: \.usable), let last = lanes.lastIndex(where: \.usable) else { return nil }
        let count = last - first + 1
        if count == lanes.count || lanes[first...last].contains(where: { !$0.usable }) { return nil }
        let right = lanes.count - 1 - last
        let which = first == 0 ? "left" : right == 0 ? "right" : first == right ? "middle" : nil
        if let which {
            if count == 1 { return "Use the \(which) lane" }
            return counts.indices.contains(count) ? "Use the \(which) \(counts[count]) lanes" : nil
        }
        let place = min(first, right) + 1
        guard count == 1, places.indices.contains(place) else { return nil }
        return "Use the \(places[place]) lane from the \(first < right ? "left" : "right")"
    }

    /// What VoiceOver says for the lane arrows.
    public static func laneDescription(_ lanes: [Lane]) -> String {
        if let advice = laneAdvice(lanes) { return advice }
        if lanes.allSatisfy(\.usable) { return "Any lane" }
        let usable = lanes.indices.filter { lanes[$0].usable }.map { String($0 + 1) }
        return "Lanes to use, from the left: " + usable.joined(separator: ", ")
    }

    private static func points(_ pairs: (Double, Double)...) -> [ArrowPoint] { pairs.map { ArrowPoint($0.0, $0.1) } }

    // Arrows in the same lane share the foot of the line, and their heads keep clear of each other.
    private static let arrows: [String: LaneArrow] = [
        "straight": LaneArrow(line: points((12, 21), (12, 4)), head: points((8, 8), (12, 4), (16, 8))),
        "slight right": LaneArrow(line: points((12, 21), (12, 19), (21, 10)), head: points((16, 10), (21, 10), (21, 15))),
        "right": LaneArrow(line: points((12, 21), (12, 15), (21, 15)), head: points((17, 11), (21, 15), (17, 19))),
        "sharp right": LaneArrow(line: points((12, 21), (12, 10), (20, 18)), head: points((20, 13), (20, 18), (15, 18))),
        "uturn": LaneArrow(line: points((12, 21), (12, 4), (4, 4), (4, 12)), head: points((1, 9), (4, 12), (7, 9))),
    ]

    /// The arrow for a direction. A lane with no arrow painted on it, or one this doesn't know, gets a plain line.
    public static func laneArrow(_ direction: String) -> LaneArrow {
        if let arrow = arrows[direction] { return arrow }
        guard let other = arrows[direction.replacingOccurrences(of: "left", with: "right")] else {
            return LaneArrow(line: points((12, 21), (12, 4)), head: [])
        }
        let mirror = { (points: [ArrowPoint]) in points.map { ArrowPoint(24 - $0.x, $0.y) } }
        return LaneArrow(line: mirror(other.line), head: mirror(other.head))
    }

    public static func laneDrawing(_ lane: Lane) -> LaneDrawing {
        let shown = lane.directions.isEmpty ? ["none"] : lane.directions
        let followed = shown.filter { $0 == lane.follow }
        // The arrow to follow lies over the others.
        let drawn = (shown.filter { $0 != lane.follow } + followed).map { direction in
            var arrow = laneArrow(direction)
            arrow.dim = !followed.isEmpty && direction != lane.follow
            return arrow
        }
        let across = drawn.flatMap { ($0.line + $0.head).map(\.x) }
        return LaneDrawing(arrows: drawn, shift: 12 - ((across.min() ?? 12) + (across.max() ?? 12)) / 2)
    }

    /// Shares a leg's limits out to its steps. A list that doesn't match the leg's segments is left out, not guessed at.
    static func withLimits(_ steps: [NavStep], limits: [OsrmMaxSpeed]?) -> [NavStep] {
        let segments = steps.filter { $0.step.maneuver.type != "arrive" }.reduce(0) { $0 + $1.points.count - 1 }
        guard let limits, limits.count == segments else { return steps }
        var first = 0
        return steps.map { step in
            guard step.step.maneuver.type != "arrive" else { return step }
            var step = step
            step.limits = Array(limits[first..<(first + step.points.count - 1)])
            first += step.limits.count
            return step
        }
    }

    /// Speeds in the unit this country's signs use.
    public static func speedUnit(step: OsrmStep?) -> SpeedUnit { step?.speedLimitUnit == "mph" ? .miles : .kilometres }

    private static func value(_ kilometres: Double, in unit: SpeedUnit) -> Int {
        Int((unit == .miles ? kilometres / kilometresPerMile : kilometres).rounded())
    }

    /// A speed from the phone, in metres a second, as a speedometer would show it.
    public static func shownSpeed(_ metresPerSecond: Double, unit: SpeedUnit) -> Int {
        value(max(0, metresPerSecond) * 3.6, in: unit)
    }

    /// The posted limit at a point of the trip. Nothing where the road has none, or where nobody has mapped it.
    public static func speedLimitAt(trip: NavTrip, stepIndex: Int, along: Double) -> SpeedLimit? {
        guard trip.steps.indices.contains(stepIndex) else { return nil }
        let current = trip.steps[stepIndex]
        guard let last = current.limits.last else { return nil }
        let next = current.offsets.firstIndex { $0 > along - current.start }
        let limit = next.map { current.limits[max(0, $0 - 1)] } ?? last
        guard let speed = limit.speed, speed > 0, !limit.none, !limit.unknown else { return nil }
        let unit = speedUnit(step: current.step)
        return SpeedLimit(
            value: value(limit.unit == "mph" ? speed * kilometresPerMile : speed, in: unit),
            unit: unit,
            square: current.step.speedLimitSign == "mutcd"
        )
    }

    /// Lanes, limit and speed at a point of the trip. Away from the route only the speed is known.
    public static func status(trip: NavTrip, progress: NavProgress, metresPerSecond: Double?, onRoute: Bool = true) -> DriveStatus {
        let step = trip.steps.indices.contains(progress.stepIndex) ? trip.steps[progress.stepIndex].step : nil
        let unit = speedUnit(step: step)
        return DriveStatus(
            lanes: onRoute ? lanesAhead(step: step, distanceToManeuver: progress.distanceToManeuver) : [],
            limit: onRoute ? speedLimitAt(trip: trip, stepIndex: progress.stepIndex, along: progress.along) : nil,
            speed: metresPerSecond.flatMap { $0.isFinite ? shownSpeed($0, unit: unit) : nil },
            unit: unit
        )
    }
}

/// Adds which lane to use to the spoken instructions, once before each turn.
public final class LaneVoice {
    private var spoken: Set<Int> = []

    public init() {}

    /// The words for an announcement that is due. Lanes come close to the turn, and never with the words that open a step.
    public func words(trip: NavTrip, stepIndex: Int, due: OsrmVoiceInstruction) -> String {
        let step = trip.steps[stepIndex].step
        let farthest = step.voiceInstructions.map(\.distanceAlongGeometry).max() ?? due.distanceAlongGeometry
        let near = due.distanceAlongGeometry <= 1000 && due.distanceAlongGeometry < farthest
        guard near, !spoken.contains(stepIndex),
              let advice = DriveGuidance.laneAdvice(DriveGuidance.lanesAhead(step: step, distanceToManeuver: 0))
        else { return due.announcement }
        spoken.insert(stepIndex)
        return due.announcement.trimmingCharacters(in: CharacterSet(charactersIn: ". ")) + ". \(advice)."
    }

    public func clear() {
        spoken.removeAll()
    }
}
