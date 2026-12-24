import Foundation
import XCTest
@testable import WaylineCore

private final class RangeArchiveProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var archiveData = Data()
    private static var rangeHeaders: [String] = []
    private static var ignoresRanges = false
    private static var swapsAfterFirst = false
    private static var failOnTileBatch = false
    private static var tileBatchCount = 0

    static func session(
        serving data: Data,
        ignoringRanges: Bool = false,
        swappingAfterFirst: Bool = false,
        failOnSecondTileBatch: Bool = false
    ) -> URLSession {
        lock.lock()
        archiveData = data
        rangeHeaders = []
        ignoresRanges = ignoringRanges
        swapsAfterFirst = swappingAfterFirst
        failOnTileBatch = failOnSecondTileBatch
        tileBatchCount = 0
        lock.unlock()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RangeArchiveProtocol.self]
        return URLSession(configuration: config)
    }

    static func recordedRangeHeaders() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return rangeHeaders
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        RangeArchiveProtocol.lock.lock()
        let archive = RangeArchiveProtocol.archiveData
        let range = request.value(forHTTPHeaderField: "Range") ?? ""
        RangeArchiveProtocol.rangeHeaders.append(range)
        let whole = RangeArchiveProtocol.ignoresRanges
        let version = RangeArchiveProtocol.swapsAfterFirst && RangeArchiveProtocol.rangeHeaders.count > 1 ? "\"b\"" : "\"a\""
        var shouldFail = false
        if RangeArchiveProtocol.failOnTileBatch,
           range.hasPrefix("bytes="),
           let start = Int(range.dropFirst("bytes=".count).split(separator: "-").first ?? ""),
           start >= 70_000 {
            shouldFail = true
        }
        RangeArchiveProtocol.lock.unlock()

        if shouldFail {
            let resp = HTTPURLResponse(url: request.url!, statusCode: 500, httpVersion: "HTTP/1.1", headerFields: nil)!
            client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data("interrupted".utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }

        let prefix = "bytes="
        if range.hasPrefix(prefix), !whole {
            let parts = range.dropFirst(prefix.count).split(separator: "-")
            if parts.count == 2, let start = Int(parts[0]), let requestedEnd = Int(parts[1]) {
                if start >= archive.count {
                    let resp = HTTPURLResponse(url: request.url!, statusCode: 416, httpVersion: "HTTP/1.1", headerFields: nil)!
                    client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                    client?.urlProtocolDidFinishLoading(self)
                    return
                }
                let end = min(archive.count - 1, requestedEnd)
                let slice = archive[start...end]
                let resp = HTTPURLResponse(
                    url: request.url!,
                    statusCode: 206,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Range": "bytes \(start)-\(end)/\(archive.count)", "ETag": version]
                )!
                client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data(slice))
                client?.urlProtocolDidFinishLoading(self)
                return
            }
        }

        let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: archive)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class PmTilesTests: XCTestCase {
    func testHilbertCurveIsBijectiveAcrossZoomsZeroToFour() {
        for z in 0...4 {
            let n = Int64(1) << z
            var seen = Set<Int64>()
            for x in 0..<n {
                for y in 0..<n {
                    let id = PmTiles.zxyToTileId(z: z, x: x, y: y)
                    XCTAssertTrue(seen.insert(id).inserted, "Duplicate tileId at z=\(z)")
                    let zxy = PmTiles.tileIdToZxy(id)
                    XCTAssertEqual(PmTilesZxy(z: z, x: x, y: y), zxy)
                }
            }
        }
    }

    func testMatchesOfficialPmTilesHilbertReferenceVectors() {
        let vectors: [(z: Int, x: Int64, y: Int64, id: Int64)] = [
            (0, 0, 0, 0),
            (1, 0, 0, 1),
            (1, 0, 1, 2),
            (1, 1, 1, 3),
            (1, 1, 0, 4),
            (2, 0, 0, 5),
            (2, 1, 0, 6),
            (2, 2, 1, 18),
            (2, 3, 3, 15),
            (3, 5, 2, 76),
            (10, 187, 341, 576_457),
            (14, 2999, 5461, 147_573_209),
        ]
        for v in vectors {
            XCTAssertEqual(v.id, PmTiles.zxyToTileId(z: v.z, x: v.x, y: v.y))
            XCTAssertEqual(PmTilesZxy(z: v.z, x: v.x, y: v.y), PmTiles.tileIdToZxy(v.id))
        }
    }

    func testEstimatesAndExtractsAreaAnywhereViaHttpRange() async throws {
        let parisBounds = Bounds(west: 2.25, south: 48.80, east: 2.45, north: 48.90)
        let tokyoBounds = Bounds(west: 139.65, south: 35.60, east: 139.85, north: 35.75)

        let parisZ10 = tileIdForCenter(z: 10, center: parisBounds.center)
        let parisZ12 = tileIdForCenter(z: 12, center: parisBounds.center)
        let tokyoZ12 = tileIdForCenter(z: 12, center: tokyoBounds.center)

        let parisTile0 = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Louvre Cafe", kind: "cafe", px: 2048, py: 2048, featureId: 10),
            compression: pmTilesCompressionGzip
        )
        let parisTile1 = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Bistro Seine", kind: "restaurant", px: 2048, py: 2048, featureId: 11),
            compression: pmTilesCompressionGzip
        )
        let tokyoTile = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Ueno Park", kind: "park", px: 2048, py: 2048, featureId: 20),
            compression: pmTilesCompressionGzip
        )

        let tileMap: [Int64: Data] = [
            parisZ10: parisTile0,
            parisZ12: parisTile1,
            tokyoZ12: tokyoTile,
        ]
        let sourceArchiveData = try buildSyntheticArchive(
            tilesById: tileMap,
            bounds: Bounds(west: -180, south: -85, east: 180, north: 85),
            minZoom: 0,
            maxZoom: 12
        )

        let session = RangeArchiveProtocol.session(serving: sourceArchiveData)
        let client = PmTilesClient(session: session, userAgent: "Wayline-Test")
        let url = URL(string: "https://example.invalid/maps/world.pmtiles")!

        let estimate = try await client.estimate(archiveURL: url, bounds: parisBounds, maxZoom: 14)
        XCTAssertEqual(2, estimate.tileCount)
        XCTAssertEqual(12, estimate.maxZoom)
        XCTAssertGreaterThan(estimate.tileBytes, 0)

        let outDir = FileManager.default.temporaryDirectory.appendingPathComponent("pmtiles-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: outDir) }

        let extractURL = outDir.appendingPathComponent("paris.pmtiles")
        let result = try await client.downloadExtract(archiveURL: url, bounds: parisBounds, outURL: extractURL, maxZoom: 14)
        XCTAssertEqual(2, result.tileCount)
        XCTAssertTrue(FileManager.default.fileExists(atPath: extractURL.path))
        XCTAssertTrue(RangeArchiveProtocol.recordedRangeHeaders().allSatisfy { $0.hasPrefix("bytes=") })

        let extractedPlaces = try MvtPlaceExtractor.extractFromArchive(fileURL: extractURL, bounds: parisBounds)
        XCTAssertEqual(["Bistro Seine", "Louvre Cafe"], extractedPlaces.map(\.name))
        XCTAssertFalse(extractedPlaces.contains { $0.name == "Ueno Park" })
    }

    func testKeepsOnePlacePerFeatureAndNamesTheFontFilesItNeeds() throws {
        let area = Bounds(west: 105.80, south: 21.00, east: 105.90, north: 21.06)
        // The same feature as the tiles of three zooms have it, further off its spot in the wider ones.
        func tile(_ shift: Int, _ name: String, _ id: Int64) throws -> Data {
            try PmTiles.compress(
                MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: name, kind: "cafe", px: 2048 + shift, py: 2048, featureId: id),
                compression: pmTilesCompressionGzip
            )
        }
        let archive = try buildSyntheticArchive(
            tilesById: [
                tileIdForCenter(z: 13, center: area.center): tile(300, "Phở Thìn", 7),
                tileIdForCenter(z: 14, center: area.center): tile(60, "Phở Thìn", 7),
                tileIdForCenter(z: 15, center: area.center): tile(0, "Phở Thìn", 7),
                tileIdForCenter(z: 12, center: area.center): tile(0, "Hồ Gươm", 7),
            ],
            bounds: area, minZoom: 12, maxZoom: 15
        )
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("places-\(UUID().uuidString).pmtiles")
        try archive.write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }

        let found = try MvtPlaceExtractor.readArchive(fileURL: file, bounds: area)
        XCTAssertEqual(["Phở Thìn", "Hồ Gươm"], found.places.map(\.name))
        XCTAssertEqual(2, Set(found.places.map(\.id)).count, "Two places share an id")
        let spot = Bounds(west: area.center.lon, south: area.center.lat, east: area.center.lon, north: area.center.lat)
        let x = PmTiles.tileRangeForBounds(z: 15, bounds: spot).xs.lowerBound
        XCTAssertEqual((Double(x) + 0.5) / 32768 * 360 - 180, found.places[0].point.lon, accuracy: 1e-9)
        // Vietnamese letters are in a block of their own, far from the Latin ones.
        XCTAssertEqual([0x0, 0x100, 0x1E00], found.glyphRanges)
        XCTAssertFalse(found.devanagari)
    }

    func testStopsWhenTheArchiveChangesOrTheServerIgnoresRanges() async throws {
        let area = Bounds(west: 2.25, south: 48.80, east: 2.45, north: 48.90)
        let tile = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Louvre Cafe", kind: "cafe", px: 2048, py: 2048, featureId: 1),
            compression: pmTilesCompressionGzip
        )
        let archive = try buildSyntheticArchive(tilesById: [tileIdForCenter(z: 12, center: area.center): tile], bounds: area, minZoom: 12, maxZoom: 12)
        let url = URL(string: "https://example.invalid/maps/world.pmtiles")!
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("swap-\(UUID().uuidString).pmtiles")

        let swapping = PmTilesClient(session: RangeArchiveProtocol.session(serving: archive, swappingAfterFirst: true), userAgent: "Wayline-Test")
        do {
            _ = try await swapping.downloadExtract(archiveURL: url, bounds: area, outURL: out, maxZoom: 15)
            XCTFail("Two versions of a map were joined into one")
        } catch let error as WaylineError {
            XCTAssertEqual("The map changed while it was downloading. Try again.", error.message)
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: out.path))

        let whole = PmTilesClient(session: RangeArchiveProtocol.session(serving: archive, ignoringRanges: true), userAgent: "Wayline-Test")
        do {
            _ = try await whole.estimate(archiveURL: url, bounds: area, maxZoom: 15)
            XCTFail("A whole archive was read as a part")
        } catch let error as WaylineError {
            XCTAssertEqual("This server can't send part of its map.", error.message)
        }
    }

    func testExtractsAcrossAntimeridian() async throws {
        let fijiBounds = Bounds(west: 179.5, south: -18.5, east: -179.5, north: -16.5)
        let westTileId = tileIdForCenter(z: 10, center: LonLat(179.7, -17.5))
        let eastTileId = tileIdForCenter(z: 10, center: LonLat(-179.7, -17.5))
        let awayTileId = tileIdForCenter(z: 10, center: LonLat(0.0, 0.0))

        let westTile = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "West Pier", kind: "cafe", px: 2048, py: 2048, featureId: 1),
            compression: pmTilesCompressionGzip
        )
        let eastTile = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "East Wharf", kind: "cafe", px: 2048, py: 2048, featureId: 2),
            compression: pmTilesCompressionGzip
        )
        let awayTile = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Null Island", kind: "park", px: 2048, py: 2048, featureId: 3),
            compression: pmTilesCompressionGzip
        )
        let archive = try buildSyntheticArchive(
            tilesById: [westTileId: westTile, eastTileId: eastTile, awayTileId: awayTile],
            bounds: Bounds(west: -180, south: -85, east: 180, north: 85),
            minZoom: 0,
            maxZoom: 10
        )

        let client = PmTilesClient(session: RangeArchiveProtocol.session(serving: archive), userAgent: "Wayline-Test")
        let url = URL(string: "https://example.invalid/maps/world.pmtiles")!
        let outDir = FileManager.default.temporaryDirectory.appendingPathComponent("pmtiles-antimeridian-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: outDir) }

        let extractURL = outDir.appendingPathComponent("fiji.pmtiles")
        let result = try await client.downloadExtract(archiveURL: url, bounds: fijiBounds, outURL: extractURL, maxZoom: 12)
        XCTAssertEqual(2, result.tileCount)
        let places = try MvtPlaceExtractor.extractFromArchive(fileURL: extractURL, bounds: fijiBounds)
        XCTAssertEqual(["East Wharf", "West Pier"], places.map(\.name))
    }

    func testResumesInterruptedDownloadFromLastCompletedBatch() async throws {
        let area = Bounds(west: 2.25, south: 48.80, east: 2.45, north: 48.90)
        let idA = tileIdForCenter(z: 10, center: area.center)
        let idB = tileIdForCenter(z: 12, center: area.center)
        let lowId = min(idA, idB)
        let highId = max(idA, idB)
        let spacerId = lowId + 1
        XCTAssertTrue(lowId < spacerId && spacerId < highId)

        let tileA = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Alpha Cafe", kind: "cafe", px: 2048, py: 2048, featureId: 1),
            compression: pmTilesCompressionGzip
        )
        let spacerTile = Data(repeating: 0x42, count: 70_000)
        let tileB = try PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Beta Bistro", kind: "restaurant", px: 2048, py: 2048, featureId: 2),
            compression: pmTilesCompressionGzip
        )
        let archive = try buildSyntheticArchive(
            tilesById: [lowId: tileA, spacerId: spacerTile, highId: tileB],
            bounds: Bounds(west: -180, south: -85, east: 180, north: 85),
            minZoom: 0,
            maxZoom: 12
        )

        let url = URL(string: "https://example.invalid/maps/world.pmtiles")!
        let outDir = FileManager.default.temporaryDirectory.appendingPathComponent("pmtiles-resume-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: outDir) }

        let outURL = outDir.appendingPathComponent("area.pmtiles")
        let partURL = outDir.appendingPathComponent("pending.tiles.part")
        let stateURL = outDir.appendingPathComponent("pending.resume.json")

        let failingClient = PmTilesClient(
            session: RangeArchiveProtocol.session(serving: archive, failOnSecondTileBatch: true),
            userAgent: "Wayline-Test"
        )
        do {
            _ = try await failingClient.downloadExtract(
                archiveURL: url, bounds: area, outURL: outURL, maxZoom: 12,
                partURL: partURL, resumeStateURL: stateURL
            )
            XCTFail("Expected interrupted download error")
        } catch {
            // Expected.
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: partURL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: stateURL.path))
        let firstBatchRange = RangeArchiveProtocol.recordedRangeHeaders().first { range in
            guard range.hasPrefix("bytes=") else { return false }
            let parts = range.dropFirst("bytes=".count).split(separator: "-")
            guard parts.count == 2, let start = Int(parts[0]), let end = Int(parts[1]) else { return false }
            return start > pmTilesHeaderSize && start < 70_000 && (end - start + 1) > 30
        }

        let healthyClient = PmTilesClient(
            session: RangeArchiveProtocol.session(serving: archive),
            userAgent: "Wayline-Test"
        )
        let result = try await healthyClient.downloadExtract(
            archiveURL: url, bounds: area, outURL: outURL, maxZoom: 12,
            partURL: partURL, resumeStateURL: stateURL
        )
        XCTAssertEqual(2, result.tileCount)
        if let firstBatchRange {
            XCTAssertFalse(RangeArchiveProtocol.recordedRangeHeaders().contains(firstBatchRange))
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: partURL.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: stateURL.path))
        let places = try MvtPlaceExtractor.extractFromArchive(fileURL: outURL, bounds: area)
        XCTAssertEqual(Set(["Alpha Cafe", "Beta Bistro"]), Set(places.map(\.name)))
    }

    private func tileIdForCenter(z: Int, center: LonLat) -> Int64 {
        let (xs, ys) = PmTiles.tileRangeForBounds(z: z, bounds: Bounds(west: center.lon, south: center.lat, east: center.lon, north: center.lat))
        return PmTiles.zxyToTileId(z: z, x: xs.lowerBound, y: ys.lowerBound)
    }

    private func buildSyntheticArchive(tilesById: [Int64: Data], bounds: Bounds, minZoom: Int, maxZoom: Int) throws -> Data {
        var dataBytes = Data()
        var entries: [PmTilesDirEntry] = []
        var offset: Int64 = 0
        for tileId in tilesById.keys.sorted() {
            let bytes = tilesById[tileId]!
            dataBytes.append(bytes)
            entries.append(PmTilesDirEntry(tileId: tileId, offset: offset, length: bytes.count, runLength: 1))
            offset += Int64(bytes.count)
        }
        let rootBytes = try PmTiles.serializeDirectory(entries, internalCompression: pmTilesCompressionGzip)
        let metadata = Data("{\"name\":\"synthetic\"}".utf8)
        let header = PmTilesHeader(
            rootDirOffset: Int64(pmTilesHeaderSize),
            rootDirLength: Int64(rootBytes.count),
            jsonMetadataOffset: Int64(pmTilesHeaderSize + rootBytes.count),
            jsonMetadataLength: Int64(metadata.count),
            leafDirsOffset: 0,
            leafDirsLength: 0,
            tileDataOffset: Int64(pmTilesHeaderSize + rootBytes.count + metadata.count),
            tileDataLength: Int64(dataBytes.count),
            addressedTilesCount: Int64(entries.count),
            tileEntriesCount: Int64(entries.count),
            tileContentsCount: Int64(entries.count),
            clustered: true,
            internalCompression: pmTilesCompressionGzip,
            tileCompression: pmTilesCompressionGzip,
            tileType: pmTilesTileTypeMvt,
            minZoom: minZoom,
            maxZoom: maxZoom,
            bounds: bounds,
            centerZoom: maxZoom,
            center: bounds.center
        )
        var archive = Data()
        archive.append(PmTiles.serializeHeader(header))
        archive.append(rootBytes)
        archive.append(metadata)
        archive.append(dataBytes)
        return archive
    }
}
