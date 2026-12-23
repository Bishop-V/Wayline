import Foundation

/// A freely licensed photo of a place, with the credit to show beside it.
public struct PlacePhoto: Equatable, Sendable, Decodable, Identifiable {
    public var url: String
    public var page: String
    public var author: String?
    public var license: String
    public var licenseUrl: String?

    public var id: String { url }

    /// "Jane Doe · CC BY-SA 4.0", as the web app credits a photo.
    public var credit: String { [author, license].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " · ") }

    public init(url: String, page: String, author: String? = nil, license: String, licenseUrl: String? = nil) {
        self.url = url
        self.page = page
        self.author = author
        self.license = license
        self.licenseUrl = licenseUrl
    }

    private enum CodingKeys: String, CodingKey { case url, page, author, license, licenseUrl = "license_url" }
}

struct PlacePhotosResponse: Decodable {
    var photos: [PlacePhoto]
}

/// One review of a place from Mangrove, the open review service.
public struct PlaceReview: Equatable, Sendable, Decodable, Identifiable {
    public var signature: String
    public var nickname: String?
    /// Out of 100, as Mangrove keeps it.
    public var rating: Int?
    public var opinion: String?
    public var issued: String?
    public var license: String
    public var url: String

    public var id: String { signature }

    /// The rating in whole stars, 1 to 5.
    public var stars: Int? { rating.map { min(5, max(1, Int((Double($0) / 20).rounded()))) } }
}

public struct RatingSummary: Equatable, Sendable, Decodable {
    public var average: Double?
    public var count: Int

    public init(average: Double? = nil, count: Int = 0) {
        self.average = average
        self.count = count
    }
}

public struct PlaceReviews: Equatable, Sendable, Decodable {
    public var reviews: [PlaceReview]
    public var summary: RatingSummary

    public init(reviews: [PlaceReview] = [], summary: RatingSummary = RatingSummary(average: nil, count: 0)) {
        self.reviews = reviews
        self.summary = summary
    }
}

/// The server's id for a place from OpenStreetMap, such as `osm:node:123`, or nil when the place has none.
public func serverPlaceId(_ place: Place) -> String? {
    if place.id.hasPrefix("osm:") { return place.id }
    guard let osm = place.osmId else { return nil }
    let parts = osm.split(separator: "/")
    guard parts.count == 2, ["node", "way", "relation"].contains(String(parts[0])), Int(parts[1]) != nil else { return nil }
    return "osm:\(parts[0]):\(parts[1])"
}

/// Kinds of transit service, in the order a station page groups its departures. Mirrors src/transit-lines.ts.
public enum ServiceKind: String, CaseIterable, Sendable {
    case rail, metro, lightRail, bus, ferry, cable, air, other

    public var group: String {
        switch self {
        case .rail: return "Trains"
        case .metro: return "Metro and subway"
        case .lightRail: return "Light rail and trams"
        case .bus: return "Buses"
        case .ferry: return "Ferries"
        case .cable: return "Cable cars and funiculars"
        case .air: return "Flights"
        case .other: return "Other services"
        }
    }

    public static func of(mode: String) -> ServiceKind {
        switch mode {
        case "RAIL", "HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "REGIONAL_FAST_RAIL", "REGIONAL_RAIL", "SUBURBAN": return .rail
        case "SUBWAY", "METRO": return .metro
        case "TRAM": return .lightRail
        case "BUS", "COACH": return .bus
        case "FERRY": return .ferry
        case "FUNICULAR", "AERIAL_LIFT", "AREAL_LIFT", "CABLE_CAR": return .cable
        case "AIRPLANE": return .air
        default: return .other
        }
    }
}

/// Departures grouped by kind of service, keeping each group's time order.
public func departureGroups(_ departures: [Departure]) -> [(kind: ServiceKind, departures: [Departure])] {
    ServiceKind.allCases.compactMap { kind in
        let rows = departures.filter { ServiceKind.of(mode: $0.mode) == kind }
        return rows.isEmpty ? nil : (kind, rows)
    }
}

/// The address to view or edit the place on OpenStreetMap, and to report a problem with the map there.
public func osmLinks(_ place: Place) -> (view: String, report: String) {
    let map = "map=17/\(place.point.lat)/\(place.point.lon)"
    let view = place.osmId.map { "https://www.openstreetmap.org/\($0)" } ?? "https://www.openstreetmap.org/#\(map)"
    return (view, "https://www.openstreetmap.org/note/new#\(map)")
}
