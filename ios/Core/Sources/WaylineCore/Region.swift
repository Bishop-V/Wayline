import Foundation

/// A capability that a deployment provides only in some areas, as in the web app's config/region.json.
public enum Service: String, Codable, Sendable {
    case search
    case routing
    case transit
}

public struct CoverageArea: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var bounds: [Double]
    public var services: [Service]

    public init(id: String, name: String, bounds: [Double], services: [Service]) {
        self.id = id
        self.name = name
        self.bounds = bounds
        self.services = services
    }

    public var box: Bounds { Bounds.of(bounds) }
}

public struct FixedTimeZone: Codable, Equatable, Sendable {
    public var from: String
    public var id: String
}

/// The parts of config/region.json the app reads. The build copies that file into the app.
public struct RegionConfig: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var administrativeArea: String?
    public var area: String?
    public var timeZone: String
    public var fixedTimeZone: FixedTimeZone?
    public var center: [Double]
    public var mapBounds: [Double]
    public var minZoom: Double
    public var maxZoom: Double
    public var coverage: [CoverageArea]
    public var archive: String

    public init(
        id: String, name: String, administrativeArea: String? = nil, area: String? = nil, timeZone: String,
        fixedTimeZone: FixedTimeZone? = nil, center: [Double], mapBounds: [Double], minZoom: Double, maxZoom: Double,
        coverage: [CoverageArea], archive: String
    ) {
        self.id = id
        self.name = name
        self.administrativeArea = administrativeArea
        self.area = area
        self.timeZone = timeZone
        self.fixedTimeZone = fixedTimeZone
        self.center = center
        self.mapBounds = mapBounds
        self.minZoom = minZoom
        self.maxZoom = maxZoom
        self.coverage = coverage
        self.archive = archive
    }
}

public struct Region: Sendable {
    public let config: RegionConfig

    public init(_ config: RegionConfig) {
        self.config = config
        mapBounds = Bounds.of(config.mapBounds)
    }

    public var name: String { config.name }
    public var center: LonLat { LonLat(config.center[0], config.center[1]) }

    /// Where the basemap draws.
    public let mapBounds: Bounds

    public func onMap(_ point: LonLat) -> Bool { mapBounds.contains(point) }

    /// The coverage area that provides a service at the point, if any.
    public func coverageAt(_ point: LonLat, _ service: Service) -> CoverageArea? {
        config.coverage.first { $0.services.contains(service) && $0.box.contains(point) }
    }

    /// The names of the areas that provide a service, for messages such as "within Calgary and Edmonton".
    public func coverageNames(_ service: Service) -> String {
        let names = config.coverage.filter { $0.services.contains(service) }.map(\.name)
        switch names.count {
        case 0: return ""
        case 1: return names[0]
        case 2: return names[0] + " and " + names[1]
        default: return names.dropLast().joined(separator: ", ") + ", and " + names[names.count - 1]
        }
    }

    /// The time zone for clock times shown in this region at an instant.
    public func zoneAt(_ instant: Date) -> TimeZone {
        if let fixed = config.fixedTimeZone, let from = parseInstant(fixed.from), instant >= from,
           let zone = TimeZone(identifier: fixed.id) {
            return zone
        }
        return TimeZone(identifier: config.timeZone) ?? .current
    }

    /// A named zone's clock at a moment, or the region's own for its zone, an unknown one or none.
    public func zoneAt(_ instant: Date, timeZone: String?) -> TimeZone {
        guard let timeZone, timeZone != config.timeZone, let zone = TimeZone(identifier: timeZone) else { return zoneAt(instant) }
        return zone
    }

    public static func parse(_ data: Data) throws -> Region {
        Region(try JSONDecoder().decode(RegionConfig.self, from: data))
    }
}
