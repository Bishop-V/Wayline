import Foundation

/// Detailed OpenStreetMap metadata fetched on demand for a selected place.
public struct PlaceDetails: Equatable, Sendable {
    public var osmId: String?
    public var address: String?
    public var openingHours: String?
    public var wheelchair: String?
    public var phone: String?
    public var website: String?
    public var `operator`: String?
    public var network: String?
    public var cuisine: String?
    public var checkDate: String?
    public var practicalDetails: PracticalDetails?

    public init(
        osmId: String? = nil, address: String? = nil, openingHours: String? = nil, wheelchair: String? = nil,
        phone: String? = nil, website: String? = nil, operator: String? = nil, network: String? = nil,
        cuisine: String? = nil, checkDate: String? = nil, practicalDetails: PracticalDetails? = nil
    ) {
        self.osmId = osmId
        self.address = address
        self.openingHours = openingHours
        self.wheelchair = wheelchair
        self.phone = phone
        self.website = website
        self.operator = `operator`
        self.network = network
        self.cuisine = cuisine
        self.checkDate = checkDate
        self.practicalDetails = practicalDetails
    }
}

public struct OsmElement: Equatable, Sendable, Decodable {
    public var type: String
    public var id: Int64
    public var lat: Double?
    public var lon: Double?
    public var nodes: [Int64]
    public var tags: [String: String]

    private enum CodingKeys: String, CodingKey { case type, id, lat, lon, nodes, tags }

    public init(type: String, id: Int64, lat: Double? = nil, lon: Double? = nil, nodes: [Int64] = [], tags: [String: String] = [:]) {
        self.type = type
        self.id = id
        self.lat = lat
        self.lon = lon
        self.nodes = nodes
        self.tags = tags
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        type = try values.decodeIfPresent(String.self, forKey: .type) ?? ""
        id = try values.decodeIfPresent(Int64.self, forKey: .id) ?? 0
        lat = try values.decodeIfPresent(Double.self, forKey: .lat)
        lon = try values.decodeIfPresent(Double.self, forKey: .lon)
        nodes = try values.decodeIfPresent([Int64].self, forKey: .nodes) ?? []
        tags = try values.decodeIfPresent([String: String].self, forKey: .tags) ?? [:]
    }

    public var osmId: String? { !type.isEmpty && id > 0 ? "\(type)/\(id)" : nil }
}

struct OsmMapResponse: Decodable {
    var elements: [OsmElement]

    private enum CodingKeys: String, CodingKey { case elements }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        elements = try values.decodeIfPresent([OsmElement].self, forKey: .elements) ?? []
    }
}

/// Mirrors src/osm-details.ts placeFieldsFromTags without copying any third-party datasets.
public func placeDetailsFromTags(_ tags: [String: String], osmId: String? = nil) -> PlaceDetails {
    func tag(_ keys: String...) -> String? {
        for key in keys {
            if let value = tags[key]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty { return value }
        }
        return nil
    }
    func nonEmpty(_ text: String) -> String? { text.isEmpty ? nil : text }

    let streetLine = nonEmpty([tag("addr:housenumber"), tag("addr:street")].compactMap { $0 }.joined(separator: " "))
    let unit = tag("addr:unit").map { "Unit \($0)" }
    let streetAndUnit = nonEmpty([streetLine, unit].compactMap { $0 }.joined(separator: ", "))
    let address = nonEmpty([
        streetAndUnit,
        tag("addr:city"),
        tag("addr:province", "addr:state"),
        tag("addr:postcode"),
    ].compactMap { $0 }.joined(separator: ", "))

    return PlaceDetails(
        osmId: osmId,
        address: address,
        openingHours: tag("opening_hours"),
        wheelchair: tag("wheelchair"),
        phone: tag("contact:phone", "phone"),
        website: tag("contact:website", "website"),
        operator: tag("operator"),
        network: tag("network"),
        cuisine: tag("cuisine"),
        checkDate: tag("check_date", "survey:date"),
        practicalDetails: GoodToKnow.extractPracticalDetails(tags)
    )
}

/// Fetches rich place details (opening hours, accessibility, phone, website, Good to know facts)
/// from the OpenStreetMap v0.6 API in any city. Errors return nil because details are optional.
public final class OsmApi: @unchecked Sendable {
    private let base: URL
    private let session: URLSession
    private let userAgent: String

    public init(baseUrl: String = "https://api.openstreetmap.org", session: URLSession = .shared, userAgent: String) {
        base = directoryURL(baseUrl)!
        self.session = session
        self.userAgent = userAgent
    }

    public func fetchDetails(_ place: Place) async -> PlaceDetails? {
        if let explicit = OsmApi.parseOsmId(place.osmId) ?? OsmApi.parseOsmId(place.id),
           let details = await fetchById("\(explicit.type)/\(explicit.id)") {
            return details
        }
        if place.isDroppedPin { return nil }
        return await fetchFromBbox(place)
    }

    public func fetchById(_ osmId: String) async -> PlaceDetails? {
        guard let parsed = OsmApi.parseOsmId(osmId),
              let response: OsmMapResponse = await getJson(resolve(base, "api/0.6/\(parsed.type)/\(parsed.id).json"))
        else { return nil }
        guard let element = response.elements.first(where: { $0.type == parsed.type && $0.id == parsed.id }) ?? response.elements.first,
              !element.tags.isEmpty
        else { return nil }
        return placeDetailsFromTags(element.tags, osmId: element.osmId ?? "\(parsed.type)/\(parsed.id)")
    }

    public func fetchArrivalGuidance(destination: LonLat, includeParking: Bool) async -> ArrivalGuidance? {
        guard destination.lat.isFinite, destination.lon.isFinite else { return nil }
        let box = ArrivalGuidanceRules.boundingBox(destination: destination, includeParking: includeParking)
        let bbox = String(
            format: "%.6f,%.6f,%.6f,%.6f", locale: Locale(identifier: "en_US_POSIX"),
            box.west, box.south, box.east, box.north
        )
        guard let response: OsmMapResponse = await getJson(resolve(base, "api/0.6/map.json", [("bbox", bbox)])) else {
            return nil
        }
        return ArrivalGuidanceRules.extract(elements: response.elements, destination: destination, includeParking: includeParking)
    }

    private func fetchFromBbox(_ place: Place) async -> PlaceDetails? {
        let point = place.point
        guard point.lat.isFinite, point.lon.isFinite else { return nil }
        let meters = 45.0
        let latDelta = meters / OsmApi.metersPerDegree
        let cosLat = max(cos(point.lat * .pi / 180), 0.1)
        let lonDelta = meters / (OsmApi.metersPerDegree * cosLat)
        let bbox = String(
            format: "%.6f,%.6f,%.6f,%.6f", locale: Locale(identifier: "en_US_POSIX"),
            point.lon - lonDelta, point.lat - latDelta, point.lon + lonDelta, point.lat + latDelta
        )
        guard let response: OsmMapResponse = await getJson(resolve(base, "api/0.6/map.json", [("bbox", bbox)])),
              let matched = OsmApi.matchElement(place, response.elements)
        else { return nil }
        return placeDetailsFromTags(matched.tags, osmId: matched.osmId)
    }

    private func getJson<T: Decodable>(_ url: URL) async -> T? {
        var request = URLRequest(url: url)
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode)
        else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    static let metersPerDegree = 111_320.0
    private static let transitRailValues: Set<String> = ["station", "halt", "tram_stop", "platform", "subway_entrance"]
    private static let osmIdPattern = try! NSRegularExpression(pattern: "(?:^|:)(node|way|relation)/(\\d+)$")

    static func parseOsmId(_ raw: String?) -> (type: String, id: Int64)? {
        guard let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
              let match = osmIdPattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let typeRange = Range(match.range(at: 1), in: text),
              let idRange = Range(match.range(at: 2), in: text),
              let id = Int64(text[idRange])
        else { return nil }
        return (String(text[typeRange]), id)
    }

    /// Lower case without accents, with runs of anything but letters and digits as one space.
    static func normalizeName(_ raw: String?) -> String {
        guard let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "" }
        var result = ""
        var gap = false
        for scalar in raw.decomposedStringWithCanonicalMapping.unicodeScalars {
            let properties = scalar.properties
            switch properties.generalCategory {
            case .nonspacingMark, .spacingMark, .enclosingMark:
                continue
            default:
                break
            }
            if properties.isAlphabetic || properties.numericType != nil {
                if gap && !result.isEmpty { result += " " }
                gap = false
                result += String(scalar).lowercased()
            } else {
                gap = true
            }
        }
        return result
    }

    static func matchElement(_ place: Place, _ elements: [OsmElement]) -> OsmElement? {
        if elements.isEmpty { return nil }
        var nodePositions: [Int64: LonLat] = [:]
        for element in elements where element.type == "node" {
            if let lat = element.lat, let lon = element.lon { nodePositions[element.id] = LonLat(lon, lat) }
        }

        func positionOf(_ element: OsmElement) -> LonLat? {
            if let lat = element.lat, let lon = element.lon { return LonLat(lon, lat) }
            let points = element.nodes.compactMap { nodePositions[$0] }
            if points.isEmpty { return nil }
            let count = Double(points.count)
            return LonLat(points.reduce(0) { $0 + $1.lon } / count, points.reduce(0) { $0 + $1.lat } / count)
        }

        func metersFromPlace(_ position: LonLat?) -> Double {
            guard let position else { return 999 }
            let cosLat = max(cos(place.point.lat * .pi / 180), 0.1)
            let dx = (position.lon - place.point.lon) * metersPerDegree * cosLat
            let dy = (position.lat - place.point.lat) * metersPerDegree
            return hypot(dx, dy)
        }

        func isTransitElement(_ tags: [String: String]) -> Bool {
            tags["public_transport"] != nil
                || tags["highway"] == "bus_stop"
                || tags["railway"].map { transitRailValues.contains($0) } == true
                || tags["amenity"] == "bus_station"
        }

        func hasUsefulTags(_ tags: [String: String]) -> Bool {
            let keys = [
                "opening_hours", "wheelchair", "contact:phone", "phone", "contact:website", "website",
                "addr:street", "addr:housenumber",
            ]
            return keys.contains { tags[$0] != nil }
                || GoodToKnow.extractPracticalDetails(tags) != nil
                || ["amenity", "shop", "tourism", "leisure"].contains { tags[$0] != nil }
                || isTransitElement(tags)
        }

        struct Candidate {
            let element: OsmElement
            let distance: Double
            let names: [String]
        }

        let targetName = normalizeName(place.name)
        let candidates: [Candidate] = elements.compactMap { element in
            if element.tags.isEmpty { return nil }
            let distance = metersFromPlace(positionOf(element))
            if distance > 55 { return nil }
            let names = [element.tags["name"], element.tags["official_name"], element.tags["short_name"], element.tags["brand"]]
                .compactMap { $0 }
                .map { normalizeName($0) }
                .filter { !$0.isEmpty }
            return Candidate(element: element, distance: distance, names: names)
        }

        func nearest(_ matches: (Candidate) -> Bool) -> OsmElement? {
            candidates.filter(matches).min { $0.distance < $1.distance }?.element
        }

        if !targetName.isEmpty, let match = nearest({ $0.names.contains(targetName) }) { return match }
        if place.isTransitStop, let match = nearest({ $0.distance <= 35 && isTransitElement($0.element.tags) }) { return match }
        if !targetName.isEmpty, let match = nearest({ candidate in
            candidate.distance <= 35 && candidate.names.contains { $0.contains(targetName) || targetName.contains($0) }
        }) {
            return match
        }
        return nearest { $0.distance <= 35 && !$0.names.isEmpty && hasUsefulTags($0.element.tags) }
    }
}
