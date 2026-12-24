import Foundation

/// What the layers button is set to: one map type, and any of the map details.
public struct MapLayerState: Equatable, Sendable {
    public var type: String
    public var details: Set<String>

    public init(type: String = "default", details: Set<String> = []) {
        self.type = type
        self.details = details
    }

    public func choose(_ type: String) -> MapLayerState { MapLayerState(type: type, details: details) }

    public func toggle(_ detail: String) -> MapLayerState {
        MapLayerState(type: type, details: details.symmetricDifference([detail]))
    }

    /// The form `LayerCatalog.read` understands, to keep on the device.
    public var saved: String { ([type] + details.sorted()).joined(separator: " ") }
}

/// One choice in the layers sheet, with the layers of the map style that it shows.
public struct LayerChoice: Equatable, Sendable, Decodable, Identifiable {
    public var id: String
    public var label: String
    public var credit: String?
    public var creditUrl: String?
    public var layers: [String]

    /// Layers of someone else's data come from their servers. The others are part of Wayline's own map.
    public var needsInternet: Bool { credit != nil }
}

/// One step of an air quality scale. The last one has no `max`.
public struct AqiBand: Equatable, Sendable, Decodable {
    public var max: Int?
    public var label: String
    public var color: String
}

/// Where the European air quality scale is used: runs of cells along each row, from the west and from the south.
public struct ScaleCells: Equatable, Sendable, Decodable {
    public var west: Double
    public var south: Double
    public var step: Double
    public var rows: [[Int]]

    public func contains(_ point: LonLat) -> Bool {
        let row = Int(((point.lat - south) / step).rounded(.down))
        guard rows.indices.contains(row) else { return false }
        let column = Int(((point.lon - west) / step).rounded(.down))
        return rows[row].filter { $0 <= column }.count % 2 == 1
    }
}

public struct AirQualityScales: Equatable, Sendable, Decodable {
    public var scales: [String: [AqiBand]]
    public var europe: ScaleCells
}

/// A reading to draw on the map.
public struct AirReading: Equatable, Sendable {
    public var point: LonLat
    public var aqi: Int
    public var color: String
}

/// The readings for a map view, and how wide each one's glow is, in points.
public struct AirMap: Equatable, Sendable {
    public var readings: [AirReading]
    public var radius: Double

    public init(readings: [AirReading] = [], radius: Double = 0) {
        self.readings = readings
        self.radius = radius
    }
}

/// Where to read the air quality for a map view, and how wide each reading's glow is, in points.
public struct AirGrid: Equatable, Sendable {
    public var points: [LonLat]
    public var radius: Double
}

/// The choices behind the layers button. The list, its credits and the hidden layers in the map styles all come from
/// the web app's menu (scripts/native-style.mjs writes layers.json next to the styles).
public struct LayerCatalog: Equatable, Sendable, Decodable {
    public static let satellite = "satellite"
    public static let airQualityId = "airQuality"
    public static let streetPhotos = "streetPhotos"
    public static let airSource = "wayline-layer-air"
    public static let photoPoints = "wayline-layer-street-photos-points"
    public static let photoLines = "wayline-layer-street-photos-lines"

    public var types: [LayerChoice]
    public var details: [LayerChoice]
    public var shapes: [String]
    /// The style layers with names on the map, which turn white over satellite pictures.
    public var names: [String]
    public var streetPhotoViewer: String?
    public var airQuality: AirQualityScales

    public static func parse(_ data: Data) throws -> LayerCatalog { try JSONDecoder().decode(LayerCatalog.self, from: data) }

    /// The saved choices that still exist.
    public func read(_ saved: String?) -> MapLayerState {
        let words = Set((saved ?? "").split(separator: " ").map(String.init))
        return MapLayerState(
            type: types.first { words.contains($0.id) }?.id ?? "default",
            details: words.intersection(details.map(\.id))
        )
    }

    /// What can be drawn right now: without a connection, only what the downloaded map itself holds.
    public func usable(_ state: MapLayerState, online: Bool) -> MapLayerState {
        if online { return state }
        return MapLayerState(details: state.details.intersection(details.filter { !$0.needsInternet }.map(\.id)))
    }

    /// The choices that are on, in the menu's order.
    public func shown(_ state: MapLayerState) -> [LayerChoice] {
        types.filter { $0.id == state.type } + details.filter { state.details.contains($0.id) }
    }

    /// Whether each style layer that the menu decides about shows. Satellite pictures replace the map's own shapes.
    public func visibility(_ state: MapLayerState) -> [String: Bool] {
        let on = Set(shown(state).flatMap(\.layers))
        var visible: [String: Bool] = [:]
        for shape in shapes { visible[shape] = state.type != Self.satellite }
        for layer in (types + details).flatMap(\.layers) { visible[layer] = on.contains(layer) }
        return visible
    }

    /// The page of a street photo tapped on the map.
    public func streetPhotoLink(_ id: String) -> String? {
        guard let viewer = streetPhotoViewer, id.range(of: "^[A-Za-z0-9_-]{8,64}$", options: .regularExpression) != nil else { return nil }
        return String(viewer.prefix { $0 != "#" }) + "#focus=pic&pic=" + id
    }

    /// European in Europe and US elsewhere, as on the web.
    public func aqiScale(_ point: LonLat) -> String { airQuality.europe.contains(point) ? "european" : "us" }

    public func aqiBand(_ aqi: Int, scale: String) -> AqiBand? {
        airQuality.scales[scale]?.first { band in band.max.map { aqi <= $0 } ?? true }
    }

    /// A scale's steps with the numbers they cover, such as "Fair (21–40)", and their colours.
    public func legend(_ scale: String) -> [(label: String, color: String)] {
        var from = 0
        return (airQuality.scales[scale] ?? []).map { band in
            let range = band.max.map { "\(from)–\($0)" } ?? "\(from)+"
            from = (band.max ?? 0) + 1
            return ("\(band.label) (\(range))", band.color)
        }
    }

    public func readings(_ points: [LonLat], indexes: [AirIndexes]) -> [AirReading] {
        zip(points, indexes).compactMap { point, index in
            let scale = aqiScale(point)
            guard let aqi = scale == "european" ? index.european_aqi : index.us_aqi, let band = aqiBand(aqi, scale: scale) else { return nil }
            return AirReading(point: point, aqi: aqi, color: band.color)
        }
    }

    /// Air quality is modelled over areas this wide or wider, so readings closer together would only repeat one number.
    private static let airCellKm = 25.0

    /// One reading for every 180 points of a `width` by `height` map view, and fewer up close. Mirrors src/map-layers.ts.
    public static func airGrid(_ view: Bounds, width: Double, height: Double) -> AirGrid {
        let kmPerDegree = 111.32
        let across = (view.east - view.west) * kmPerDegree * cos((view.south + view.north) / 2 * .pi / 180) / airCellKm
        let down = (view.north - view.south) * kmPerDegree / airCellKm
        func count(_ size: Double, _ most: Int, _ cells: Double) -> Int {
            max(1, min(max(2, min(most, Int((size / 180).rounded()))), Int(cells.rounded())))
        }
        let columns = count(width, 7, across), rows = count(height, 6, down)
        var points: [LonLat] = []
        for row in 0..<rows {
            for column in 0..<columns {
                let lon = view.west + (view.east - view.west) * (Double(column) + 0.5) / Double(columns)
                let lat = view.south + (view.north - view.south) * (Double(row) + 0.5) / Double(rows)
                points.append(LonLat((lon + 540).truncatingRemainder(dividingBy: 360) - 180, min(85, max(-85, lat))))
            }
        }
        return AirGrid(points: points, radius: min(width / Double(columns), height / Double(rows)) * 0.6)
    }
}
