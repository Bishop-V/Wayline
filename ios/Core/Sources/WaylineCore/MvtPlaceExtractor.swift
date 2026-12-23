import Foundation

/// What a downloaded map holds: places to search, and which files of the map's fonts its names are written with.
public struct ExtractedPlaces: Sendable {
    public let places: [Place]
    /// The first code point of each block of 256 that the names use.
    public let glyphRanges: Set<Int>
    /// Whether some names need the separate Devanagari font.
    public let devanagari: Bool
}

/// The code points that a map's names use, kept while its tiles are read.
struct NameLetters {
    var ranges = Set<Int>()
    var devanagari = false

    mutating func add(_ text: String) {
        // The map draws nothing beyond this, so there are no font files for it either.
        for scalar in text.unicodeScalars where scalar.value <= 0xFFFF { ranges.insert(Int(scalar.value) & ~0xFF) }
    }
}

/// Extracts searchable point places (`pois` and `places` vector tile layers) from a local PMTiles archive
/// so offline place search works in any city without any server-side files or `config/region.json`.
public enum MvtPlaceExtractor {
    private static let targetLayers: Set<String> = ["pois", "places"]

    public static func extractFromArchive(fileURL: URL, bounds: Bounds) throws -> [Place] {
        try readArchive(fileURL: fileURL, bounds: bounds).places
    }

    public static func readArchive(fileURL: URL, bounds: Bounds) throws -> ExtractedPlaces {
        // A place is in the tiles of many zooms, a little further off its spot in each wider one. Keep the closest.
        var best: [String: (zoom: Int, place: Place)] = [:]
        var orderedKeys: [String] = []
        var letters = NameLetters()

        try PmTiles.forEachTile(fileURL: fileURL) { z, x, y, rawBytes, compression in
            let tileBytes: Data
            if compression == pmTilesCompressionGzip {
                guard let decoded = try? PmTiles.decompress(rawBytes, compression: pmTilesCompressionGzip) else { return }
                tileBytes = decoded
            } else if compression == pmTilesCompressionNone {
                tileBytes = rawBytes
            } else {
                return
            }
            for place in decodeTile(tileBytes, z: z, tileX: x, tileY: y, letters: &letters) {
                let key = "\(place.id)|\(place.name)"
                if let known = best[key] {
                    if z >= known.zoom { best[key] = (z, place) }
                } else {
                    best[key] = (z, place)
                    orderedKeys.append(key)
                }
            }
        }
        // Two features can still be the same place, such as a park's point and its entrance sign.
        var seen = Set<String>()
        var ids = Set<String>()
        var places: [Place] = []
        let closestFirst = orderedKeys.enumerated().sorted { a, b in
            let (zoomA, zoomB) = (best[a.element]?.zoom ?? 0, best[b.element]?.zoom ?? 0)
            return zoomA != zoomB ? zoomA > zoomB : a.offset < b.offset
        }
        for (_, key) in closestFirst {
            guard var place = best[key]?.place, bounds.contains(place.point) else { continue }
            let latBucket = Int64((place.point.lat * 2000.0).rounded())
            let lonBucket = Int64((place.point.lon * 2000.0).rounded())
            guard seen.insert("\(place.name.lowercased())|\(latBucket)|\(lonBucket)").inserted else { continue }
            // Lists on screen need every id to be different, whatever the archive numbers its features by.
            if !ids.insert(place.id).inserted {
                place.id = "\(place.id):\(place.name):\(place.point.toLatLonParam())"
            }
            places.append(place)
        }
        return ExtractedPlaces(places: places, glyphRanges: letters.ranges, devanagari: letters.devanagari)
    }

    public static func decodeTile(_ tileData: Data, z: Int, tileX: Int64, tileY: Int64) -> [Place] {
        var letters = NameLetters()
        return decodeTile(tileData, z: z, tileX: tileX, tileY: tileY, letters: &letters)
    }

    private static func decodeTile(_ tileData: Data, z: Int, tileX: Int64, tileY: Int64, letters: inout NameLetters) -> [Place] {
        let bytes = [UInt8](tileData)
        var out: [Place] = []
        var tileReader = ProtoReader(bytes: bytes, start: 0, end: bytes.count)
        while tileReader.hasNext {
            guard let tag = tileReader.readTag() else { break }
            let field = tag >> 3
            let wire = tag & 0x7
            if field == 3 && wire == 2 {
                let (s, e) = tileReader.readBytesSlice()
                parseLayer(bytes: bytes, start: s, end: e, z: z, tileX: tileX, tileY: tileY, out: &out, letters: &letters)
            } else {
                tileReader.skipField(wire)
            }
        }
        return out
    }

    private static func parseLayer(
        bytes: [UInt8],
        start: Int,
        end: Int,
        z: Int,
        tileX: Int64,
        tileY: Int64,
        out: inout [Place],
        letters: inout NameLetters
    ) {
        var name = ""
        var extent = 4096
        var keys: [String] = []
        var values: [String?] = []
        var rawFeatures: [(Int, Int)] = []

        var r = ProtoReader(bytes: bytes, start: start, end: end)
        while r.hasNext {
            guard let tag = r.readTag() else { break }
            let field = tag >> 3
            let wire = tag & 0x7
            switch (field, wire) {
            case (1, 2):
                name = r.readString()
            case (2, 2):
                rawFeatures.append(r.readBytesSlice())
            case (3, 2):
                keys.append(r.readString())
            case (4, 2):
                let (vs, ve) = r.readBytesSlice()
                values.append(parseValue(bytes: bytes, start: vs, end: ve))
            case (5, 0):
                extent = max(1, r.readInt())
            default:
                r.skipField(wire)
            }
        }

        for case let value? in values { letters.add(value) }
        if keys.contains(where: { $0.hasPrefix("pgf:") }) { letters.devanagari = true }
        guard targetLayers.contains(name), !rawFeatures.isEmpty else { return }

        for (fStart, fEnd) in rawFeatures {
            if let place = parseFeature(
                bytes: bytes,
                start: fStart,
                end: fEnd,
                keys: keys,
                values: values,
                extent: extent,
                z: z,
                tileX: tileX,
                tileY: tileY
            ) {
                out.append(place)
            }
        }
    }

    private static func parseValue(bytes: [UInt8], start: Int, end: Int) -> String? {
        var r = ProtoReader(bytes: bytes, start: start, end: end)
        var text: String?
        while r.hasNext {
            guard let tag = r.readTag() else { break }
            let field = tag >> 3
            let wire = tag & 0x7
            switch (field, wire) {
            case (1, 2):
                text = r.readString()
            case (4, 0), (5, 0):
                text = String(r.readVarint())
            case (6, 0):
                let v = r.readVarint()
                let signed = Int64(bitPattern: (v >> 1) ^ (~(v & 1) &+ 1))
                text = String(signed)
            case (7, 0):
                text = String(r.readVarint() != 0)
            default:
                r.skipField(wire)
            }
        }
        return text
    }

    private static func parseFeature(
        bytes: [UInt8],
        start: Int,
        end: Int,
        keys: [String],
        values: [String?],
        extent: Int,
        z: Int,
        tileX: Int64,
        tileY: Int64
    ) -> Place? {
        var featureId: UInt64?
        var geomType = 0
        var tags: [Int] = []
        var geom: [Int] = []

        var r = ProtoReader(bytes: bytes, start: start, end: end)
        while r.hasNext {
            guard let tag = r.readTag() else { break }
            let field = tag >> 3
            let wire = tag & 0x7
            switch (field, wire) {
            case (1, 0):
                featureId = r.readVarint()
            case (2, 2):
                r.readPackedVarints(into: &tags)
            case (2, 0):
                tags.append(r.readInt())
            case (3, 0):
                geomType = r.readInt()
            case (4, 2):
                r.readPackedVarints(into: &geom)
            case (4, 0):
                geom.append(r.readInt())
            default:
                r.skipField(wire)
            }
        }

        // Only decode point features (POINT == 1).
        guard geomType == 1, geom.count >= 3 else { return nil }

        var nameEn: String?
        var nameDefault: String?
        var kind = "place"
        var i = 0
        while i + 1 < tags.count {
            let kIdx = tags[i]
            let vIdx = tags[i + 1]
            if kIdx >= 0 && kIdx < keys.count && vIdx >= 0 && vIdx < values.count,
               let rawVal = values[vIdx],
               !rawVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                switch keys[kIdx] {
                case "name:en": nameEn = rawVal
                case "name": nameDefault = rawVal
                case "kind": kind = rawVal
                default: break
                }
            }
            i += 2
        }

        guard let label = (nameEn ?? nameDefault)?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty else {
            return nil
        }
        if kind == "building" && nameEn == nil && nameDefault == nil { return nil }

        let cmdWord = geom[0]
        let cmd = cmdWord & 0x7
        let count = cmdWord >> 3
        guard cmd == 1, count >= 1, geom.count >= 3 else { return nil }
        let px = unZigZag(geom[1])
        let py = unZigZag(geom[2])

        let n = Double(Int64(1) << z)
        let lon = ((Double(tileX) + Double(px) / Double(extent)) / n) * 360.0 - 180.0
        let yNorm = (Double(tileY) + Double(py) / Double(extent)) / n
        let lat = atan(sinh(.pi * (1.0 - 2.0 * yNorm))) * 180.0 / .pi
        let point = LonLat(lon, lat)
        let stableId = "offline:\(featureId.map(String.init) ?? "\(label):\(point.toLatLonParam())")"
        return Place(id: stableId, name: label, point: point, kind: kind)
    }

    private static func unZigZag(_ value: Int) -> Int {
        let u = UInt32(truncatingIfNeeded: value)
        return Int(Int32(bitPattern: (u >> 1) ^ (~(u & 1) &+ 1)))
    }

    private struct ProtoReader {
        let bytes: [UInt8]
        var pos: Int
        let end: Int

        init(bytes: [UInt8], start: Int, end: Int) {
            self.bytes = bytes
            self.pos = start
            self.end = end
        }

        var hasNext: Bool { pos < end }

        mutating func readTag() -> Int? {
            guard pos < end else { return nil }
            return readInt()
        }

        /// A number that a broken tile can't make too large: Swift stops the app on one that doesn't fit.
        mutating func readInt() -> Int {
            Int(UInt32(truncatingIfNeeded: readVarint()))
        }

        mutating func readVarint() -> UInt64 {
            var result: UInt64 = 0
            var shift = 0
            while pos < end {
                let b = bytes[pos]
                pos += 1
                result |= UInt64(b & 0x7F) << shift
                if (b & 0x80) == 0 { return result }
                shift += 7
                if shift >= 64 { break }
            }
            return result
        }

        mutating func readBytesSlice() -> (Int, Int) {
            let len = readInt()
            let start = pos
            let sliceEnd = min(end, start + len)
            pos = sliceEnd
            return (start, sliceEnd)
        }

        mutating func readString() -> String {
            let (s, e) = readBytesSlice()
            return String(decoding: bytes[s..<e], as: UTF8.self)
        }

        mutating func readPackedVarints(into target: inout [Int]) {
            let (s, e) = readBytesSlice()
            var sub = ProtoReader(bytes: bytes, start: s, end: e)
            while sub.hasNext {
                target.append(sub.readInt())
            }
        }

        mutating func skipField(_ wireType: Int) {
            switch wireType {
            case 0:
                _ = readVarint()
            case 1:
                pos = min(end, pos + 8)
            case 2:
                let len = readInt()
                pos = min(end, pos + len)
            case 5:
                pos = min(end, pos + 4)
            default:
                pos = end
            }
        }
    }

    /// Builds a synthetic MVT v2.1 single-point tile for unit tests.
    static func encodeSinglePointTile(
        layerName: String,
        name: String,
        kind: String,
        px: Int,
        py: Int,
        extent: Int = 4096,
        featureId: Int64 = 1
    ) -> Data {
        func varint(_ v: UInt64) -> [UInt8] {
            var out: [UInt8] = []
            var n = v
            while n >= 0x80 {
                out.append(UInt8((n & 0x7F) | 0x80))
                n >>= 7
            }
            out.append(UInt8(n))
            return out
        }

        func fieldBytes(_ fieldNum: Int, _ payload: [UInt8]) -> [UInt8] {
            var out: [UInt8] = []
            out.append(contentsOf: varint(UInt64((fieldNum << 3) | 2)))
            out.append(contentsOf: varint(UInt64(payload.count)))
            out.append(contentsOf: payload)
            return out
        }

        func fieldVarint(_ fieldNum: Int, _ value: UInt64) -> [UInt8] {
            var out: [UInt8] = []
            out.append(contentsOf: varint(UInt64((fieldNum << 3) | 0)))
            out.append(contentsOf: varint(value))
            return out
        }

        func zigZag(_ n: Int) -> UInt64 {
            let i = Int32(n)
            let u = UInt32(bitPattern: (i << 1) ^ (i >> 31))
            return UInt64(u)
        }

        var geomBytes: [UInt8] = []
        geomBytes.append(contentsOf: varint(UInt64((1 << 3) | 1))) // MoveTo(count=1)
        geomBytes.append(contentsOf: varint(zigZag(px)))
        geomBytes.append(contentsOf: varint(zigZag(py)))

        var tagBytes: [UInt8] = []
        tagBytes.append(contentsOf: varint(0))
        tagBytes.append(contentsOf: varint(0))
        tagBytes.append(contentsOf: varint(1))
        tagBytes.append(contentsOf: varint(1))

        var featurePayload: [UInt8] = []
        featurePayload.append(contentsOf: fieldVarint(1, UInt64(featureId)))
        featurePayload.append(contentsOf: fieldBytes(2, tagBytes))
        featurePayload.append(contentsOf: fieldVarint(3, 1)) // POINT
        featurePayload.append(contentsOf: fieldBytes(4, geomBytes))

        let valName = fieldBytes(1, Array(name.utf8))
        let valKind = fieldBytes(1, Array(kind.utf8))

        var layerPayload: [UInt8] = []
        layerPayload.append(contentsOf: fieldVarint(15, 2))
        layerPayload.append(contentsOf: fieldBytes(1, Array(layerName.utf8)))
        layerPayload.append(contentsOf: fieldBytes(2, featurePayload))
        layerPayload.append(contentsOf: fieldBytes(3, Array("name".utf8)))
        layerPayload.append(contentsOf: fieldBytes(3, Array("kind".utf8)))
        layerPayload.append(contentsOf: fieldBytes(4, valName))
        layerPayload.append(contentsOf: fieldBytes(4, valKind))
        layerPayload.append(contentsOf: fieldVarint(5, UInt64(extent)))

        return Data(fieldBytes(3, layerPayload))
    }
}
