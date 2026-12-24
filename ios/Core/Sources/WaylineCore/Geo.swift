import Foundation

/// A position in degrees. Longitude comes first, as in GeoJSON and the web app.
public struct LonLat: Equatable, Hashable, Sendable {
    public var lon: Double
    public var lat: Double

    public init(_ lon: Double, _ lat: Double) {
        self.lon = lon
        self.lat = lat
    }

    /// "lat,lon" with six decimals, the form MOTIS expects.
    public func toLatLonParam() -> String {
        String(format: "%.6f,%.6f", locale: Locale(identifier: "en_US_POSIX"), lat, lon)
    }
}

/// West, south, east, north in degrees.
public struct Bounds: Equatable, Sendable {
    public var west: Double
    public var south: Double
    public var east: Double
    public var north: Double

    public init(west: Double, south: Double, east: Double, north: Double) {
        self.west = west
        self.south = south
        self.east = east
        self.north = north
    }

    public func contains(_ point: LonLat) -> Bool {
        let inLon = west <= east
            ? (west...east).contains(point.lon)
            : (point.lon >= west || point.lon <= east)
        return inLon && (south...north).contains(point.lat)
    }

    public var center: LonLat {
        let lon: Double
        if west <= east {
            lon = (west + east) / 2.0
        } else {
            let raw = (west + (east + 360.0)) / 2.0
            lon = raw > 180.0 ? raw - 360.0 : raw
        }
        return LonLat(lon, (south + north) / 2.0)
    }

    public static func of(_ values: [Double]) -> Bounds {
        precondition(values.count == 4, "Bounds need west, south, east and north")
        return Bounds(west: values[0], south: values[1], east: values[2], north: values[3])
    }

    /// The smallest box around the points, or nil when there are none.
    public static func around<S: Sequence>(_ points: S) -> Bounds? where S.Element == LonLat {
        var bounds: Bounds?
        for point in points {
            if let box = bounds {
                bounds = Bounds(
                    west: min(box.west, point.lon), south: min(box.south, point.lat),
                    east: max(box.east, point.lon), north: max(box.north, point.lat)
                )
            } else {
                bounds = Bounds(west: point.lon, south: point.lat, east: point.lon, north: point.lat)
            }
        }
        return bounds
    }
}

/// Approximate ground distance in metres, good enough for short distances like "is this address nearby".
public func approximateMeters(_ a: LonLat, _ b: LonLat) -> Double {
    111_195.0 * hypot((b.lon - a.lon) * cos(a.lat * .pi / 180), b.lat - a.lat)
}
