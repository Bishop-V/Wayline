import Foundation

public enum TravelMode: String, CaseIterable, Sendable {
    case car = "CAR"
    case transit = "TRANSIT"
    case walk = "WALK"
    case bike = "BIKE"

    public var label: String {
        switch self {
        case .car: return "Drive"
        case .transit: return "Transit"
        case .walk: return "Walk"
        case .bike: return "Bike"
        }
    }

    var motisMode: String { rawValue }
}

public struct TripStop: Equatable, Sendable, Decodable {
    public var name: String
    public var lat: Double
    public var lon: Double
    /// The platform or track, where the timetable gives one.
    public var track: String?
    /// The time zone a transit stop's times are read in, when the planner knows it.
    public var timeZone: String?

    public var point: LonLat { LonLat(lon, lat) }

    public init(name: String, point: LonLat, track: String? = nil, timeZone: String? = nil) {
        self.name = name
        lat = point.lat
        lon = point.lon
        self.track = track
        self.timeZone = timeZone
    }

    private enum CodingKeys: String, CodingKey { case name, lat, lon, track }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        name = try values.decodeIfPresent(String.self, forKey: .name) ?? ""
        lat = try values.decode(Double.self, forKey: .lat)
        lon = try values.decode(Double.self, forKey: .lon)
        track = try values.decodeIfPresent(String.self, forKey: .track).flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// One instruction in a leg's step list: "Turn left onto Main Street", and where it happens.
public struct TripStep: Equatable, Sendable, Decodable {
    public var instruction: String
    public var distance: Double
    public var location: LonLat?

    public init(instruction: String, distance: Double, location: LonLat?) {
        self.instruction = instruction
        self.distance = distance
        self.location = location
    }

    private enum CodingKeys: String, CodingKey { case relativeDirection, streetName, distance, polyline }

    /// MOTIS steps give a direction and a street, which read as one instruction.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let direction = try values.decodeIfPresent(String.self, forKey: .relativeDirection)
        let street = try values.decodeIfPresent(String.self, forKey: .streetName)
        instruction = stepInstruction(direction: direction, street: street)
        distance = try values.decodeIfPresent(Double.self, forKey: .distance) ?? 0
        location = (try? values.decodeIfPresent(EncodedLine.self, forKey: .polyline))
            .flatMap { try? Polyline.decode($0).first }
    }
}

func stepInstruction(direction: String?, street: String?) -> String {
    let name = street.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
    let verb: String
    switch direction {
    case "DEPART": verb = "Head"
    case "LEFT": verb = "Turn left"
    case "RIGHT": verb = "Turn right"
    case "SLIGHTLY_LEFT": verb = "Bear left"
    case "SLIGHTLY_RIGHT": verb = "Bear right"
    case "HARD_LEFT": verb = "Turn sharp left"
    case "HARD_RIGHT": verb = "Turn sharp right"
    case "UTURN_LEFT", "UTURN_RIGHT": verb = "Make a U-turn"
    case "CIRCLE_CLOCKWISE", "CIRCLE_COUNTERCLOCKWISE": verb = "At the roundabout, continue"
    case "ELEVATOR": verb = "Take the elevator"
    case "STAIRS": verb = "Take the stairs"
    default: verb = "Continue"
    }
    guard let name else { return verb }
    return verb + (direction == "DEPART" ? " along " : " onto ") + name
}

public struct Leg: Equatable, Sendable, Decodable {
    public var mode: String
    public var duration: Double
    public var distance: Double?
    public var startTime: String
    public var endTime: String
    public var from: TripStop
    public var to: TripStop
    public var routeShortName: String?
    public var routeLongName: String?
    public var headsign: String?
    public var agencyName: String?
    public var routeColor: String?
    public var legGeometry: EncodedLine
    public var steps: [TripStep]
    /// Stops the vehicle calls at between boarding and getting off.
    public var stopCount: Int
    private var points: [LonLat]?

    public init(
        mode: String, duration: Double, distance: Double?, startTime: String, endTime: String,
        from: TripStop, to: TripStop, points: [LonLat], steps: [TripStep] = []
    ) {
        self.mode = mode
        self.duration = duration
        self.distance = distance
        self.startTime = startTime
        self.endTime = endTime
        self.from = from
        self.to = to
        legGeometry = EncodedLine(points: "", precision: 6, length: 0)
        self.points = points
        self.steps = steps
        stopCount = 0
    }

    /// A leg of a transit trip, on foot or on board.
    init(
        mode: String, duration: Double, distance: Double?, startTime: String, endTime: String,
        from: TripStop, to: TripStop, lineName: String?, headsign: String?, agencyName: String?, routeColor: String?,
        shape: EncodedLine, steps: [TripStep], stopCount: Int
    ) {
        self.init(
            mode: mode, duration: duration, distance: distance, startTime: startTime, endTime: endTime,
            from: from, to: to, points: [], steps: steps
        )
        points = nil
        routeShortName = lineName
        self.headsign = headsign
        self.agencyName = agencyName
        self.routeColor = routeColor
        legGeometry = shape
        self.stopCount = stopCount
    }

    private enum CodingKeys: String, CodingKey {
        case mode, duration, distance, startTime, endTime, from, to, routeShortName, routeLongName, headsign,
             agencyName, routeColor, legGeometry, steps, intermediateStops
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        mode = try values.decode(String.self, forKey: .mode)
        duration = try values.decode(Double.self, forKey: .duration)
        distance = try values.decodeIfPresent(Double.self, forKey: .distance)
        startTime = try values.decode(String.self, forKey: .startTime)
        endTime = try values.decode(String.self, forKey: .endTime)
        from = try values.decode(TripStop.self, forKey: .from)
        to = try values.decode(TripStop.self, forKey: .to)
        routeShortName = try values.decodeIfPresent(String.self, forKey: .routeShortName)
        routeLongName = try values.decodeIfPresent(String.self, forKey: .routeLongName)
        headsign = try values.decodeIfPresent(String.self, forKey: .headsign)
        agencyName = try values.decodeIfPresent(String.self, forKey: .agencyName)
        routeColor = try values.decodeIfPresent(String.self, forKey: .routeColor)
        legGeometry = try values.decode(EncodedLine.self, forKey: .legGeometry)
        steps = (try? values.decodeIfPresent([TripStep].self, forKey: .steps)) ?? []
        stopCount = ((try? values.decodeIfPresent([TripStop].self, forKey: .intermediateStops)) ?? []).count + 1
        points = nil
    }

    public static let streetModes: Set<String> = ["WALK", "BIKE", "CAR", "BIKE_RENTAL", "CAR_PARKING", "FLEX", "RENTAL", "ODM"]

    public var isTransit: Bool { !Leg.streetModes.contains(mode) }

    /// The leg's shape on the map, or no points when the server sent a broken one.
    public var line: [LonLat] { points ?? (try? Polyline.decode(legGeometry)) ?? [] }

    /// "201 Somerset" or the mode when the leg has no route name.
    public var label: String {
        if let short = routeShortName, !short.trimmingCharacters(in: .whitespaces).isEmpty { return short }
        if let long = routeLongName, !long.trimmingCharacters(in: .whitespaces).isEmpty { return long }
        let lower = mode.lowercased()
        return lower.prefix(1).uppercased() + lower.dropFirst()
    }
}

/// One way to make a trip: a street route from MOTIS, or a transit trip from the server (see Transit.swift).
public struct Journey: Equatable, Sendable, Decodable {
    public var duration: Double
    public var startTime: String
    public var endTime: String
    public var legs: [Leg]
    public var transfers: Int
    /// The time zones where a transit trip starts and ends, when the planner knows them.
    public var startTimeZone: String?
    public var endTimeZone: String?
    /// Whether Transitous planned the trip, which asks apps to credit it.
    public var fromTransitous = false
    /// The street route this journey came from, so guidance follows exactly the route that was picked.
    public var navigationRoute: OsrmRoute?

    public init(
        duration: Double, startTime: String, endTime: String, legs: [Leg], transfers: Int = 0, navigationRoute: OsrmRoute? = nil,
        startTimeZone: String? = nil, endTimeZone: String? = nil, fromTransitous: Bool = false
    ) {
        self.duration = duration
        self.startTime = startTime
        self.endTime = endTime
        self.legs = legs
        self.transfers = transfers
        self.startTimeZone = startTimeZone
        self.endTimeZone = endTimeZone
        self.fromTransitous = fromTransitous
        self.navigationRoute = navigationRoute
    }

    private enum CodingKeys: String, CodingKey { case duration, startTime, endTime, legs, transfers }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        duration = try values.decode(Double.self, forKey: .duration)
        startTime = try values.decode(String.self, forKey: .startTime)
        endTime = try values.decode(String.self, forKey: .endTime)
        legs = try values.decode([Leg].self, forKey: .legs)
        transfers = try values.decodeIfPresent(Int.self, forKey: .transfers) ?? 0
        navigationRoute = nil
    }

    public var distanceMeters: Double { legs.reduce(0) { $0 + ($1.distance ?? 0) } }
    public var walkingSeconds: Double { legs.filter { $0.mode == "WALK" }.reduce(0) { $0 + $1.duration } }
    public var bounds: Bounds? { Bounds.around(legs.flatMap(\.line)) }

    /// Transit route names in order, for example "201 › 3", or nil for a street route.
    public var transitSummary: String? {
        let names = legs.filter(\.isTransit).map(\.label)
        return names.isEmpty ? nil : names.joined(separator: " › ")
    }
}

struct PlanResponse: Decodable {
    var direct: [Journey]

    private enum CodingKeys: String, CodingKey { case direct }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        direct = try values.decodeIfPresent([Journey].self, forKey: .direct) ?? []
    }
}

/// When the trip should happen.
public enum TripTiming: Equatable, Sendable {
    case now
    case departAt(Date)
    case arriveBy(Date)
}

/// Roads a drive should keep off.
public enum RouteAvoid: String, CaseIterable, Sendable {
    case tolls, highways, ferries

    public var label: String {
        switch self {
        case .tolls: return "Avoid tolls"
        case .highways: return "Avoid highways"
        case .ferries: return "Avoid ferries"
        }
    }
}

/// The trip options the web app has: roads to avoid when driving, and step-free trips.
public struct TripOptions: Equatable, Sendable {
    public var avoid: Set<RouteAvoid>
    public var wheelchair: Bool

    public init(avoid: Set<RouteAvoid> = [], wheelchair: Bool = false) {
        self.avoid = avoid
        self.wheelchair = wheelchair
    }

    /// How many options differ from the defaults, for the Options button.
    public var count: Int { avoid.count + (wheelchair ? 1 : 0) }
}

private func streetLegMode(_ mode: TravelMode) -> String {
    switch mode {
    case .car: return "CAR"
    case .bike: return "BIKE"
    case .walk, .transit: return "WALK"
    }
}

/// A street route from the routing service as a journey the route list and map draw, one leg between each pair of
/// stops. Mirrors routeToJourney in src/valhalla.ts.
public func routeToJourney(_ route: OsrmRoute, stops: [TripStop], mode: TravelMode, timing: TripTiming, now: Date = Date()) -> Journey {
    let start: Date
    switch timing {
    case .now: start = now
    case .departAt(let time): start = time
    case .arriveBy(let time): start = time.addingTimeInterval(-route.duration)
    }
    var elapsed = 0.0
    var legs: [Leg] = []
    for (index, leg) in route.legs.enumerated() {
        var line: [LonLat] = []
        for step in leg.steps {
            for point in (try? Polyline.decode(step.geometry, precision: 6)) ?? [] where line.last != point {
                line.append(point)
            }
        }
        let legStart = start.addingTimeInterval(elapsed)
        elapsed += leg.duration
        let legEnd = start.addingTimeInterval(elapsed)
        let steps = leg.steps.filter { $0.maneuver.type != "arrive" }.map { step in
            TripStep(
                instruction: step.maneuver.instruction?.trimmingCharacters(in: CharacterSet(charactersIn: ".")) ??
                    stepInstruction(direction: nil, street: step.name),
                distance: step.distance,
                location: step.maneuver.lonLat
            )
        }
        legs.append(Leg(
            mode: streetLegMode(mode), duration: leg.duration, distance: leg.distance,
            startTime: formatInstant(legStart), endTime: formatInstant(legEnd),
            from: stops[min(index, stops.count - 1)], to: stops[min(index + 1, stops.count - 1)],
            points: line, steps: steps
        ))
    }
    return Journey(
        duration: route.duration, startTime: formatInstant(start), endTime: formatInstant(start.addingTimeInterval(route.duration)),
        legs: legs, navigationRoute: route
    )
}

/// Joins one journey per pair of stops into a single trip, anchored at the requested time.
public func joinSegments(_ segments: [Journey], timing: TripTiming) -> Journey? {
    guard let first = segments.first else { return nil }
    let total = segments.reduce(0) { $0 + $1.duration }
    let start: Date
    switch timing {
    case .now: start = parseInstant(first.startTime) ?? Date()
    case .departAt(let time): start = time
    case .arriveBy(let time): start = time.addingTimeInterval(-total)
    }
    var elapsed = 0.0
    var legs: [Leg] = []
    for segment in segments {
        let offset = start.addingTimeInterval(elapsed).timeIntervalSince(parseInstant(segment.startTime) ?? start)
        for var leg in segment.legs {
            if let begin = parseInstant(leg.startTime) { leg.startTime = formatInstant(begin.addingTimeInterval(offset)) }
            if let end = parseInstant(leg.endTime) { leg.endTime = formatInstant(end.addingTimeInterval(offset)) }
            legs.append(leg)
        }
        elapsed += segment.duration
    }
    return Journey(duration: total, startTime: formatInstant(start), endTime: formatInstant(start.addingTimeInterval(total)), legs: legs)
}
