import XCTest
@testable import WaylineCore

final class MvtPlaceExtractorTests: XCTestCase {
    func testDecodesPoiAndPlacePointsWithAccurateCoordinates() {
        let rawTile = MvtPlaceExtractor.encodeSinglePointTile(
            layerName: "pois",
            name: "Café Florian",
            kind: "cafe",
            px: 2048,
            py: 2048,
            extent: 4096,
            featureId: 777
        )
        let decoded = MvtPlaceExtractor.decodeTile(rawTile, z: 0, tileX: 0, tileY: 0)
        XCTAssertEqual(1, decoded.count)
        let place = decoded[0]
        XCTAssertEqual("Café Florian", place.name)
        XCTAssertEqual("cafe", place.kind)
        // Center of tile (0,0) at z=0 is (lon=0, lat=0).
        XCTAssertLessThan(abs(place.point.lon), 0.001)
        XCTAssertLessThan(abs(place.point.lat), 0.001)
    }

    func testABrokenTileDoesNotStopTheApp() {
        // A layer that says it is longer than any number of bytes, and one cut off halfway.
        let huge = Data([0x1A, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, 0x0A])
        XCTAssertTrue(MvtPlaceExtractor.decodeTile(huge, z: 10, tileX: 1, tileY: 1).isEmpty)
        let good = MvtPlaceExtractor.encodeSinglePointTile(layerName: "pois", name: "Cafe", kind: "cafe", px: 1, py: 1)
        for length in 0..<good.count {
            _ = MvtPlaceExtractor.decodeTile(Data(good.prefix(length)), z: 10, tileX: 1, tileY: 1)
        }
    }

    func testIgnoresUnknownVectorLayers() {
        let rawTile = MvtPlaceExtractor.encodeSinglePointTile(
            layerName: "roads",
            name: "Highway 1",
            kind: "highway",
            px: 1000,
            py: 1000
        )
        let decoded = MvtPlaceExtractor.decodeTile(rawTile, z: 10, tileX: 10, tileY: 10)
        XCTAssertTrue(decoded.isEmpty)
    }
}
