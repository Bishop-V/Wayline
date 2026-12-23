import Foundation

/// A place to show on the map: a search result, a map label someone tapped, or a dropped pin.
public struct Place: Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var point: LonLat
    public var kind: String
    public var area: String?
    public var address: String?
    public var stopIds: [String]
    public var osmId: String?
    public var openingHours: String?
    public var wheelchair: String?
    public var phone: String?
    public var website: String?
    public var `operator`: String?
    public var network: String?
    public var cuisine: String?
    public var checkDate: String?
    public var practicalDetails: PracticalDetails?
    public var rating: Double?
    public var priceLevel: Int?
    public var foundWorldwide: Bool

    public init(
        id: String, name: String, point: LonLat, kind: String, area: String? = nil, address: String? = nil,
        stopIds: [String] = [], osmId: String? = nil, openingHours: String? = nil, wheelchair: String? = nil,
        phone: String? = nil, website: String? = nil, operator: String? = nil, network: String? = nil,
        cuisine: String? = nil, checkDate: String? = nil, practicalDetails: PracticalDetails? = nil,
        rating: Double? = nil, priceLevel: Int? = nil, foundWorldwide: Bool = false
    ) {
        self.id = id
        self.name = name
        self.point = point
        self.kind = kind
        self.area = area
        self.address = address
        self.stopIds = stopIds
        self.osmId = osmId
        self.openingHours = openingHours
        self.wheelchair = wheelchair
        self.phone = phone
        self.website = website
        self.operator = `operator`
        self.network = network
        self.cuisine = cuisine
        self.checkDate = checkDate
        self.practicalDetails = practicalDetails
        self.rating = rating
        self.priceLevel = priceLevel
        self.foundWorldwide = foundWorldwide
    }

    private static let transitKinds: Set<String> = [
        "station", "stop", "bus_stop", "bus_station", "tram_stop",
        "light_rail", "railway_station", "subway_entrance", "platform",
    ]

    public var isTransitStop: Bool { Place.transitKinds.contains(kind) || !stopIds.isEmpty }

    public var kindLabel: String {
        switch kind {
        case "cafe": return "Café"
        case "Coordinates", "address": return "Address"
        default:
            let words = kind.replacingOccurrences(of: "_", with: " ")
            return words.prefix(1).uppercased() + words.dropFirst()
        }
    }

    /// One line under the name: what it is and where.
    public var subtitle: String {
        [
            kind != "address" && kind != "Coordinates" ? kindLabel : nil,
            address,
            area != address ? area : nil,
        ].compactMap { $0 }.joined(separator: " · ")
    }

    public var isDroppedPin: Bool { id.hasPrefix("pin:") }

    public func mergeDetails(_ details: PlaceDetails) -> Place {
        var place = self
        place.osmId = osmId ?? details.osmId
        place.address = address ?? details.address
        place.openingHours = openingHours ?? details.openingHours
        place.wheelchair = wheelchair ?? details.wheelchair
        place.phone = phone ?? details.phone
        place.website = website ?? details.website
        place.operator = `operator` ?? details.operator
        place.network = network ?? details.network
        place.cuisine = cuisine ?? details.cuisine
        place.checkDate = checkDate ?? details.checkDate
        place.practicalDetails = practicalDetails ?? details.practicalDetails
        return place
    }

    public static func droppedPin(_ point: LonLat, address: String? = nil) -> Place {
        Place(
            id: "pin:" + point.toLatLonParam(),
            name: address ?? "Dropped pin",
            point: point,
            kind: "Coordinates",
            address: address == nil
                ? String(format: "%.5f, %.5f", locale: Locale(identifier: "en_US_POSIX"), point.lat, point.lon)
                : nil
        )
    }
}
