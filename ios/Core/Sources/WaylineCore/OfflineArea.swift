import Foundation

public struct OfflineArea: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public var name: String
    public let west: Double
    public let south: Double
    public let east: Double
    public let north: Double
    public let archiveFile: String
    public let placesFile: String
    public let sizeBytes: Int64
    public let tileCount: Int
    public let placeCount: Int
    public let createdAtEpochMs: Int64
    public let maxZoom: Int

    public init(
        id: String,
        name: String,
        west: Double,
        south: Double,
        east: Double,
        north: Double,
        archiveFile: String,
        placesFile: String,
        sizeBytes: Int64,
        tileCount: Int,
        placeCount: Int,
        createdAtEpochMs: Int64,
        maxZoom: Int
    ) {
        self.id = id
        self.name = name
        self.west = west
        self.south = south
        self.east = east
        self.north = north
        self.archiveFile = archiveFile
        self.placesFile = placesFile
        self.sizeBytes = sizeBytes
        self.tileCount = tileCount
        self.placeCount = placeCount
        self.createdAtEpochMs = createdAtEpochMs
        self.maxZoom = maxZoom
    }

    public var bounds: Bounds {
        Bounds(west: west, south: south, east: east, north: north)
    }
}

public struct OfflinePlaceRecord: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let lon: Double
    public let lat: Double
    public let kind: String

    public init(id: String, name: String, lon: Double, lat: Double, kind: String) {
        self.id = id
        self.name = name
        self.lon = lon
        self.lat = lat
        self.kind = kind
    }

    public func toPlace() -> Place {
        Place(id: id, name: name, point: LonLat(lon, lat), kind: kind)
    }

    public static func fromPlace(_ place: Place) -> OfflinePlaceRecord {
        OfflinePlaceRecord(id: place.id, name: place.name, lon: place.point.lon, lat: place.point.lat, kind: place.kind)
    }
}

/// The files of the map's fonts and icons that a downloaded area draws with, as paths on the server.
public enum OfflineMapAssets {
    static let font = "Noto Sans Regular"
    static let devanagariFont = "Noto Sans Devanagari Regular v1"

    /// Digits, Latin letters and punctuation, which any map needs.
    private static let always: Set<Int> = [0x0, 0x100, 0x2000]

    /// The files for names written with these blocks of 256 code points.
    public static func paths(glyphRanges: Set<Int>, devanagari: Bool) -> [String] {
        let icons = ["light", "dark"].flatMap { theme in
            ["", "@2x"].flatMap { scale in ["json", "png"].map { "maps/sprites/\(theme)\(scale).\($0)" } }
        }
        let fonts = devanagari ? [font, devanagariFont] : [font]
        let ranges = always.union(glyphRanges).sorted()
        return icons + fonts.flatMap { font in ranges.map { "maps/fonts/\(font)/\($0)-\($0 + 255).pbf" } }
    }
}

public enum OfflineAreaStore {
    public static func encodeAreas(_ areas: [OfflineArea]) -> String {
        guard let data = try? JSONEncoder().encode(areas),
              let text = String(data: data, encoding: .utf8)
        else { return "[]" }
        return text
    }

    public static func decodeAreas(_ raw: String) -> [OfflineArea] {
        guard let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode([OfflineArea].self, from: data)
        else { return [] }
        return decoded
    }

    /// Files in the areas folder that no saved area uses, such as those of a download the phone cut short.
    public static func leftovers(files: [String], areas: [OfflineArea]) -> [String] {
        let used = Set(areas.flatMap { [$0.archiveFile, $0.placesFile] })
        return files.filter { !used.contains($0) }
    }

    public static func encodePlaces(_ places: [Place]) -> String {
        let records = places.map(OfflinePlaceRecord.fromPlace)
        guard let data = try? JSONEncoder().encode(records),
              let text = String(data: data, encoding: .utf8)
        else { return "[]" }
        return text
    }

    public static func decodePlaces(_ raw: String) -> [Place] {
        guard let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode([OfflinePlaceRecord].self, from: data)
        else { return [] }
        return decoded.map { $0.toPlace() }
    }
}

public enum FormatBytes {
    public static func format(_ bytes: Int64) -> String {
        let safe = max(Int64(0), bytes)
        let posix = Locale(identifier: "en_US_POSIX")
        if safe < 1024 {
            return "\(safe) B"
        } else if safe < 1024 * 1024 {
            return String(format: "%.0f KB", locale: posix, Double(safe) / 1024.0)
        } else if safe < 1024 * 1024 * 1024 {
            return String(format: "%.1f MB", locale: posix, Double(safe) / (1024.0 * 1024.0))
        } else {
            return String(format: "%.2f GB", locale: posix, Double(safe) / (1024.0 * 1024.0 * 1024.0))
        }
    }
}

/// Ensures free space covers temporary assembly and the places index before starting an offline download.
public enum OfflineStorageCheck {
    public static let headroomBytes: Int64 = 10 * 1024 * 1024

    public static func requiredBytes(estimatedBytes: Int64) -> Int64 {
        max(Int64(0), estimatedBytes) * 2 + headroomBytes
    }

    public static func insufficientSpaceMessage(estimatedBytes: Int64, availableBytes: Int64) -> String? {
        let required = requiredBytes(estimatedBytes: estimatedBytes)
        if availableBytes >= required { return nil }
        return "Not enough free storage (need \(FormatBytes.format(required)), \(FormatBytes.format(availableBytes)) available)."
    }
}

public enum SelectionHandle: Equatable, Sendable {
    case topLeft
    case topRight
    case bottomLeft
    case bottomRight
    case move
}

/// Normalized [0..1] screen rectangle for selecting a custom offline download box.
public struct OfflineSelectionBox: Equatable, Sendable {
    public static let minMargin: Double = 0.05
    public static let maxMargin: Double = 0.95
    public static let minSpan: Double = 0.22

    public var left: Double
    public var top: Double
    public var right: Double
    public var bottom: Double

    public init(left: Double = 0.12, top: Double = 0.22, right: Double = 0.88, bottom: Double = 0.72) {
        self.left = left
        self.top = top
        self.right = right
        self.bottom = bottom
    }

    public func dragged(handle: SelectionHandle, dx: Double, dy: Double) -> OfflineSelectionBox {
        var l = left
        var t = top
        var r = right
        var b = bottom
        let clamp = { (v: Double, lo: Double, hi: Double) -> Double in min(max(v, lo), hi) }
        switch handle {
        case .topLeft:
            l = clamp(l + dx, Self.minMargin, r - Self.minSpan)
            t = clamp(t + dy, Self.minMargin, b - Self.minSpan)
        case .topRight:
            r = clamp(r + dx, l + Self.minSpan, Self.maxMargin)
            t = clamp(t + dy, Self.minMargin, b - Self.minSpan)
        case .bottomLeft:
            l = clamp(l + dx, Self.minMargin, r - Self.minSpan)
            b = clamp(b + dy, t + Self.minSpan, Self.maxMargin)
        case .bottomRight:
            r = clamp(r + dx, l + Self.minSpan, Self.maxMargin)
            b = clamp(b + dy, t + Self.minSpan, Self.maxMargin)
        case .move:
            let width = r - l
            let height = b - t
            l = clamp(l + dx, Self.minMargin, Self.maxMargin - width)
            t = clamp(t + dy, Self.minMargin, Self.maxMargin - height)
            r = l + width
            b = t + height
        }
        return OfflineSelectionBox(left: l, top: t, right: r, bottom: b)
    }
}

/// Offline search across extracted MVT places in downloaded areas, including quick category queries.
public enum OfflinePlaceSearch {
    private static let categoryKinds: [String: Set<String>] = [
        "restaurants": ["restaurant", "fast_food", "cafe", "bar"],
        "restaurant": ["restaurant", "fast_food"],
        "food": ["restaurant", "fast_food", "cafe", "bar", "bakery", "supermarket"],
        "coffee": ["cafe"],
        "cafe": ["cafe"],
        "parks": ["park", "garden", "forest", "nature_reserve", "beach", "zoo"],
        "park": ["park", "garden", "forest", "nature_reserve"],
        "transit": ["station", "bus_stop", "tram_stop", "bus_station", "ferry_terminal", "light_rail", "subway_entrance"],
    ]

    static func normalize(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
            .folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .lowercased()
    }

    public static func search(
        _ query: String,
        places: [Place],
        near: LonLat? = nil,
        limit: Int = 30
    ) -> [Place] {
        let q = normalize(query)
        guard !q.isEmpty else { return [] }
        let matchingKinds = categoryKinds[q]
        let words = q.split(whereSeparator: { $0.isWhitespace }).map(String.init)

        var scored: [(score: Int, dist: Double, place: Place)] = []
        scored.reserveCapacity(min(places.count, 64))

        for place in places {
            let name = normalize(place.name)
            let kind = place.kind.lowercased()
            let score: Int
            if name == q {
                score = 0
            } else if name.hasPrefix(q) {
                score = 1
            } else if let matchingKinds, matchingKinds.contains(kind) {
                score = 2
            } else if name.contains(q) {
                score = 3
            } else if words.count > 1 && words.allSatisfy({ name.contains($0) }) {
                score = 4
            } else if kind.replacingOccurrences(of: "_", with: " ") == q {
                score = 5
            } else {
                continue
            }
            let dist = near.map { approximateMeters($0, place.point) } ?? 0
            scored.append((score, dist, place))
        }

        scored.sort { a, b in
            if a.score != b.score { return a.score < b.score }
            if a.dist != b.dist { return a.dist < b.dist }
            return a.place.name < b.place.name
        }

        return Array(scored.prefix(max(0, limit)).map(\.place))
    }
}
