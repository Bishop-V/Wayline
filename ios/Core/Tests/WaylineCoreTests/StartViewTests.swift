import XCTest
@testable import WaylineCore

final class StartViewTests: XCTestCase {
    // Points inside whatever the region covers, so the test holds for any city.
    private let region = Region(RegionConfig(
        id: "test", name: "Test", timeZone: "UTC", center: [10, 50],
        mapBounds: [9, 49, 11, 51], minZoom: 8, maxZoom: 18, coverage: [], archive: "test.pmtiles"
    ))
    private let here = LonLat(9.5, 49.5)
    private let there = LonLat(10.5, 50.5)

    func testOpensAtTheLastKnownPosition() {
        XCTAssertEqual(StartView(center: here, zoom: StartViews.locationZoom), StartViews.choose(region: region, lastLocation: here, savedView: StartView(center: there, zoom: 9)))
    }

    func testOpensWhereTheMapWasLeftWithoutALocation() {
        XCTAssertEqual(StartView(center: there, zoom: 9), StartViews.choose(region: region, lastLocation: nil, savedView: StartView(center: there, zoom: 9)))
    }

    func testSkipsPointsOffTheMap() {
        let far = LonLat(-120, 49)
        XCTAssertEqual(StartView(center: region.center, zoom: StartViews.defaultZoom), StartViews.choose(region: region, lastLocation: far, savedView: StartView(center: far, zoom: 12)))
    }

    func testFarMovesJump() {
        XCTAssertTrue(StartViews.tooFarToAnimate(distancePx: 200, viewportPx: 1000, zoomChange: 11))
        XCTAssertTrue(StartViews.tooFarToAnimate(distancePx: 4000, viewportPx: 1000, zoomChange: 0))
        XCTAssertFalse(StartViews.tooFarToAnimate(distancePx: 300, viewportPx: 1000, zoomChange: 2))
    }
}
