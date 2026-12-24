import Foundation
import zlib

public let pmTilesHeaderSize = 127
public let pmTilesCompressionNone = 1
public let pmTilesCompressionGzip = 2
public let pmTilesTileTypeMvt = 1

public struct PmTilesHeader: Equatable, Sendable {
    public let rootDirOffset: Int64
    public let rootDirLength: Int64
    public let jsonMetadataOffset: Int64
    public let jsonMetadataLength: Int64
    public let leafDirsOffset: Int64
    public let leafDirsLength: Int64
    public let tileDataOffset: Int64
    public let tileDataLength: Int64
    public let addressedTilesCount: Int64
    public let tileEntriesCount: Int64
    public let tileContentsCount: Int64
    public let clustered: Bool
    public let internalCompression: Int
    public let tileCompression: Int
    public let tileType: Int
    public let minZoom: Int
    public let maxZoom: Int
    public let bounds: Bounds
    public let centerZoom: Int
    public let center: LonLat

    public init(
        rootDirOffset: Int64,
        rootDirLength: Int64,
        jsonMetadataOffset: Int64,
        jsonMetadataLength: Int64,
        leafDirsOffset: Int64,
        leafDirsLength: Int64,
        tileDataOffset: Int64,
        tileDataLength: Int64,
        addressedTilesCount: Int64,
        tileEntriesCount: Int64,
        tileContentsCount: Int64,
        clustered: Bool,
        internalCompression: Int,
        tileCompression: Int,
        tileType: Int,
        minZoom: Int,
        maxZoom: Int,
        bounds: Bounds,
        centerZoom: Int,
        center: LonLat
    ) {
        self.rootDirOffset = rootDirOffset
        self.rootDirLength = rootDirLength
        self.jsonMetadataOffset = jsonMetadataOffset
        self.jsonMetadataLength = jsonMetadataLength
        self.leafDirsOffset = leafDirsOffset
        self.leafDirsLength = leafDirsLength
        self.tileDataOffset = tileDataOffset
        self.tileDataLength = tileDataLength
        self.addressedTilesCount = addressedTilesCount
        self.tileEntriesCount = tileEntriesCount
        self.tileContentsCount = tileContentsCount
        self.clustered = clustered
        self.internalCompression = internalCompression
        self.tileCompression = tileCompression
        self.tileType = tileType
        self.minZoom = minZoom
        self.maxZoom = maxZoom
        self.bounds = bounds
        self.centerZoom = centerZoom
        self.center = center
    }
}

public struct PmTilesDirEntry: Equatable, Sendable {
    public let tileId: Int64
    public let offset: Int64
    public let length: Int
    public let runLength: Int

    public init(tileId: Int64, offset: Int64, length: Int, runLength: Int) {
        self.tileId = tileId
        self.offset = offset
        self.length = length
        self.runLength = runLength
    }
}

public struct PmTilesZxy: Equatable, Sendable {
    public let z: Int
    public let x: Int64
    public let y: Int64

    public init(z: Int, x: Int64, y: Int64) {
        self.z = z
        self.x = x
        self.y = y
    }
}

public struct PmTilesEstimate: Equatable, Sendable {
    public let tileCount: Int
    public let tileBytes: Int64
    public let minZoom: Int
    public let maxZoom: Int

    public init(tileCount: Int, tileBytes: Int64, minZoom: Int, maxZoom: Int) {
        self.tileCount = tileCount
        self.tileBytes = tileBytes
        self.minZoom = minZoom
        self.maxZoom = maxZoom
    }
}

public struct PmTilesExtractResult: Equatable, Sendable {
    public let tileCount: Int
    public let sizeBytes: Int64
    public let minZoom: Int
    public let maxZoom: Int
    public let tileCompression: Int

    public init(tileCount: Int, sizeBytes: Int64, minZoom: Int, maxZoom: Int, tileCompression: Int) {
        self.tileCount = tileCount
        self.sizeBytes = sizeBytes
        self.minZoom = minZoom
        self.maxZoom = maxZoom
        self.tileCompression = tileCompression
    }
}

/// Pure Swift PMTiles v3 reader/writer supporting HTTP Range area extraction and local tile iteration.
public enum PmTiles {
    private static let magic: [UInt8] = Array("PMTiles".utf8)
    private static let maxInitialRange = 16_384
    private static let maxCoalesceGap: Int64 = 65_536
    private static let maxBatchBytes: Int64 = 4 * 1024 * 1024
    private static let maxGridCells: Int64 = 24_000

    public static func tileIdBase(_ z: Int) -> Int64 {
        if z <= 0 { return 0 }
        return ((Int64(1) << (2 * z)) - 1) / 3
    }

    public static func zxyToTileId(z: Int, x: Int64, y: Int64) -> Int64 {
        if z == 0 { return 0 }
        let base = tileIdBase(z)
        let n = Int64(1) << z
        var curX = x
        var curY = y
        var d: Int64 = 0
        var s = n >> 1
        while s > 0 {
            let rx: Int64 = (curX & s) != 0 ? 1 : 0
            let ry: Int64 = (curY & s) != 0 ? 1 : 0
            d += s * s * ((3 * rx) ^ ry)
            if ry == 0 {
                if rx == 1 {
                    curX = n - 1 - curX
                    curY = n - 1 - curY
                }
                swap(&curX, &curY)
            }
            s >>= 1
        }
        return base + d
    }

    public static func tileIdToZxy(_ tileId: Int64) -> PmTilesZxy {
        var z = 0
        while z < 30 && tileId >= tileIdBase(z + 1) {
            z += 1
        }
        if z == 0 { return PmTilesZxy(z: 0, x: 0, y: 0) }
        let n = Int64(1) << z
        var t = tileId - tileIdBase(z)
        var x: Int64 = 0
        var y: Int64 = 0
        var s: Int64 = 1
        while s < n {
            let rx: Int64 = 1 & (t >> 1)
            let ry: Int64 = 1 & (t ^ rx)
            if ry == 0 {
                if rx == 1 {
                    x = s - 1 - x
                    y = s - 1 - y
                }
                swap(&x, &y)
            }
            x += s * rx
            y += s * ry
            t >>= 2
            s <<= 1
        }
        return PmTilesZxy(z: z, x: x, y: y)
    }

    public static func parseHeader(_ raw: Data) throws -> PmTilesHeader {
        let bytes = [UInt8](raw.prefix(pmTilesHeaderSize))
        guard bytes.count >= pmTilesHeaderSize else { throw WaylineError("Invalid PMTiles archive.") }
        for i in 0..<magic.count where bytes[i] != magic[i] {
            throw WaylineError("Invalid PMTiles archive header.")
        }
        let version = Int(bytes[7])
        guard version == 3 else { throw WaylineError("Unsupported PMTiles version (\(version)).") }

        func u64(_ offset: Int) -> Int64 {
            var val: UInt64 = 0
            for i in 0..<8 {
                val |= UInt64(bytes[offset + i]) << (i * 8)
            }
            return Int64(bitPattern: val)
        }

        func i32(_ offset: Int) -> Int32 {
            var val: UInt32 = 0
            for i in 0..<4 {
                val |= UInt32(bytes[offset + i]) << (i * 8)
            }
            return Int32(bitPattern: val)
        }

        return PmTilesHeader(
            rootDirOffset: u64(8),
            rootDirLength: u64(16),
            jsonMetadataOffset: u64(24),
            jsonMetadataLength: u64(32),
            leafDirsOffset: u64(40),
            leafDirsLength: u64(48),
            tileDataOffset: u64(56),
            tileDataLength: u64(64),
            addressedTilesCount: u64(72),
            tileEntriesCount: u64(80),
            tileContentsCount: u64(88),
            clustered: bytes[96] == 1,
            internalCompression: Int(bytes[97]),
            tileCompression: Int(bytes[98]),
            tileType: Int(bytes[99]),
            minZoom: Int(bytes[100]),
            maxZoom: Int(bytes[101]),
            bounds: Bounds(
                west: Double(i32(102)) / 10_000_000.0,
                south: Double(i32(106)) / 10_000_000.0,
                east: Double(i32(110)) / 10_000_000.0,
                north: Double(i32(114)) / 10_000_000.0
            ),
            centerZoom: Int(bytes[118]),
            center: LonLat(Double(i32(119)) / 10_000_000.0, Double(i32(123)) / 10_000_000.0)
        )
    }

    public static func serializeHeader(_ header: PmTilesHeader) -> Data {
        var out = [UInt8](repeating: 0, count: pmTilesHeaderSize)
        for i in 0..<magic.count { out[i] = magic[i] }
        out[7] = 3

        func putI64(_ value: Int64, at offset: Int) {
            let v = UInt64(bitPattern: value)
            for i in 0..<8 {
                out[offset + i] = UInt8(truncatingIfNeeded: v >> (i * 8))
            }
        }

        func putI32(_ value: Int32, at offset: Int) {
            let v = UInt32(bitPattern: value)
            for i in 0..<4 {
                out[offset + i] = UInt8(truncatingIfNeeded: v >> (i * 8))
            }
        }

        putI64(header.rootDirOffset, at: 8)
        putI64(header.rootDirLength, at: 16)
        putI64(header.jsonMetadataOffset, at: 24)
        putI64(header.jsonMetadataLength, at: 32)
        putI64(header.leafDirsOffset, at: 40)
        putI64(header.leafDirsLength, at: 48)
        putI64(header.tileDataOffset, at: 56)
        putI64(header.tileDataLength, at: 64)
        putI64(header.addressedTilesCount, at: 72)
        putI64(header.tileEntriesCount, at: 80)
        putI64(header.tileContentsCount, at: 88)
        out[96] = header.clustered ? 1 : 0
        out[97] = UInt8(truncatingIfNeeded: header.internalCompression)
        out[98] = UInt8(truncatingIfNeeded: header.tileCompression)
        out[99] = UInt8(truncatingIfNeeded: header.tileType)
        out[100] = UInt8(truncatingIfNeeded: header.minZoom)
        out[101] = UInt8(truncatingIfNeeded: header.maxZoom)
        putI32(Int32(header.bounds.west * 10_000_000.0), at: 102)
        putI32(Int32(header.bounds.south * 10_000_000.0), at: 106)
        putI32(Int32(header.bounds.east * 10_000_000.0), at: 110)
        putI32(Int32(header.bounds.north * 10_000_000.0), at: 114)
        out[118] = UInt8(truncatingIfNeeded: header.centerZoom)
        putI32(Int32(header.center.lon * 10_000_000.0), at: 119)
        putI32(Int32(header.center.lat * 10_000_000.0), at: 123)
        return Data(out)
    }

    public static func decompress(_ data: Data, compression: Int) throws -> Data {
        switch compression {
        case pmTilesCompressionNone:
            return data
        case pmTilesCompressionGzip:
            return try gunzip(data)
        default:
            throw WaylineError("Unsupported PMTiles compression (\(compression)).")
        }
    }

    public static func compress(_ data: Data, compression: Int) throws -> Data {
        switch compression {
        case pmTilesCompressionNone:
            return data
        case pmTilesCompressionGzip:
            return try gzip(data)
        default:
            throw WaylineError("Unsupported PMTiles compression (\(compression)).")
        }
    }

    public static func parseDirectory(_ rawOrCompressed: Data, internalCompression: Int) throws -> [PmTilesDirEntry] {
        let decompressed = try decompress(rawOrCompressed, compression: internalCompression)
        let bytes = [UInt8](decompressed)
        var pos = 0

        func readVarint() throws -> Int64 {
            var result: UInt64 = 0
            var shift = 0
            while true {
                guard pos < bytes.count else { throw WaylineError("Truncated PMTiles directory.") }
                let b = bytes[pos]
                pos += 1
                result |= UInt64(b & 0x7F) << shift
                if (b & 0x80) == 0 {
                    return Int64(bitPattern: result)
                }
                shift += 7
                guard shift < 64 else { throw WaylineError("Malformed PMTiles varint.") }
            }
        }

        // Swift stops the app on a number that doesn't fit, so check what a broken file could hold.
        func readSmall() throws -> Int {
            let value = try readVarint()
            guard value >= 0, value <= Int64(Int32.max) else { throw WaylineError("Malformed PMTiles directory.") }
            return Int(value)
        }

        let count = try readSmall()
        if count == 0 { return [] }
        guard count <= bytes.count else { throw WaylineError("Malformed PMTiles directory.") }
        var tileIds = [Int64](repeating: 0, count: count)
        var runLengths = [Int](repeating: 0, count: count)
        var lengths = [Int](repeating: 0, count: count)
        var offsets = [Int64](repeating: 0, count: count)

        var lastId: Int64 = 0
        for i in 0..<count {
            lastId &+= try readVarint()
            tileIds[i] = lastId
        }
        for i in 0..<count { runLengths[i] = try readSmall() }
        for i in 0..<count { lengths[i] = try readSmall() }
        for i in 0..<count {
            let v = try readVarint()
            if v == 0 && i > 0 {
                offsets[i] = offsets[i - 1] &+ Int64(lengths[i - 1])
            } else {
                offsets[i] = v &- 1
            }
        }

        return (0..<count).map { i in
            PmTilesDirEntry(tileId: tileIds[i], offset: offsets[i], length: lengths[i], runLength: runLengths[i])
        }
    }

    public static func serializeDirectory(_ entries: [PmTilesDirEntry], internalCompression: Int) throws -> Data {
        var out = [UInt8]()
        func writeVarint(_ value: Int64) {
            var v = UInt64(bitPattern: value)
            while v >= 0x80 {
                out.append(UInt8((v & 0x7F) | 0x80))
                v >>= 7
            }
            out.append(UInt8(v))
        }

        writeVarint(Int64(entries.count))
        var lastId: Int64 = 0
        for e in entries {
            writeVarint(e.tileId - lastId)
            lastId = e.tileId
        }
        for e in entries { writeVarint(Int64(e.runLength)) }
        for e in entries { writeVarint(Int64(e.length)) }
        for i in 0..<entries.count {
            let e = entries[i]
            if i > 0 && e.offset == entries[i - 1].offset + Int64(entries[i - 1].length) {
                writeVarint(0)
            } else {
                writeVarint(e.offset + 1)
            }
        }
        return try compress(Data(out), compression: internalCompression)
    }

    public static func tileRangeForBounds(z: Int, bounds: Bounds) -> (xs: ClosedRange<Int64>, ys: ClosedRange<Int64>) {
        let n = Double(Int64(1) << z)
        let nMax = (Int64(1) << z) - 1

        func lonToX(_ lon: Double) -> Int64 {
            let clamped = min(max(lon, -180.0), 179.999999)
            let v = Int64(floor((clamped + 180.0) / 360.0 * n))
            return min(max(v, 0), nMax)
        }

        func latToY(_ lat: Double) -> Int64 {
            let clamped = min(max(lat, -85.05112878), 85.05112878)
            let rad = clamped * .pi / 180.0
            let y = (1.0 - log(tan(rad) + 1.0 / cos(rad)) / .pi) / 2.0 * n
            let v = Int64(floor(y))
            return min(max(v, 0), nMax)
        }

        let minX = lonToX(bounds.west)
        let maxX = max(minX, lonToX(bounds.east))
        let minY = latToY(bounds.north)
        let maxY = max(minY, latToY(bounds.south))
        return (minX...maxX, minY...maxY)
    }

    /// Returns one or two X tile ranges (split at 180° when west > east) and the Y tile range.
    public static func tileRangesForBounds(z: Int, bounds: Bounds) -> (xRanges: [ClosedRange<Int64>], ys: ClosedRange<Int64>) {
        let n = Double(Int64(1) << z)
        let nMax = (Int64(1) << z) - 1

        func lonToX(_ lon: Double) -> Int64 {
            let clamped = min(max(lon, -180.0), 179.999999)
            let v = Int64(floor((clamped + 180.0) / 360.0 * n))
            return min(max(v, 0), nMax)
        }

        func latToY(_ lat: Double) -> Int64 {
            let clamped = min(max(lat, -85.05112878), 85.05112878)
            let rad = clamped * .pi / 180.0
            let y = (1.0 - log(tan(rad) + 1.0 / cos(rad)) / .pi) / 2.0 * n
            let v = Int64(floor(y))
            return min(max(v, 0), nMax)
        }

        let minY = latToY(bounds.north)
        let maxY = max(minY, latToY(bounds.south))
        let xRanges: [ClosedRange<Int64>]
        if bounds.west <= bounds.east {
            let minX = lonToX(bounds.west)
            let maxX = max(minX, lonToX(bounds.east))
            xRanges = [minX...maxX]
        } else {
            let westX = lonToX(bounds.west)
            let eastX = lonToX(bounds.east)
            if eastX + 1 >= westX {
                xRanges = [0...nMax]
            } else {
                xRanges = [westX...nMax, 0...eastX]
            }
        }
        return (xRanges, minY...maxY)
    }

    public static func targetTileIds(bounds: Bounds, minZoom: Int, maxZoom: Int) throws -> [Int64] {
        let clippedMax = max(minZoom, maxZoom)
        var total: Int64 = 0
        var zoomRanges: [(z: Int, xRanges: [ClosedRange<Int64>], ys: ClosedRange<Int64>)] = []
        for z in minZoom...clippedMax {
            let (xRanges, ys) = tileRangesForBounds(z: z, bounds: bounds)
            let xCount = xRanges.reduce(Int64(0)) { $0 + ($1.upperBound - $1.lowerBound + 1) }
            let count = xCount * (ys.upperBound - ys.lowerBound + 1)
            total += count
            if total > maxGridCells {
                throw WaylineError("Zoom in closer before downloading an offline area.")
            }
            zoomRanges.append((z, xRanges, ys))
        }
        var ids: [Int64] = []
        ids.reserveCapacity(Int(total))
        for (z, xRanges, ys) in zoomRanges {
            for xs in xRanges {
                for x in xs {
                    for y in ys {
                        ids.append(zxyToTileId(z: z, x: x, y: y))
                    }
                }
            }
        }
        ids.sort()
        return ids
    }

    static func findEntry(in entries: [PmTilesDirEntry], tileId: Int64) -> PmTilesDirEntry? {
        var lo = 0
        var hi = entries.count - 1
        while lo <= hi {
            let mid = (lo + hi) >> 1
            let midId = entries[mid].tileId
            if tileId < midId {
                hi = mid - 1
            } else if tileId > midId {
                lo = mid + 1
            } else {
                return entries[mid]
            }
        }
        let candidateIdx = hi
        guard candidateIdx >= 0 else { return nil }
        let entry = entries[candidateIdx]
        if entry.runLength == 0 { return entry }
        if tileId < entry.tileId + Int64(entry.runLength) { return entry }
        return nil
    }

    /// Iterates every tile in a local `.pmtiles` file.
    public static func forEachTile(
        fileURL: URL,
        zooms: ClosedRange<Int>? = nil,
        onTile: (_ z: Int, _ x: Int64, _ y: Int64, _ rawTileBytes: Data, _ tileCompression: Int) -> Void
    ) throws {
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }

        func readSlice(offset: Int64, length: Int) throws -> Data {
            if length <= 0 { return Data() }
            try handle.seek(toOffset: UInt64(offset))
            guard let data = try handle.read(upToCount: length), data.count == length else {
                throw WaylineError("Truncated PMTiles archive.")
            }
            return data
        }

        let headerBytes = try readSlice(offset: 0, length: pmTilesHeaderSize)
        let header = try parseHeader(headerBytes)

        func walk(_ entries: [PmTilesDirEntry]) throws {
            for entry in entries {
                if entry.runLength == 0 {
                    let leafRaw = try readSlice(offset: header.leafDirsOffset + entry.offset, length: entry.length)
                    try walk(try parseDirectory(leafRaw, internalCompression: header.internalCompression))
                } else {
                    for r in 0..<entry.runLength {
                        let tileId = entry.tileId + Int64(r)
                        let zxy = tileIdToZxy(tileId)
                        if let zooms, !zooms.contains(zxy.z) { continue }
                        let tileBytes = try readSlice(offset: header.tileDataOffset + entry.offset, length: entry.length)
                        onTile(zxy.z, zxy.x, zxy.y, tileBytes, header.tileCompression)
                    }
                }
            }
        }

        let rootRaw = try readSlice(offset: header.rootDirOffset, length: Int(header.rootDirLength))
        try walk(try parseDirectory(rootRaw, internalCompression: header.internalCompression))
    }

    struct ChunkRange: Hashable {
        let startOffset: Int64
        let length: Int
    }

    struct BatchSpan {
        let start: Int64
        let endInclusive: Int64
        let chunks: [ChunkRange]
    }

    static func coalesce(_ chunks: [ChunkRange]) -> [BatchSpan] {
        guard !chunks.isEmpty else { return [] }
        let sorted = chunks.sorted { $0.startOffset < $1.startOffset }
        var batches: [BatchSpan] = []
        var batchStart = sorted[0].startOffset
        var batchEnd = batchStart + Int64(sorted[0].length) - 1
        var current = [sorted[0]]
        for i in 1..<sorted.count {
            let c = sorted[i]
            let cEnd = c.startOffset + Int64(c.length) - 1
            let nextSpan = cEnd - batchStart + 1
            let gap = c.startOffset - batchEnd - 1
            if gap <= maxCoalesceGap && nextSpan <= maxBatchBytes {
                current.append(c)
                batchEnd = max(batchEnd, cEnd)
            } else {
                batches.append(BatchSpan(start: batchStart, endInclusive: batchEnd, chunks: current))
                batchStart = c.startOffset
                batchEnd = cEnd
                current = [c]
            }
        }
        batches.append(BatchSpan(start: batchStart, endInclusive: batchEnd, chunks: current))
        return batches
    }

    static func writeArchiveFile(
        outURL: URL,
        template: PmTilesHeader,
        bounds: Bounds,
        minZoom: Int,
        maxZoom: Int,
        metadata: Data,
        entries: [PmTilesDirEntry],
        uniqueContentsCount: Int64,
        tileDataTempURL: URL,
        tileDataLength: Int64
    ) throws -> Int64 {
        let compression = (template.internalCompression == pmTilesCompressionNone || template.internalCompression == pmTilesCompressionGzip)
            ? template.internalCompression
            : pmTilesCompressionGzip

        var rootBytes = try serializeDirectory(entries, internalCompression: compression)
        var leafBytes = Data()
        let maxRootBytes = maxInitialRange - pmTilesHeaderSize
        if rootBytes.count > maxRootBytes {
            let leafSize = 4096
            var rootEntries: [PmTilesDirEntry] = []
            var leafData = Data()
            var leafOffset: Int64 = 0
            var idx = 0
            while idx < entries.count {
                let end = min(entries.count, idx + leafSize)
                let chunk = Array(entries[idx..<end])
                let encodedLeaf = try serializeDirectory(chunk, internalCompression: compression)
                rootEntries.append(
                    PmTilesDirEntry(tileId: chunk[0].tileId, offset: leafOffset, length: encodedLeaf.count, runLength: 0)
                )
                leafData.append(encodedLeaf)
                leafOffset += Int64(encodedLeaf.count)
                idx = end
            }
            rootBytes = try serializeDirectory(rootEntries, internalCompression: compression)
            leafBytes = leafData
        }

        let rootDirOffset = Int64(pmTilesHeaderSize)
        let metadataOffset = rootDirOffset + Int64(rootBytes.count)
        let leafDirsOffset = metadataOffset + Int64(metadata.count)
        let tileDataOffset = leafDirsOffset + Int64(leafBytes.count)

        let finalHeader = PmTilesHeader(
            rootDirOffset: rootDirOffset,
            rootDirLength: Int64(rootBytes.count),
            jsonMetadataOffset: metadataOffset,
            jsonMetadataLength: Int64(metadata.count),
            leafDirsOffset: leafBytes.isEmpty ? 0 : leafDirsOffset,
            leafDirsLength: Int64(leafBytes.count),
            tileDataOffset: tileDataOffset,
            tileDataLength: tileDataLength,
            addressedTilesCount: entries.reduce(0) { $0 + Int64($1.runLength) },
            tileEntriesCount: Int64(entries.count),
            tileContentsCount: uniqueContentsCount,
            clustered: true,
            internalCompression: compression,
            tileCompression: template.tileCompression,
            tileType: template.tileType,
            minZoom: minZoom,
            maxZoom: maxZoom,
            bounds: bounds,
            centerZoom: min(max(((minZoom + maxZoom) / 2), minZoom), maxZoom),
            center: bounds.center
        )

        let dir = outURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let tmpOut = dir.appendingPathComponent(outURL.lastPathComponent + ".tmp")
        try? FileManager.default.removeItem(at: tmpOut)
        FileManager.default.createFile(atPath: tmpOut.path, contents: nil)
        let writeHandle = try FileHandle(forWritingTo: tmpOut)
        do {
            try writeHandle.write(contentsOf: serializeHeader(finalHeader))
            try writeHandle.write(contentsOf: rootBytes)
            try writeHandle.write(contentsOf: metadata)
            if !leafBytes.isEmpty { try writeHandle.write(contentsOf: leafBytes) }
            let readHandle = try FileHandle(forReadingFrom: tileDataTempURL)
            defer { try? readHandle.close() }
            while let chunk = try readHandle.read(upToCount: 65_536), !chunk.isEmpty {
                try writeHandle.write(contentsOf: chunk)
            }
            try writeHandle.close()
        } catch {
            try? writeHandle.close()
            try? FileManager.default.removeItem(at: tmpOut)
            throw error
        }

        if FileManager.default.fileExists(atPath: outURL.path) {
            try FileManager.default.removeItem(at: outURL)
        }
        try FileManager.default.moveItem(at: tmpOut, to: outURL)
        let attrs = try FileManager.default.attributesOfItem(atPath: outURL.path)
        return (attrs[.size] as? NSNumber)?.int64Value ?? 0
    }

    private static func gunzip(_ data: Data) throws -> Data {
        guard !data.isEmpty else { return Data() }
        var stream = z_stream()
        var status = inflateInit2_(&stream, 15 + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { throw WaylineError("Could not initialize gzip reader.") }
        defer { inflateEnd(&stream) }

        var output = Data()
        let chunkSize = 65_536
        var buffer = [UInt8](repeating: 0, count: chunkSize)

        try data.withUnsafeBytes { rawPtr in
            guard let base = rawPtr.bindMemory(to: Bytef.self).baseAddress else { return }
            stream.next_in = UnsafeMutablePointer(mutating: base)
            stream.avail_in = uInt(data.count)

            repeat {
                let outCount: Int = buffer.withUnsafeMutableBytes { outRaw in
                    let outBase = outRaw.bindMemory(to: Bytef.self).baseAddress!
                    stream.next_out = outBase
                    stream.avail_out = uInt(chunkSize)
                    status = inflate(&stream, Z_NO_FLUSH)
                    return chunkSize - Int(stream.avail_out)
                }
                if outCount > 0 {
                    output.append(buffer, count: outCount)
                }
            } while status == Z_OK
        }

        guard status == Z_STREAM_END else {
            throw WaylineError("Corrupt gzip data in PMTiles archive.")
        }
        return output
    }

    private static func gzip(_ data: Data) throws -> Data {
        var stream = z_stream()
        var status = deflateInit2_(
            &stream,
            Z_DEFAULT_COMPRESSION,
            Z_DEFLATED,
            15 + 16,
            8,
            Z_DEFAULT_STRATEGY,
            ZLIB_VERSION,
            Int32(MemoryLayout<z_stream>.size)
        )
        guard status == Z_OK else { throw WaylineError("Could not initialize gzip writer.") }
        defer { deflateEnd(&stream) }

        var output = Data()
        let chunkSize = 65_536
        var buffer = [UInt8](repeating: 0, count: chunkSize)

        data.withUnsafeBytes { rawPtr in
            let base = rawPtr.bindMemory(to: Bytef.self).baseAddress
            stream.next_in = UnsafeMutablePointer(mutating: base)
            stream.avail_in = uInt(data.count)

            repeat {
                let outCount: Int = buffer.withUnsafeMutableBytes { outRaw in
                    let outBase = outRaw.bindMemory(to: Bytef.self).baseAddress!
                    stream.next_out = outBase
                    stream.avail_out = uInt(chunkSize)
                    status = deflate(&stream, Z_FINISH)
                    return chunkSize - Int(stream.avail_out)
                }
                if outCount > 0 {
                    output.append(buffer, count: outCount)
                }
            } while stream.avail_out == 0
        }

        guard status == Z_STREAM_END else {
            throw WaylineError("Could not gzip PMTiles data.")
        }
        return output
    }
}

/// Reads parts of one version of an archive, and stops if the server swaps the file on the way.
private final class ArchiveReader {
    private let read: (Int64, Int64) async throws -> (Data, String)
    private var version: String?

    init(read: @escaping (Int64, Int64) async throws -> (Data, String)) {
        self.read = read
    }

    func callAsFunction(start: Int64, length: Int64) async throws -> Data {
        if length <= 0 { return Data() }
        let (data, seen) = try await read(start, length)
        if let version, version != seen { throw WaylineError("The map changed while it was downloading. Try again.") }
        version = seen
        return data
    }
}

public final class PmTilesClient: @unchecked Sendable {
    private let session: URLSession
    private let userAgent: String

    public init(session: URLSession = .shared, userAgent: String = "Wayline-iOS (+https://github.com/Bishop-V/Wayline)") {
        self.session = session
        self.userAgent = userAgent
    }

    private func reader(_ url: URL, wifiOnly: Bool) -> ArchiveReader {
        ArchiveReader { start, length in
            try await self.fetchRange(url: url, start: start, length: length, wifiOnly: wifiOnly)
        }
    }

    /// The bytes, and what tells this version of the file apart from the next.
    private func fetchRange(url: URL, start: Int64, length: Int64, wifiOnly: Bool) async throws -> (Data, String) {
        let end = start + length - 1
        var request = URLRequest(url: url)
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("bytes=\(start)-\(end)", forHTTPHeaderField: "Range")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        // iOS then refuses mobile data itself, also when Wi-Fi is lost halfway.
        request.allowsExpensiveNetworkAccess = !wifiOnly
        request.allowsConstrainedNetworkAccess = !wifiOnly

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw WaylineError("Could not reach the map server.")
        }
        guard let http = response as? HTTPURLResponse else {
            throw WaylineError("Could not reach the map server.")
        }
        if http.statusCode == 200 { throw WaylineError("This server can't send part of its map.") }
        guard http.statusCode == 206 else {
            throw WaylineError("Could not download map data (\(http.statusCode)).")
        }
        let total = http.value(forHTTPHeaderField: "Content-Range")?.split(separator: "/").last.map(String.init) ?? ""
        let version = (http.value(forHTTPHeaderField: "ETag") ?? http.value(forHTTPHeaderField: "Last-Modified") ?? "") + " " + total
        return (data.count > Int(length) ? Data(data.prefix(Int(length))) : data, version)
    }

    private struct ResolvedExtractPlan {
        let header: PmTilesHeader
        let minZoom: Int
        let maxZoom: Int
        let matchedTiles: [(Int64, PmTiles.ChunkRange)]
        let uniqueChunks: [PmTiles.ChunkRange]
        let estimatedBytes: Int64
    }

    private func resolvePlan(archive: ArchiveReader, bounds: Bounds, maxZoom: Int) async throws -> ResolvedExtractPlan {
        let headChunk = try await archive(start: 0, length: 16_384)
        let header = try PmTiles.parseHeader(headChunk)
        let effectiveMin = header.minZoom
        let effectiveMax = min(header.maxZoom, max(header.minZoom, maxZoom))
        let targets = try PmTiles.targetTileIds(bounds: bounds, minZoom: effectiveMin, maxZoom: effectiveMax)

        func readArchiveSlice(offset: Int64, length: Int) async throws -> Data {
            let end = Int(offset) + length
            if end <= headChunk.count {
                let s = headChunk.index(headChunk.startIndex, offsetBy: Int(offset))
                let e = headChunk.index(headChunk.startIndex, offsetBy: end)
                return Data(headChunk[s..<e])
            }
            return try await archive(start: offset, length: Int64(length))
        }

        let rootRaw = try await readArchiveSlice(offset: header.rootDirOffset, length: Int(header.rootDirLength))
        let rootEntries = try PmTiles.parseDirectory(rootRaw, internalCompression: header.internalCompression)
        var leafCache: [Int64: [PmTilesDirEntry]] = [:]

        var matched: [(Int64, PmTiles.ChunkRange)] = []
        for targetId in targets {
            guard let rootEntry = PmTiles.findEntry(in: rootEntries, tileId: targetId) else { continue }
            let tileEntry: PmTilesDirEntry
            if rootEntry.runLength == 0 {
                let leaf: [PmTilesDirEntry]
                if let cached = leafCache[rootEntry.offset] {
                    leaf = cached
                } else {
                    let leafRaw = try await readArchiveSlice(
                        offset: header.leafDirsOffset + rootEntry.offset,
                        length: rootEntry.length
                    )
                    let parsed = try PmTiles.parseDirectory(leafRaw, internalCompression: header.internalCompression)
                    leafCache[rootEntry.offset] = parsed
                    leaf = parsed
                }
                guard let found = PmTiles.findEntry(in: leaf, tileId: targetId), found.runLength > 0 else { continue }
                tileEntry = found
            } else {
                tileEntry = rootEntry
            }
            matched.append((targetId, PmTiles.ChunkRange(startOffset: tileEntry.offset, length: tileEntry.length)))
        }

        var uniqueSet = Set<PmTiles.ChunkRange>()
        for (_, chunk) in matched { uniqueSet.insert(chunk) }
        let sortedUnique = uniqueSet.sorted { $0.startOffset < $1.startOffset }
        let totalTileBytes = sortedUnique.reduce(Int64(0)) { $0 + Int64($1.length) }

        return ResolvedExtractPlan(
            header: header,
            minZoom: effectiveMin,
            maxZoom: effectiveMax,
            matchedTiles: matched,
            uniqueChunks: sortedUnique,
            estimatedBytes: header.jsonMetadataLength + totalTileBytes + 16_384
        )
    }

    public func estimate(archiveURL: URL, bounds: Bounds, maxZoom: Int) async throws -> PmTilesEstimate {
        let plan = try await resolvePlan(archive: reader(archiveURL, wifiOnly: false), bounds: bounds, maxZoom: maxZoom)
        return PmTilesEstimate(
            tileCount: plan.matchedTiles.count,
            tileBytes: plan.estimatedBytes,
            minZoom: plan.minZoom,
            maxZoom: plan.maxZoom
        )
    }

    public func downloadExtract(
        archiveURL: URL,
        bounds: Bounds,
        outURL: URL,
        maxZoom: Int,
        wifiOnly: Bool = false,
        partURL: URL? = nil,
        resumeStateURL: URL? = nil,
        onProgress: @Sendable (_ downloadedBytes: Int64, _ totalBytes: Int64) -> Void = { _, _ in }
    ) async throws -> PmTilesExtractResult {
        let archive = reader(archiveURL, wifiOnly: wifiOnly)
        let plan = try await resolvePlan(archive: archive, bounds: bounds, maxZoom: maxZoom)
        let metadata: Data
        if plan.header.jsonMetadataLength > 0 {
            metadata = try await archive(
                start: plan.header.jsonMetadataOffset,
                length: plan.header.jsonMetadataLength
            )
        } else {
            metadata = Data()
        }

        let uniqueTotalBytes = max(Int64(1), plan.uniqueChunks.reduce(Int64(0)) { $0 + Int64($1.length) })
        let batches = PmTiles.coalesce(plan.uniqueChunks)

        let dir = outURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let resumable = partURL != nil && resumeStateURL != nil
        let tileDataTemp = partURL ?? dir.appendingPathComponent("pmtiles_extract_\(UUID().uuidString).tmp")
        var remappedOffset: [PmTiles.ChunkRange: Int64] = [:]
        remappedOffset.reserveCapacity(plan.uniqueChunks.count)
        var writtenDataLength: Int64 = 0
        var startBatchIndex = 0
        let fm = FileManager.default

        if resumable, let stateURL = resumeStateURL,
           fm.fileExists(atPath: tileDataTemp.path),
           fm.fileExists(atPath: stateURL.path),
           let rawState = try? String(contentsOf: stateURL, encoding: .utf8),
           let saved = PmTilesResumeState.decode(rawState),
           saved.matches(archiveURL: archiveURL.absoluteString, bounds: bounds, maxZoom: maxZoom),
           saved.nextBatchIndex >= 0 && saved.nextBatchIndex <= batches.count {
            let attrs = try? fm.attributesOfItem(atPath: tileDataTemp.path)
            let fileSize = (attrs?[.size] as? NSNumber)?.int64Value ?? -1
            if fileSize == saved.writtenDataLength {
                var offsetCheck: Int64 = 0
                for i in 0..<saved.nextBatchIndex {
                    for chunk in batches[i].chunks {
                        remappedOffset[chunk] = offsetCheck
                        offsetCheck += Int64(chunk.length)
                    }
                }
                if offsetCheck == saved.writtenDataLength {
                    writtenDataLength = saved.writtenDataLength
                    startBatchIndex = saved.nextBatchIndex
                } else {
                    remappedOffset.removeAll()
                }
            }
        }

        if startBatchIndex == 0 {
            try? fm.createDirectory(at: tileDataTemp.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? fm.removeItem(at: tileDataTemp)
            if let stateURL = resumeStateURL { try? fm.removeItem(at: stateURL) }
            fm.createFile(atPath: tileDataTemp.path, contents: nil)
        }

        onProgress(min(writtenDataLength, uniqueTotalBytes), uniqueTotalBytes)

        var assembled = false
        defer {
            if !resumable || assembled {
                try? fm.removeItem(at: tileDataTemp)
                if let stateURL = resumeStateURL { try? fm.removeItem(at: stateURL) }
            }
        }

        let dataOut = try FileHandle(forWritingTo: tileDataTemp)
        do {
            if startBatchIndex > 0 {
                try dataOut.seekToEnd()
            }
            for batchIdx in startBatchIndex..<batches.count {
                let batch = batches[batchIdx]
                let fetchStart = plan.header.tileDataOffset + batch.start
                let fetchLen = batch.endInclusive - batch.start + 1
                let batchBytes = try await archive(start: fetchStart, length: fetchLen)
                for chunk in batch.chunks {
                    let relStart = Int(chunk.startOffset - batch.start)
                    let relEnd = relStart + chunk.length
                    guard relStart >= 0, relEnd <= batchBytes.count else {
                        throw WaylineError("Incomplete tile range received from server.")
                    }
                    let s = batchBytes.index(batchBytes.startIndex, offsetBy: relStart)
                    let e = batchBytes.index(batchBytes.startIndex, offsetBy: relEnd)
                    remappedOffset[chunk] = writtenDataLength
                    try dataOut.write(contentsOf: batchBytes[s..<e])
                    writtenDataLength += Int64(chunk.length)
                }
                try? dataOut.synchronize()
                if resumable, let stateURL = resumeStateURL {
                    let nextState = PmTilesResumeState(
                        archiveUrl: archiveURL.absoluteString,
                        west: bounds.west,
                        south: bounds.south,
                        east: bounds.east,
                        north: bounds.north,
                        maxZoom: maxZoom,
                        nextBatchIndex: batchIdx + 1,
                        writtenDataLength: writtenDataLength
                    )
                    try PmTilesResumeState.encode(nextState).write(to: stateURL, atomically: true, encoding: .utf8)
                }
                onProgress(min(writtenDataLength, uniqueTotalBytes), uniqueTotalBytes)
            }
            try dataOut.close()
        } catch {
            try? dataOut.close()
            throw error
        }

        var dirEntries: [PmTilesDirEntry] = []
        dirEntries.reserveCapacity(plan.matchedTiles.count)
        for (tileId, oldChunk) in plan.matchedTiles {
            guard let newOff = remappedOffset[oldChunk] else { continue }
            if let prev = dirEntries.last,
               prev.offset == newOff,
               prev.length == oldChunk.length,
               prev.tileId + Int64(prev.runLength) == tileId {
                dirEntries[dirEntries.count - 1] = PmTilesDirEntry(
                    tileId: prev.tileId,
                    offset: prev.offset,
                    length: prev.length,
                    runLength: prev.runLength + 1
                )
            } else {
                dirEntries.append(PmTilesDirEntry(tileId: tileId, offset: newOff, length: oldChunk.length, runLength: 1))
            }
        }

        let size = try PmTiles.writeArchiveFile(
            outURL: outURL,
            template: plan.header,
            bounds: bounds,
            minZoom: plan.minZoom,
            maxZoom: plan.maxZoom,
            metadata: metadata,
            entries: dirEntries,
            uniqueContentsCount: Int64(plan.uniqueChunks.count),
            tileDataTempURL: tileDataTemp,
            tileDataLength: writtenDataLength
        )
        assembled = true

        return PmTilesExtractResult(
            tileCount: plan.matchedTiles.count,
            sizeBytes: size,
            minZoom: plan.minZoom,
            maxZoom: plan.maxZoom,
            tileCompression: plan.header.tileCompression
        )
    }
}

public struct PmTilesResumeState: Codable, Equatable, Sendable {
    public let archiveUrl: String
    public let west: Double
    public let south: Double
    public let east: Double
    public let north: Double
    public let maxZoom: Int
    public let nextBatchIndex: Int
    public let writtenDataLength: Int64

    public init(
        archiveUrl: String,
        west: Double,
        south: Double,
        east: Double,
        north: Double,
        maxZoom: Int,
        nextBatchIndex: Int,
        writtenDataLength: Int64
    ) {
        self.archiveUrl = archiveUrl
        self.west = west
        self.south = south
        self.east = east
        self.north = north
        self.maxZoom = maxZoom
        self.nextBatchIndex = nextBatchIndex
        self.writtenDataLength = writtenDataLength
    }

    public func matches(archiveURL: String, bounds: Bounds, maxZoom: Int) -> Bool {
        self.archiveUrl == archiveURL &&
            west == bounds.west &&
            south == bounds.south &&
            east == bounds.east &&
            north == bounds.north &&
            self.maxZoom == maxZoom
    }

    public static func encode(_ state: PmTilesResumeState) -> String {
        guard let data = try? JSONEncoder().encode(state),
              let text = String(data: data, encoding: .utf8)
        else { return "{}" }
        return text
    }

    public static func decode(_ raw: String) -> PmTilesResumeState? {
        guard let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(PmTilesResumeState.self, from: data)
    }
}
