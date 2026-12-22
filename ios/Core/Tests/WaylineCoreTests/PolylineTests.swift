import XCTest
@testable import WaylineCore

final class PolylineTests: XCTestCase {
    private func assertNear(_ expected: LonLat, _ actual: LonLat, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(expected.lon, actual.lon, accuracy: 1e-9, file: file, line: line)
        XCTAssertEqual(expected.lat, actual.lat, accuracy: 1e-9, file: file, line: line)
    }

    func testDecodesGoogleExampleAtFiveDigits() throws {
        let points = try Polyline.decode("_p~iF~ps|U_ulLnnqC_mqNvxq`@", precision: 5)
        XCTAssertEqual(3, points.count)
        assertNear(LonLat(-120.2, 38.5), points[0])
        assertNear(LonLat(-120.95, 40.7), points[1])
        assertNear(LonLat(-126.453, 43.252), points[2])
    }

    func testStopsAtTheGivenLength() throws {
        XCTAssertEqual(2, try Polyline.decode("_p~iF~ps|U_ulLnnqC_mqNvxq`@", precision: 5, length: 2).count)
    }

    func testRejectsBrokenGeometry() {
        XCTAssertThrowsError(try Polyline.decode("_p~iF~ps|U_", precision: 5))
    }
}
