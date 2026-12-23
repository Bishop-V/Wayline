import Foundation

/// An encoded polyline as MOTIS returns it. Length is the number of points.
public struct EncodedLine: Equatable, Sendable, Decodable {
    public var points: String
    public var precision: Int
    public var length: Int

    public init(points: String, precision: Int = 6, length: Int = Int.max) {
        self.points = points
        self.precision = precision
        self.length = length
    }

    private enum CodingKeys: String, CodingKey { case points, precision, length }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        points = try values.decode(String.self, forKey: .points)
        precision = try values.decodeIfPresent(Int.self, forKey: .precision) ?? 6
        length = try values.decodeIfPresent(Int.self, forKey: .length) ?? Int.max
    }
}

public struct PolylineError: Error, Equatable {
    public let message = "Unexpected route geometry"
}

public enum Polyline {
    /// Decodes Google's encoded polyline format at the given precision.
    public static func decode(_ points: String, precision: Int = 6, length: Int = Int.max) throws -> [LonLat] {
        let bytes = Array(points.utf8)
        let factor = pow(10.0, Double(precision))
        var result: [LonLat] = []
        var offset = 0
        var lat: Int64 = 0
        var lon: Int64 = 0

        func readDelta() throws -> Int64 {
            var value: Int64 = 0
            var shift: Int64 = 0
            while offset < bytes.count && shift <= 60 {
                let byte = Int64(bytes[offset]) - 63
                offset += 1
                if byte < 0 || byte > 63 { break }
                value |= (byte & 0x1f) << shift
                if byte < 0x20 { return value & 1 != 0 ? ~(value >> 1) : value >> 1 }
                shift += 5
            }
            throw PolylineError()
        }

        while offset < bytes.count && result.count < length {
            lat += try readDelta()
            lon += try readDelta()
            result.append(LonLat(Double(lon) / factor, Double(lat) / factor))
        }
        return result
    }

    public static func decode(_ line: EncodedLine) throws -> [LonLat] {
        try decode(line.points, precision: line.precision, length: line.length)
    }

    /// Encodes points using the polyline algorithm at the given precision.
    public static func encode(_ points: [LonLat], precision: Int = 6) -> String {
        let factor = pow(10.0, Double(precision))
        var output = ""
        var lastLat: Int64 = 0
        var lastLon: Int64 = 0
        func write(_ value: Int64) {
            var rest = value < 0 ? -value * 2 - 1 : value * 2
            while rest >= 0x20 {
                if let scalar = UnicodeScalar(Int((0x20 | (rest & 0x1f)) + 63)) {
                    output.unicodeScalars.append(scalar)
                }
                rest >>= 5
            }
            if let scalar = UnicodeScalar(Int(rest + 63)) {
                output.unicodeScalars.append(scalar)
            }
        }
        for point in points {
            let y = Int64((point.lat * factor).rounded())
            let x = Int64((point.lon * factor).rounded())
            write(y - lastLat)
            write(x - lastLon)
            lastLat = y
            lastLon = x
        }
        return output
    }
}
