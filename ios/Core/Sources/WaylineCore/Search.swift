import Foundation

// Shared search models: on-device recent searches, result filters, and "Search this area" threshold.
// Mirrored from android/core/src/main/kotlin/io/github/bishop_v/wayline/core/Search.kt. Ranking always comes from the server.

/// A search query or picked place kept on-device only. Never sent to the server.
public struct RecentSearch: Equatable, Identifiable, Sendable, Codable {
    public var id: String
    public var query: String
    public var subtitle: String?
    public var placeId: String?
    public var lat: Double?
    public var lon: Double?
    public var kind: String?
    public var timestampMs: Int64

    public init(
        id: String,
        query: String,
        subtitle: String? = nil,
        placeId: String? = nil,
        lat: Double? = nil,
        lon: Double? = nil,
        kind: String? = nil,
        timestampMs: Int64 = 0
    ) {
        self.id = id
        self.query = query
        self.subtitle = subtitle
        self.placeId = placeId
        self.lat = lat
        self.lon = lon
        self.kind = kind
        self.timestampMs = timestampMs
    }
}

public enum RecentSearches {
    public static let maxItems = 12

    public static func add(_ existing: [RecentSearch], item: RecentSearch) -> [RecentSearch] {
        let trimmed = item.query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return existing }
        let normalized = trimmed.lowercased()
        var cleaned = item
        cleaned.query = trimmed
        let filtered = existing.filter { current in
            if let placeId = cleaned.placeId, current.placeId == placeId { return false }
            if cleaned.placeId == nil, current.placeId == nil,
               current.query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == normalized {
                return false
            }
            return true
        }
        return Array(([cleaned] + filtered).prefix(maxItems))
    }

    public static func remove(_ existing: [RecentSearch], id: String) -> [RecentSearch] {
        existing.filter { $0.id != id }
    }

    public static func clear() -> [RecentSearch] { [] }

    public static func encode(_ items: [RecentSearch]) -> String {
        guard let data = try? JSONEncoder().encode(items),
              let text = String(data: data, encoding: .utf8)
        else { return "[]" }
        return text
    }

    public static func decode(_ raw: String?) -> [RecentSearch] {
        guard let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let data = raw.data(using: .utf8),
              let items = try? JSONDecoder().decode([RecentSearch].self, from: data)
        else { return [] }
        return Array(items.prefix(maxItems))
    }
}

/// Filters applied on top of server-ranked search results without re-ranking them.
public struct SearchFilter: Equatable, Sendable {
    public var openNow: Bool
    public var minRating: Double?
    public var maxPrice: Int?
    public var category: String?

    public static let ratingOptions: [Double] = [3.0, 4.0, 4.5]
    public static let priceOptions: [Int] = [1, 2, 3, 4]

    public init(openNow: Bool = false, minRating: Double? = nil, maxPrice: Int? = nil, category: String? = nil) {
        self.openNow = openNow
        self.minRating = minRating
        self.maxPrice = maxPrice
        self.category = category
    }

    public var isEmpty: Bool {
        !openNow && minRating == nil && maxPrice == nil && category == nil
    }

    public var activeCount: Int {
        (openNow ? 1 : 0) + (minRating != nil ? 1 : 0) + (maxPrice != nil ? 1 : 0) + (category != nil ? 1 : 0)
    }

    public func clear() -> SearchFilter { SearchFilter() }

    /// Keeps matching places in the exact order returned by the server.
    public func apply(
        _ places: [Place],
        now: Date = Date(),
        zoneFor: (LonLat) -> TimeZone? = { _ in nil }
    ) -> [Place] {
        guard !isEmpty else { return places }
        return places.filter { place in
            if openNow {
                guard let hours = place.openingHours else { return false }
                let evaluated = PlaceHours.evaluate(hours, now: now, zone: zoneFor(place.point))
                if evaluated?.open != true { return false }
            }
            if let minRating {
                guard let rating = place.rating, rating >= minRating else { return false }
            }
            if let maxPrice {
                guard let price = place.priceLevel, price <= maxPrice else { return false }
            }
            if let category {
                if place.kind.caseInsensitiveCompare(category) != .orderedSame { return false }
            }
            return true
        }
    }

    public static func availablePrices(_ places: [Place]) -> [Int] {
        Array(Set(places.compactMap(\.priceLevel).filter { (1...4).contains($0) })).sorted()
    }

    public static func hasRatings(_ places: [Place]) -> Bool {
        places.contains { $0.rating != nil }
    }

    public static func availableCategories(_ places: [Place]) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for place in places {
            let kind = place.kind
            if !kind.isEmpty && kind != "address" && kind != "Coordinates" && kind != "place" {
                if seen.insert(kind).inserted {
                    result.append(kind)
                    if result.count >= 8 { break }
                }
            }
        }
        return result
    }
}

/// Decides when to show the "Search this area" button after the map moves from the last searched view.
public enum SearchAreaPrompt {
    public static let minMoveMeters: Double = 350
    public static let defaultMoveMeters: Double = 500
    public static let minZoomDelta: Double = 1.5

    public static func shouldShow(
        searchCenter: LonLat?,
        currentCenter: LonLat,
        searchZoom: Double? = nil,
        currentZoom: Double? = nil
    ) -> Bool {
        guard let searchCenter else { return false }
        if let searchZoom, let currentZoom, abs(currentZoom - searchZoom) >= minZoomDelta {
            return true
        }
        let threshold: Double
        if let currentZoom {
            threshold = max(minMoveMeters, 2_000.0 * pow(2.0, 13.0 - currentZoom))
        } else {
            threshold = defaultMoveMeters
        }
        return approximateMeters(searchCenter, currentCenter) >= threshold
    }
}
