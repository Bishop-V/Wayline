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

    private enum CodingKeys: String, CodingKey { case name, lat, lon }

    init(name: String, lat: Double, lon: Double) {
        self.name = name
        self.lat = lat
        self.lon = lon
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        name = try values.decodeIfPresent(String.self, forKey: .name) ?? ""
        lat = try values.decode(Double.self, forKey: .lat)
        lon = try values.decode(Double.self, forKey: .lon)
    }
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

    public static let streetModes: Set<String> = ["WALK", "BIKE", "CAR", "BIKE_RENTAL", "CAR_PARKING", "FLEX", "RENTAL", "ODM"]

    public var isTransit: Bool { !Leg.streetModes.contains(mode) }

    /// The leg's shape on the map, or no points when the server sent a broken one.
    public var line: [LonLat] { (try? Polyline.decode(legGeometry)) ?? [] }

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

    init(
        duration: Double, startTime: String, endTime: String, legs: [Leg], transfers: Int,
        startTimeZone: String?, endTimeZone: String?, fromTransitous: Bool
    ) {
        self.duration = duration
        self.startTime = startTime
        self.endTime = endTime
        self.legs = legs
        self.transfers = transfers
        self.startTimeZone = startTimeZone
        self.endTimeZone = endTimeZone
        self.fromTransitous = fromTransitous
    }

    private enum CodingKeys: String, CodingKey { case duration, startTime, endTime, legs, transfers }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        duration = try values.decode(Double.self, forKey: .duration)
        startTime = try values.decode(String.self, forKey: .startTime)
        endTime = try values.decode(String.self, forKey: .endTime)
        legs = try values.decode([Leg].self, forKey: .legs)
        transfers = try values.decodeIfPresent(Int.self, forKey: .transfers) ?? 0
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
