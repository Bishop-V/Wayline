import Foundation

// Transit trips and departure boards as the Wayline server's transit module answers them
// (server/crates/wayline-transit). Keep in step with Transit.kt in android/core.

/// A line's own colours, with text the server checked is readable on them.
public struct LineColors: Equatable, Sendable, Decodable {
    public var background: String
    public var text: String
}

/// Where a departure leaves from, such as "Platform 3", and where it was timetabled when that changed.
public struct DeparturePlatform: Equatable, Sendable, Decodable {
    public var label: String
    public var changedFrom: String?

    private enum CodingKeys: String, CodingKey {
        case label
        case changedFrom = "changed_from"
    }
}

/// One upcoming departure on a station's board.
public struct Departure: Equatable, Sendable, Decodable {
    public var departure: String
    public var mode: String
    public var lineName: String
    public var headsign: String
    public var stopName: String
    public var scheduledDeparture: String?
    public var timeZone: String?
    public var realTime: Bool
    public var cancelled: Bool
    public var tripCancelled: Bool
    public var platform: DeparturePlatform?
    public var colors: LineColors?

    public var isCancelled: Bool { cancelled || tripCancelled }

    /// The time to show: when it leaves, or when a cancelled one was due to.
    public var time: String { isCancelled ? scheduledDeparture ?? departure : departure }

    private enum CodingKeys: String, CodingKey {
        case departure, mode, headsign, cancelled, platform, colors
        case lineName = "line_name"
        case stopName = "stop_name"
        case scheduledDeparture = "scheduled_departure"
        case timeZone = "time_zone"
        case realTime = "real_time"
        case tripCancelled = "trip_cancelled"
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        departure = try values.decode(String.self, forKey: .departure)
        mode = try values.decodeIfPresent(String.self, forKey: .mode) ?? ""
        lineName = try values.decodeIfPresent(String.self, forKey: .lineName) ?? ""
        headsign = try values.decodeIfPresent(String.self, forKey: .headsign) ?? ""
        stopName = try values.decodeIfPresent(String.self, forKey: .stopName) ?? ""
        scheduledDeparture = try values.decodeIfPresent(String.self, forKey: .scheduledDeparture)
        timeZone = try values.decodeIfPresent(String.self, forKey: .timeZone)
        realTime = try values.decodeIfPresent(Bool.self, forKey: .realTime) ?? false
        cancelled = try values.decodeIfPresent(Bool.self, forKey: .cancelled) ?? false
        tripCancelled = try values.decodeIfPresent(Bool.self, forKey: .tripCancelled) ?? false
        platform = try values.decodeIfPresent(DeparturePlatform.self, forKey: .platform)
        colors = try values.decodeIfPresent(LineColors.self, forKey: .colors)
    }
}

struct DeparturesResponse: Decodable {
    var departures: [Departure]
}

struct TripStopDto: Decodable {
    var name: String
    var location: [Double]
    var track: String?
    var time_zone: String?

    func toStop() -> TripStop? {
        guard location.count == 2 else { return nil }
        return TripStop(name: name, point: LonLat(location[0], location[1]), track: track, timeZone: time_zone)
    }
}

struct TripStepDto: Decodable {
    var direction: String
    var street_name: String?
    var distance_m: Double
    var location: [Double]?

    func toStep() -> TripStep {
        TripStep(
            instruction: stepInstruction(
                direction: direction.uppercased().replacingOccurrences(of: "-", with: "_"), street: street_name
            ),
            distance: distance_m,
            location: location.flatMap { $0.count == 2 ? LonLat($0[0], $0[1]) : nil }
        )
    }
}

struct TripLegDto: Decodable {
    var mode: String
    var duration_s: Double
    var distance_m: Double?
    var start_time: String
    var end_time: String
    var from: TripStopDto
    var to: TripStopDto
    var line_name: String?
    var headsign: String?
    var agency_name: String?
    var colors: LineColors?
    var shape: String
    var steps: [TripStepDto]?
    var intermediate_stops: [TripStopDto]?

    func toLeg() -> Leg? {
        guard let from = from.toStop(), let to = to.toStop() else { return nil }
        return Leg(
            mode: mode, duration: duration_s, distance: distance_m, startTime: start_time, endTime: end_time,
            from: from, to: to, lineName: line_name, headsign: headsign, agencyName: agency_name, routeColor: colors?.background,
            shape: EncodedLine(points: shape), steps: (steps ?? []).map { $0.toStep() }, stopCount: (intermediate_stops ?? []).count + 1
        )
    }
}

struct TripDto: Decodable {
    var duration_s: Double
    var start_time: String
    var end_time: String
    var start_time_zone: String?
    var end_time_zone: String?
    var transfers: Int
    var legs: [TripLegDto]
}

struct TripsResponse: Decodable {
    var answered_by: String
    var trips: [TripDto]

    func toJourneys() -> [Journey] {
        trips.map { trip in
            Journey(
                duration: trip.duration_s, startTime: trip.start_time, endTime: trip.end_time,
                legs: trip.legs.compactMap { $0.toLeg() }, transfers: trip.transfers,
                startTimeZone: trip.start_time_zone, endTimeZone: trip.end_time_zone,
                fromTransitous: answered_by == "transitous"
            )
        }
    }
}

struct ProblemDto: Decodable {
    var detail: String?
}

/// How many stops the server answers on one board.
let maxBoardStops = 24

/// The kind of service a board around a position is for, so neighbouring stops of another kind don't join it. Stops
/// known by id show every kind that serves them.
func boardKind(_ place: Place) -> String? {
    switch place.kind {
    case "tram_stop", "light_rail": return "light-rail"
    case "bus_stop", "bus_station": return "bus"
    default: return nil
    }
}
