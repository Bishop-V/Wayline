import Foundation

// Turn-by-turn guidance models, state machine and Ferrostar adapter interface shared with Android.
// Mirrors src/navigation-core.ts and uses the OSRM route shape returned by POST /api/wayline/v1/routes/navigation
// (and Valhalla with `format: "osrm"`, `banner_instructions`, and `voice_instructions`), which Ferrostar reads.

public struct OsrmManeuver: Equatable, Sendable, Decodable {
    public var type: String
    public var modifier: String?
    public var location: [Double]
    public var bearingBefore: Double?
    public var bearingAfter: Double?
    public var instruction: String?
    public var exit: Int?

    public init(
        type: String,
        modifier: String? = nil,
        location: [Double] = [],
        bearingBefore: Double? = nil,
        bearingAfter: Double? = nil,
        instruction: String? = nil,
        exit: Int? = nil
    ) {
        self.type = type
        self.modifier = modifier
        self.location = location
        self.bearingBefore = bearingBefore
        self.bearingAfter = bearingAfter
        self.instruction = instruction
        self.exit = exit
    }

    public var lonLat: LonLat {
        location.count >= 2 ? LonLat(location[0], location[1]) : LonLat(0, 0)
    }

    private enum CodingKeys: String, CodingKey {
        case type, modifier, location, instruction, exit
        case bearingBefore = "bearing_before"
        case bearingAfter = "bearing_after"
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        type = try values.decode(String.self, forKey: .type)
        modifier = try values.decodeIfPresent(String.self, forKey: .modifier)
        location = try values.decodeIfPresent([Double].self, forKey: .location) ?? []
        bearingBefore = try values.decodeIfPresent(Double.self, forKey: .bearingBefore)
        bearingAfter = try values.decodeIfPresent(Double.self, forKey: .bearingAfter)
        instruction = try values.decodeIfPresent(String.self, forKey: .instruction)
        exit = try values.decodeIfPresent(Int.self, forKey: .exit)
    }
}

public struct OsrmVoiceInstruction: Equatable, Sendable, Decodable {
    public var distanceAlongGeometry: Double
    public var announcement: String
    public var ssmlAnnouncement: String?

    public init(distanceAlongGeometry: Double, announcement: String, ssmlAnnouncement: String? = nil) {
        self.distanceAlongGeometry = distanceAlongGeometry
        self.announcement = announcement
        self.ssmlAnnouncement = ssmlAnnouncement
    }
}

/// One part of a banner. Those of type `lane` are the road's lanes before the turn, from left to right.
public struct OsrmBannerComponent: Equatable, Sendable, Decodable {
    public var type: String
    public var directions: [String]
    public var active: Bool
    public var activeDirection: String?

    private enum CodingKeys: String, CodingKey {
        case type, directions, active
        case activeDirection = "active_direction"
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        type = try values.decodeIfPresent(String.self, forKey: .type) ?? ""
        directions = try values.decodeIfPresent([String].self, forKey: .directions) ?? []
        active = try values.decodeIfPresent(Bool.self, forKey: .active) ?? false
        activeDirection = try values.decodeIfPresent(String.self, forKey: .activeDirection)
    }
}

public struct OsrmBannerText: Equatable, Sendable, Decodable {
    public var text: String
    public var type: String?
    public var modifier: String?
    public var degrees: Double?
    public var components: [OsrmBannerComponent]?

    public init(text: String, type: String? = nil, modifier: String? = nil, degrees: Double? = nil) {
        self.text = text
        self.type = type
        self.modifier = modifier
        self.degrees = degrees
    }
}

public struct OsrmBannerInstruction: Equatable, Sendable, Decodable {
    public var distanceAlongGeometry: Double
    public var primary: OsrmBannerText
    public var secondary: OsrmBannerText?
    public var sub: OsrmBannerText?

    public init(
        distanceAlongGeometry: Double,
        primary: OsrmBannerText,
        secondary: OsrmBannerText? = nil,
        sub: OsrmBannerText? = nil
    ) {
        self.distanceAlongGeometry = distanceAlongGeometry
        self.primary = primary
        self.secondary = secondary
        self.sub = sub
    }
}

public struct OsrmStep: Equatable, Sendable, Decodable {
    public var geometry: String
    public var maneuver: OsrmManeuver
    public var name: String?
    public var ref: String?
    public var mode: String?
    public var distance: Double
    public var duration: Double
    public var voiceInstructions: [OsrmVoiceInstruction]
    public var bannerInstructions: [OsrmBannerInstruction]
    /// How this country writes speeds (`km/h` or `mph`) and shapes its signs (`vienna`, round, or `mutcd`, square).
    public var speedLimitUnit: String?
    public var speedLimitSign: String?

    public init(
        geometry: String = "",
        maneuver: OsrmManeuver,
        name: String? = nil,
        ref: String? = nil,
        mode: String? = nil,
        distance: Double = 0,
        duration: Double = 0,
        voiceInstructions: [OsrmVoiceInstruction] = [],
        bannerInstructions: [OsrmBannerInstruction] = []
    ) {
        self.geometry = geometry
        self.maneuver = maneuver
        self.name = name
        self.ref = ref
        self.mode = mode
        self.distance = distance
        self.duration = duration
        self.voiceInstructions = voiceInstructions
        self.bannerInstructions = bannerInstructions
    }

    private enum CodingKeys: String, CodingKey {
        case geometry, maneuver, name, ref, mode, distance, duration, voiceInstructions, bannerInstructions
        case speedLimitUnit, speedLimitSign
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        geometry = try values.decodeIfPresent(String.self, forKey: .geometry) ?? ""
        maneuver = try values.decode(OsrmManeuver.self, forKey: .maneuver)
        name = try values.decodeIfPresent(String.self, forKey: .name)
        ref = try values.decodeIfPresent(String.self, forKey: .ref)
        mode = try values.decodeIfPresent(String.self, forKey: .mode)
        distance = try values.decodeIfPresent(Double.self, forKey: .distance) ?? 0
        duration = try values.decodeIfPresent(Double.self, forKey: .duration) ?? 0
        voiceInstructions = try values.decodeIfPresent([OsrmVoiceInstruction].self, forKey: .voiceInstructions) ?? []
        bannerInstructions = try values.decodeIfPresent([OsrmBannerInstruction].self, forKey: .bannerInstructions) ?? []
        speedLimitUnit = try values.decodeIfPresent(String.self, forKey: .speedLimitUnit)
        speedLimitSign = try values.decodeIfPresent(String.self, forKey: .speedLimitSign)
    }
}

/// The posted limit on one stretch of a leg. `none` is a road without a limit, `unknown` one nobody has tagged.
public struct OsrmMaxSpeed: Equatable, Sendable, Decodable {
    public var speed: Double?
    public var unit: String?
    public var none: Bool
    public var unknown: Bool

    private enum CodingKeys: String, CodingKey { case speed, unit, none, unknown }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        speed = try values.decodeIfPresent(Double.self, forKey: .speed)
        unit = try values.decodeIfPresent(String.self, forKey: .unit)
        none = try values.decodeIfPresent(Bool.self, forKey: .none) ?? false
        unknown = try values.decodeIfPresent(Bool.self, forKey: .unknown) ?? false
    }
}

/// What a leg says about each segment between its points.
public struct OsrmAnnotation: Equatable, Sendable, Decodable {
    public var maxspeed: [OsrmMaxSpeed]?
}

public struct OsrmLeg: Equatable, Sendable, Decodable {
    public var steps: [OsrmStep]
    public var distance: Double
    public var duration: Double
    public var summary: String?
    public var annotation: OsrmAnnotation?

    public init(steps: [OsrmStep] = [], distance: Double = 0, duration: Double = 0, summary: String? = nil) {
        self.steps = steps
        self.distance = distance
        self.duration = duration
        self.summary = summary
    }

    private enum CodingKeys: String, CodingKey { case steps, distance, duration, summary, annotation }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        steps = try values.decodeIfPresent([OsrmStep].self, forKey: .steps) ?? []
        distance = try values.decodeIfPresent(Double.self, forKey: .distance) ?? 0
        duration = try values.decodeIfPresent(Double.self, forKey: .duration) ?? 0
        summary = try values.decodeIfPresent(String.self, forKey: .summary)
        annotation = try values.decodeIfPresent(OsrmAnnotation.self, forKey: .annotation)
    }
}

public struct OsrmRoute: Equatable, Sendable, Decodable {
    public var geometry: String?
    public var distance: Double
    public var duration: Double
    public var legs: [OsrmLeg]

    public init(geometry: String? = nil, distance: Double = 0, duration: Double = 0, legs: [OsrmLeg] = []) {
        self.geometry = geometry
        self.distance = distance
        self.duration = duration
        self.legs = legs
    }

    private enum CodingKeys: String, CodingKey { case geometry, distance, duration, legs }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        geometry = try values.decodeIfPresent(String.self, forKey: .geometry)
        distance = try values.decodeIfPresent(Double.self, forKey: .distance) ?? 0
        duration = try values.decodeIfPresent(Double.self, forKey: .duration) ?? 0
        legs = try values.decodeIfPresent([OsrmLeg].self, forKey: .legs) ?? []
    }
}

struct OsrmRoutesResponse: Decodable {
    var code: String?
    var routes: [OsrmRoute]?
}

public struct NavStep: Equatable, Sendable {
    public var step: OsrmStep
    public var leg: Int
    public var points: [LonLat]
    /// Distance from the step's first point to each of its points, in metres.
    public var offsets: [Double]
    /// Distance along the whole trip where this step starts, in metres.
    public var start: Double
    public var length: Double
    /// The posted limit on each segment between the step's points, when the route has them.
    public var limits: [OsrmMaxSpeed] = []

    public init(step: OsrmStep, leg: Int, points: [LonLat], offsets: [Double], start: Double, length: Double) {
        self.step = step
        self.leg = leg
        self.points = points
        self.offsets = offsets
        self.start = start
        self.length = length
    }
}

public struct NavTrip: Equatable, Sendable {
    public var steps: [NavStep]
    public var length: Double
    public var duration: Double
    public var points: [LonLat]

    public var bounds: Bounds? { Bounds.around(points) }

    public init(steps: [NavStep], length: Double, duration: Double, points: [LonLat]) {
        self.steps = steps
        self.length = length
        self.duration = duration
        self.points = points
    }
}

public struct NavPosition: Equatable, Sendable {
    /// Distance travelled along the trip, in metres.
    public var along: Double
    /// Distance from the fix to the route line, in metres.
    public var offRoute: Double
    public var stepIndex: Int
    public var snapped: LonLat
    /// Direction of the route line at the snapped point, in degrees clockwise from north.
    public var bearing: Double

    public init(along: Double, offRoute: Double, stepIndex: Int, snapped: LonLat, bearing: Double) {
        self.along = along
        self.offRoute = offRoute
        self.stepIndex = stepIndex
        self.snapped = snapped
        self.bearing = bearing
    }
}

public struct NavInstruction: Equatable, Sendable {
    public var type: String
    public var modifier: String?
    public var text: String
    public var then: String?

    public init(type: String, modifier: String? = nil, text: String, then: String? = nil) {
        self.type = type
        self.modifier = modifier
        self.text = text
        self.then = then
    }
}

public struct NavProgress: Equatable, Sendable {
    public var along: Double
    public var offRoute: Double
    public var stepIndex: Int
    public var snapped: LonLat
    public var bearing: Double
    public var distanceToManeuver: Double
    public var remainingDistance: Double
    public var remainingDuration: Double
    public var instruction: NavInstruction
    public var arrived: Bool

    public init(
        along: Double,
        offRoute: Double,
        stepIndex: Int,
        snapped: LonLat,
        bearing: Double,
        distanceToManeuver: Double,
        remainingDistance: Double,
        remainingDuration: Double,
        instruction: NavInstruction,
        arrived: Bool
    ) {
        self.along = along
        self.offRoute = offRoute
        self.stepIndex = stepIndex
        self.snapped = snapped
        self.bearing = bearing
        self.distanceToManeuver = distanceToManeuver
        self.remainingDistance = remainingDistance
        self.remainingDuration = remainingDuration
        self.instruction = instruction
        self.arrived = arrived
    }
}

public struct LocationFix: Equatable, Sendable {
    public var point: LonLat
    public var accuracy: Double
    public var bearing: Double?
    public var speed: Double?
    public var timestampMs: Int64

    public init(point: LonLat, accuracy: Double = 10, bearing: Double? = nil, speed: Double? = nil, timestampMs: Int64 = 0) {
        self.point = point
        self.accuracy = accuracy
        self.bearing = bearing
        self.speed = speed
        self.timestampMs = timestampMs
    }
}

public struct OffRouteCheck: Equatable, Sendable {
    public var offRoute: Bool
    public var strikes: Int

    public init(offRoute: Bool, strikes: Int) {
        self.offRoute = offRoute
        self.strikes = strikes
    }
}

public struct GuidanceUpdate: Equatable, Sendable {
    public var progress: NavProgress
    public var spokenAnnouncement: String?
    public var shouldReroute: Bool
    public var offRouteStrikes: Int
    /// Whether this fix is close enough to the route to say how far along it is.
    public var onRoute: Bool

    public init(
        progress: NavProgress,
        spokenAnnouncement: String? = nil,
        shouldReroute: Bool = false,
        offRouteStrikes: Int = 0,
        onRoute: Bool = true
    ) {
        self.progress = progress
        self.spokenAnnouncement = spokenAnnouncement
        self.shouldReroute = shouldReroute
        self.offRouteStrikes = offRouteStrikes
        self.onRoute = onRoute
    }
}

/// Adapter boundary for turn-by-turn guidance engines (such as Ferrostar's native controller).
/// Keeping this protocol in shared core lets both apps swap between the built-in Wayline engine
/// and Ferrostar without changing UI, tests, or route-fetching code.
public protocol NavigationEngine: AnyObject {
    var currentTrip: NavTrip? { get }
    func start(route: OsrmRoute, mode: TravelMode)
    func update(fix: LocationFix) -> GuidanceUpdate?
    func replaceRoute(route: OsrmRoute)
    func reset()
}

/// Snapshot of an active turn-by-turn guidance session for the UI.
/// One upcoming turn row for the tappable maneuver step list during active guidance.
public struct GuidanceStepItem: Equatable, Sendable, Identifiable {
    public var stepIndex: Int
    public var type: String
    public var modifier: String?
    public var text: String
    public var distance: Double
    public var point: LonLat
    public var isCurrent: Bool

    public var id: Int { stepIndex }

    public init(
        stepIndex: Int,
        type: String,
        modifier: String? = nil,
        text: String,
        distance: Double,
        point: LonLat,
        isCurrent: Bool
    ) {
        self.stepIndex = stepIndex
        self.type = type
        self.modifier = modifier
        self.text = text
        self.distance = distance
        self.point = point
        self.isCurrent = isCurrent
    }
}

public struct GuidanceState: Equatable, Sendable {
    public var mode: TravelMode
    public var destination: Place
    public var trip: NavTrip
    public var progress: NavProgress
    public var sound: GuidanceSound
    public var overview: Bool
    public var rerouting: Bool
    public var offRouteStrikes: Int
    public var lastAnnouncement: String?
    /// Lanes, the speed limit and the speed. Only while driving.
    public var drive: DriveStatus?
    /// Legs of this route already driven, so a new route only goes to the stops still ahead.
    public var legsDone = 0
    /// Minimal high-contrast monochrome mode to save battery on OLED screens.
    public var powerSaving = false
    /// True after the person pans the map during guidance until they tap Recenter.
    public var recenterNeeded = false
    /// Destination building outline, mapped entrances, and nearby public parking (when driving).
    public var arrival: ArrivalGuidance?

    public var arrived: Bool { progress.arrived }

    public init(
        mode: TravelMode,
        destination: Place,
        trip: NavTrip,
        progress: NavProgress,
        sound: GuidanceSound = .all,
        overview: Bool = false,
        rerouting: Bool = false,
        offRouteStrikes: Int = 0,
        lastAnnouncement: String? = nil,
        drive: DriveStatus? = nil,
        powerSaving: Bool = false,
        recenterNeeded: Bool = false,
        arrival: ArrivalGuidance? = nil
    ) {
        self.mode = mode
        self.destination = destination
        self.trip = trip
        self.progress = progress
        self.sound = sound
        self.overview = overview
        self.rerouting = rerouting
        self.offRouteStrikes = offRouteStrikes
        self.lastAnnouncement = lastAnnouncement
        self.drive = drive
        self.powerSaving = powerSaving
        self.recenterNeeded = recenterNeeded
        self.arrival = arrival
    }

    public func etaText(now: Date = Date(), zone: TimeZone) -> String {
        NavigationCore.formatEta(now: now, remainingDurationSeconds: progress.remainingDuration, zone: zone)
    }
}

/// Keeps track of which spoken instructions have already been emitted for the current route.
public final class VoiceQueue {
    private var spoken: Set<String> = []

    public init() {}

    /// Returns the announcement due at this point, if any, and marks older ones in the same step as spoken.
    public func due(trip: NavTrip, stepIndex: Int, distanceToManeuver: Double) -> OsrmVoiceInstruction? {
        guard trip.steps.indices.contains(stepIndex) else { return nil }
        let instructions = trip.steps[stepIndex].step.voiceInstructions
        let passed = instructions.enumerated()
            .map { (key: "\(stepIndex):\($0.offset)", instruction: $0.element) }
            .filter { distanceToManeuver <= $0.instruction.distanceAlongGeometry + 1 }
            .sorted { $0.instruction.distanceAlongGeometry < $1.instruction.distanceAlongGeometry }
        guard let nearest = passed.first, !spoken.contains(nearest.key) else { return nil }
        for item in passed { spoken.insert(item.key) }
        return nearest.instruction
    }

    public func clear() {
        spoken.removeAll()
    }
}

/// Pure guidance calculations matching `src/navigation-core.ts` and Ferrostar's instruction rules.
public enum NavigationCore {
    private static let earthRadius = 6_371_008.8
    private static let radians = Double.pi / 180.0

    private static let modifierWords: [String: String] = [
        "left": "Turn left",
        "right": "Turn right",
        "slight left": "Bear left",
        "slight right": "Bear right",
        "sharp left": "Turn sharp left",
        "sharp right": "Turn sharp right",
        "uturn": "Make a U-turn",
        "straight": "Continue straight",
    ]

    public static func distance(_ a: LonLat, _ b: LonLat) -> Double {
        let dLat = (b.lat - a.lat) * radians
        let dLon = (b.lon - a.lon) * radians
        let sinLat = sin(dLat / 2)
        let sinLon = sin(dLon / 2)
        let h = sinLat * sinLat + cos(a.lat * radians) * cos(b.lat * radians) * sinLon * sinLon
        return 2 * earthRadius * asin(min(1, sqrt(h)))
    }

    public static func bearing(_ a: LonLat, _ b: LonLat) -> Double {
        let dLon = (b.lon - a.lon) * radians
        let y = sin(dLon) * cos(b.lat * radians)
        let x = cos(a.lat * radians) * sin(b.lat * radians)
            - sin(a.lat * radians) * cos(b.lat * radians) * cos(dLon)
        return (atan2(y, x) / radians + 360).truncatingRemainder(dividingBy: 360)
    }

    public static func createTrip(_ route: OsrmRoute) -> NavTrip {
        var steps: [NavStep] = []
        var points: [LonLat] = []
        var start = 0.0
        for (legIndex, leg) in route.legs.enumerated() {
            var legSteps: [NavStep] = []
            for step in leg.steps {
                var stepPoints: [LonLat] = []
                if !step.geometry.isEmpty, let decoded = try? Polyline.decode(step.geometry, precision: 6) {
                    stepPoints = decoded
                }
                if stepPoints.isEmpty { stepPoints = [step.maneuver.lonLat] }
                var offsets: [Double] = [0]
                for index in 1..<stepPoints.count {
                    offsets.append(offsets[index - 1] + distance(stepPoints[index - 1], stepPoints[index]))
                }
                let length = offsets.last ?? 0
                legSteps.append(NavStep(step: step, leg: legIndex, points: stepPoints, offsets: offsets, start: start, length: length))
                for point in stepPoints {
                    if points.last != point { points.append(point) }
                }
                start += length
            }
            steps += DriveGuidance.withLimits(legSteps, limits: leg.annotation?.maxspeed)
        }
        return NavTrip(steps: steps, length: start, duration: route.duration, points: points)
    }

    private static func project(_ point: LonLat, _ a: LonLat, _ b: LonLat) -> (t: Double, snapped: LonLat, distance: Double) {
        let scale = cos(point.lat * radians)
        let ax = (a.lon - point.lon) * scale
        let ay = a.lat - point.lat
        let bx = (b.lon - point.lon) * scale
        let by = b.lat - point.lat
        let dx = bx - ax
        let dy = by - ay
        let lengthSquared = dx * dx + dy * dy
        let t = lengthSquared != 0 ? max(0, min(1, -(ax * dx + ay * dy) / lengthSquared)) : 0
        let snapped = LonLat(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t)
        return (t, snapped, distance(point, snapped))
    }

    /// Snap a location fix to the trip. Prefers the closest point at or after `previousAlong`,
    /// so a route that doubles back on itself does not jump ahead or behind.
    public static func locate(trip: NavTrip, point: LonLat, previousAlong: Double = 0) -> NavPosition {
        var best: NavPosition?
        var bestScore = Double.infinity
        for (stepIndex, navStep) in trip.steps.enumerated() {
            if navStep.start + navStep.length < previousAlong - 30 { continue }
            let pts = navStep.points
            let offsets = navStep.offsets
            guard pts.count >= 2 else { continue }
            for index in 1..<pts.count {
                let segment = project(point, pts[index - 1], pts[index])
                let along = navStep.start + offsets[index - 1] + (offsets[index] - offsets[index - 1]) * segment.t
                let score = segment.distance + max(0, along - previousAlong - 400) * 0.25
                if score < bestScore {
                    bestScore = score
                    best = NavPosition(
                        along: along,
                        offRoute: segment.distance,
                        stepIndex: stepIndex,
                        snapped: segment.snapped,
                        bearing: bearing(pts[index - 1], pts[index])
                    )
                }
            }
        }
        if let best { return best }
        let last = max(0, trip.steps.count - 1)
        let end = trip.points.last ?? point
        return NavPosition(along: trip.length, offRoute: distance(point, end), stepIndex: last, snapped: end, bearing: 0)
    }

    private static func fallbackText(_ step: OsrmStep) -> String {
        if let instruction = step.maneuver.instruction, !instruction.isEmpty {
            return instruction.hasSuffix(".") ? String(instruction.dropLast()) : instruction
        }
        if step.maneuver.type == "arrive" { return "Arrive at your destination" }
        let action = modifierWords[step.maneuver.modifier ?? ""] ?? "Continue"
        if let name = step.name, !name.isEmpty { return "\(action) onto \(name)" }
        return action
    }

    private static func upcoming(trip: NavTrip, stepIndex: Int) -> NavStep? {
        guard !trip.steps.isEmpty else { return nil }
        return trip.steps[min(stepIndex + 1, trip.steps.count - 1)]
    }

    public static func instructionFor(trip: NavTrip, stepIndex: Int, distanceToManeuver: Double) -> NavInstruction {
        let current = trip.steps.indices.contains(stepIndex) ? trip.steps[stepIndex] : nil
        guard let next = upcoming(trip: trip, stepIndex: stepIndex) else {
            return NavInstruction(type: "arrive", text: "Arrive at your destination")
        }
        let banners = current?.step.bannerInstructions ?? []
        let banner = banners
            .sorted { $0.distanceAlongGeometry < $1.distanceAlongGeometry }
            .first { distanceToManeuver <= $0.distanceAlongGeometry + 1 }
            ?? banners.first
        let afterNext = trip.steps.indices.contains(stepIndex + 2) ? trip.steps[stepIndex + 2] : nil
        let then: String? = {
            if let afterNext, next.length < 150, next != current { return fallbackText(afterNext.step) }
            return nil
        }()
        if let banner {
            let text = banner.primary.text.isEmpty ? fallbackText(next.step) : banner.primary.text
            let subText = banner.sub?.text.isEmpty == false ? banner.sub?.text : then
            return NavInstruction(
                type: banner.primary.type ?? next.step.maneuver.type,
                modifier: banner.primary.modifier ?? next.step.maneuver.modifier,
                text: text,
                then: subText
            )
        }
        return NavInstruction(
            type: next.step.maneuver.type,
            modifier: next.step.maneuver.modifier,
            text: fallbackText(next.step),
            then: then
        )
    }

    public static func progressAt(trip: NavTrip, position: NavPosition) -> NavProgress {
        guard trip.steps.indices.contains(position.stepIndex) else {
            return NavProgress(
                along: position.along,
                offRoute: position.offRoute,
                stepIndex: position.stepIndex,
                snapped: position.snapped,
                bearing: position.bearing,
                distanceToManeuver: 0,
                remainingDistance: 0,
                remainingDuration: 0,
                instruction: NavInstruction(type: "arrive", text: "Arrive at your destination"),
                arrived: true
            )
        }
        let current = trip.steps[position.stepIndex]
        let distanceToManeuver = max(0, current.start + current.length - position.along)
        let remainingDistance = max(0, trip.length - position.along)
        let stepShare = current.length > 0 ? distanceToManeuver / current.length : 0
        var remainingDuration = current.step.duration * stepShare
        if position.stepIndex + 1 < trip.steps.count {
            for later in trip.steps[(position.stepIndex + 1)...] {
                remainingDuration += later.step.duration
            }
        }
        return NavProgress(
            along: position.along,
            offRoute: position.offRoute,
            stepIndex: position.stepIndex,
            snapped: position.snapped,
            bearing: position.bearing,
            distanceToManeuver: distanceToManeuver,
            remainingDistance: remainingDistance,
            remainingDuration: remainingDuration,
            instruction: instructionFor(trip: trip, stepIndex: position.stepIndex, distanceToManeuver: distanceToManeuver),
            arrived: remainingDistance <= 25
        )
    }

    /// Upcoming turn rows from the current step through arrival for the tappable maneuver banner list.
    public static func upcomingSteps(trip: NavTrip, currentStepIndex: Int) -> [GuidanceStepItem] {
        guard !trip.steps.isEmpty else { return [] }
        let start = max(0, min(currentStepIndex, trip.steps.count - 1))
        return (start..<trip.steps.count).map { index in
            let navStep = trip.steps[index]
            let maneuver = navStep.step.maneuver
            let rawInstruction = maneuver.instruction?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawBanner = navStep.step.bannerInstructions.first?.primary.text.trimmingCharacters(in: .whitespacesAndNewlines)
            let text = (rawInstruction?.isEmpty == false ? rawInstruction : nil)
                ?? (rawBanner?.isEmpty == false ? rawBanner : nil)
                ?? instructionFor(trip: trip, stepIndex: index, distanceToManeuver: navStep.length).text
            let point = maneuver.location.count >= 2 ? maneuver.lonLat : (navStep.points.first ?? LonLat(0, 0))
            return GuidanceStepItem(
                stepIndex: index,
                type: maneuver.type,
                modifier: maneuver.modifier,
                text: text,
                distance: navStep.length,
                point: point,
                isCurrent: index == start
            )
        }
    }

    /// Off route after three fixes in a row beyond `threshold`, allowing for the fix's `accuracy`.
    public static func offRouteCheck(previous: Int, offRouteMetres: Double, accuracy: Double, threshold: Double) -> OffRouteCheck {
        let limit = threshold + min(accuracy, 60)
        let strikes = offRouteMetres > limit ? previous + 1 : 0
        return OffRouteCheck(offRoute: strikes >= 3, strikes: strikes)
    }

    /// Mode-specific off-route thresholds in metres, matching the web app.
    public static func offRouteThresholdFor(mode: TravelMode) -> Double {
        switch mode {
        case .car: return 45
        case .bike: return 30
        case .walk, .transit: return 25
        }
    }

    public static func formatSpokenDistance(_ metres: Double) -> String {
        if metres >= 1000 {
            let rounded = (metres / 100).rounded() / 10
            let raw = String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), rounded)
            let trimmed = raw.hasSuffix(".0") ? String(raw.dropLast(2)) : raw
            return "\(trimmed) km"
        }
        if metres >= 100 {
            return "\(Int((metres / 50).rounded() * 50)) m"
        }
        return "\(max(5, Int((metres / 10).rounded() * 10))) m"
    }

    public static func formatEta(now: Date = Date(), remainingDurationSeconds: Double, zone: TimeZone) -> String {
        let arrival = now.addingTimeInterval(max(0, remainingDurationSeconds))
        return Format.clock(formatInstant(arrival), zone: zone)
    }

    /// Sample points along the trip spaced `metresPerTick` apart for simulated drives and tests.
    public static func simulate(trip: NavTrip, metresPerTick: Double) -> [(point: LonLat, bearing: Double)] {
        let points = trip.points
        if points.count < 2 {
            return points.first.map { [($0, 0)] } ?? []
        }
        var result: [(point: LonLat, bearing: Double)] = []
        var index = 1
        var travelled = 0.0
        var segmentStart = 0.0
        var segmentLength = distance(points[0], points[1])
        while true {
            while travelled > segmentStart + segmentLength && index < points.count - 1 {
                segmentStart += segmentLength
                index += 1
                segmentLength = distance(points[index - 1], points[index])
            }
            let from = points[index - 1]
            let to = points[index]
            let t = segmentLength > 0 ? min(1, (travelled - segmentStart) / segmentLength) : 1
            let point = LonLat(from.lon + (to.lon - from.lon) * t, from.lat + (to.lat - from.lat) * t)
            result.append((point, bearing(from, to)))
            if index == points.count - 1 && t >= 1 { break }
            travelled += metresPerTick
        }
        return result
    }
}

/// Default Wayline implementation of `NavigationEngine` matching `src/navigation-core.ts` and
/// Ferrostar's OSRM instruction rules. Can be swapped for a Ferrostar-backed implementation.
public final class WaylineNavigationEngine: NavigationEngine {
    public private(set) var currentTrip: NavTrip?
    private var mode: TravelMode = .car
    private var previousAlong: Double = 0
    private var offRouteStrikes: Int = 0
    private var arrived = false
    private let voiceQueue = VoiceQueue()
    private let laneVoice = LaneVoice()

    public init() {}

    public func start(route: OsrmRoute, mode: TravelMode) {
        self.mode = mode
        currentTrip = NavigationCore.createTrip(route)
        previousAlong = 0
        offRouteStrikes = 0
        arrived = false
        voiceQueue.clear()
        laneVoice.clear()
    }

    public func replaceRoute(route: OsrmRoute) {
        currentTrip = NavigationCore.createTrip(route)
        previousAlong = 0
        offRouteStrikes = 0
        arrived = false
        voiceQueue.clear()
        laneVoice.clear()
    }

    public func update(fix: LocationFix) -> GuidanceUpdate? {
        guard let trip = currentTrip else { return nil }
        let position = NavigationCore.locate(trip: trip, point: fix.point, previousAlong: previousAlong)
        let threshold = NavigationCore.offRouteThresholdFor(mode: mode)
        let onRoute = position.offRoute <= threshold + min(fix.accuracy, 60)
        var progress = NavigationCore.progressAt(trip: trip, position: position)
        // Beside the route, the nearest point on it says nothing about how far the trip has come.
        if onRoute {
            previousAlong = max(previousAlong, position.along)
            arrived = arrived || progress.arrived
        }
        progress.arrived = arrived
        let check: OffRouteCheck
        if arrived {
            check = OffRouteCheck(offRoute: false, strikes: 0)
        } else {
            check = NavigationCore.offRouteCheck(
                previous: offRouteStrikes,
                offRouteMetres: position.offRoute,
                accuracy: fix.accuracy,
                threshold: threshold
            )
        }
        offRouteStrikes = check.strikes
        let due = onRoute ? voiceQueue.due(trip: trip, stepIndex: progress.stepIndex, distanceToManeuver: progress.distanceToManeuver) : nil
        let voice = due.map { mode == .car ? laneVoice.words(trip: trip, stepIndex: progress.stepIndex, due: $0) : $0.announcement }
        return GuidanceUpdate(
            progress: progress,
            spokenAnnouncement: voice,
            shouldReroute: check.offRoute,
            offRouteStrikes: check.strikes,
            onRoute: onRoute
        )
    }

    public func reset() {
        currentTrip = nil
        previousAlong = 0
        offRouteStrikes = 0
        arrived = false
        voiceQueue.clear()
        laneVoice.clear()
    }
}

/// Coordinates an active guidance session: sound, overview, rerouting state, and spoken output.
public final class GuidanceSession {
    private let engine: NavigationEngine
    public private(set) var state: GuidanceState?
    private var lastRerouteMs: Int64?
    private static let rerouteWaitMs: Int64 = 8_000

    public init(engine: NavigationEngine = WaylineNavigationEngine()) {
        self.engine = engine
    }

    @discardableResult
    public func start(route: OsrmRoute, destination: Place, mode: TravelMode, sound: GuidanceSound = .all) -> GuidanceState {
        engine.start(route: route, mode: mode)
        lastRerouteMs = nil
        let trip = engine.currentTrip ?? NavigationCore.createTrip(route)
        let initialPosition = trip.points.first.map { NavigationCore.locate(trip: trip, point: $0, previousAlong: 0) }
            ?? NavPosition(along: 0, offRoute: 0, stepIndex: 0, snapped: destination.point, bearing: 0)
        let progress = NavigationCore.progressAt(trip: trip, position: initialPosition)
        let next = GuidanceState(
            mode: mode,
            destination: destination,
            trip: trip,
            progress: progress,
            sound: sound,
            overview: false,
            rerouting: false,
            offRouteStrikes: 0,
            lastAnnouncement: nil,
            drive: mode == .car ? DriveGuidance.status(trip: trip, progress: progress, metresPerSecond: nil) : nil
        )
        state = next
        return next
    }

    /// Processes a new location fix and returns the updated state plus any announcement to speak now.
    public func onLocation(_ fix: LocationFix) -> (state: GuidanceState, spokenAnnouncement: String?)? {
        guard var current = state, let update = engine.update(fix: fix) else { return nil }
        let spoken = current.sound == .all ? update.spokenAnnouncement : nil
        // Without a wait, a failed reroute would ask the server again with every fix. The web app waits as long.
        let waited = lastRerouteMs.map { fix.timestampMs - $0 >= Self.rerouteWaitMs } ?? true
        let shouldReroute = update.shouldReroute && !current.rerouting && waited
        if shouldReroute { lastRerouteMs = fix.timestampMs }
        let steps = current.trip.steps
        if update.onRoute, steps.indices.contains(update.progress.stepIndex) {
            current.legsDone = max(current.legsDone, steps[update.progress.stepIndex].leg)
        }
        current.progress = update.progress
        current.rerouting = current.rerouting || shouldReroute
        current.offRouteStrikes = update.offRouteStrikes
        if let announcement = update.spokenAnnouncement {
            current.lastAnnouncement = announcement
        }
        if update.progress.arrived {
            current.powerSaving = false
        }
        if current.mode == .car, !update.progress.arrived {
            current.drive = DriveGuidance.status(
                trip: current.trip, progress: update.progress, metresPerSecond: fix.speed, onRoute: update.onRoute
            )
        } else {
            current.drive = nil
        }
        state = current
        return (current, spoken)
    }

    @discardableResult
    public func onRerouted(_ route: OsrmRoute) -> GuidanceState? {
        guard var current = state else { return nil }
        engine.replaceRoute(route: route)
        let trip = engine.currentTrip ?? NavigationCore.createTrip(route)
        let initialPosition = trip.points.first.map { NavigationCore.locate(trip: trip, point: $0, previousAlong: 0) }
            ?? NavPosition(along: 0, offRoute: 0, stepIndex: 0, snapped: current.destination.point, bearing: 0)
        current.trip = trip
        current.progress = NavigationCore.progressAt(trip: trip, position: initialPosition)
        current.rerouting = false
        current.offRouteStrikes = 0
        current.legsDone = 0
        current.recenterNeeded = false
        current.arrival = nil
        state = current
        return current
    }

    @discardableResult
    public func onRerouteFailed() -> GuidanceState? {
        guard var current = state else { return nil }
        current.rerouting = false
        state = current
        return current
    }

    /// Goes from all directions to alerts only, then muted, then back.
    @discardableResult
    public func nextSound() -> GuidanceState? {
        guard var current = state else { return nil }
        current.sound = current.sound.next
        state = current
        return current
    }

    @discardableResult
    public func toggleOverview() -> GuidanceState? {
        guard var current = state else { return nil }
        current.overview.toggle()
        current.recenterNeeded = false
        state = current
        return current
    }

    @discardableResult
    public func togglePowerSaving() -> GuidanceState? {
        guard let current = state else { return nil }
        return setPowerSaving(!current.powerSaving)
    }

    @discardableResult
    public func setPowerSaving(_ enabled: Bool) -> GuidanceState? {
        guard var current = state else { return nil }
        current.powerSaving = enabled && !current.arrived
        state = current
        return current
    }

    @discardableResult
    public func onUserPanMap() -> GuidanceState? {
        guard var current = state else { return nil }
        if current.recenterNeeded { return current }
        current.recenterNeeded = true
        state = current
        return current
    }

    @discardableResult
    public func recenter() -> GuidanceState? {
        guard var current = state else { return nil }
        current.recenterNeeded = false
        current.overview = false
        state = current
        return current
    }

    @discardableResult
    public func setArrival(_ arrival: ArrivalGuidance?) -> GuidanceState? {
        guard var current = state else { return nil }
        current.arrival = arrival
        state = current
        return current
    }

    public func stop() {
        engine.reset()
        state = nil
    }
}
