import Foundation
import XCTest
@testable import WaylineCore

final class RegionTests: XCTestCase {
    // The app ships the web app's own config/region.json, so test against the real file.
    private func loadRegion() throws -> Region {
        try Region.parse(Data(contentsOf: repositoryRoot.appendingPathComponent("config/region.json")))
    }

    func testReadsTheWebAppsRegion() throws {
        let region = try loadRegion()
        XCTAssertFalse(region.name.trimmingCharacters(in: .whitespaces).isEmpty)
        XCTAssertTrue(region.onMap(region.center))
        XCTAssertFalse(region.onMap(LonLat(0, 0)))
        XCTAssertTrue(region.config.archive.hasSuffix(".pmtiles"))
    }

    func testFindsCoverageByService() {
        let config = RegionConfig(
            id: "test", name: "Test", timeZone: "UTC", center: [0.5, 0.5], mapBounds: [0, 0, 3, 1],
            minZoom: 5, maxZoom: 15,
            coverage: [
                CoverageArea(id: "a", name: "Alpha", bounds: [0, 0, 1, 1], services: [.search, .transit]),
                CoverageArea(id: "b", name: "Beta", bounds: [2, 0, 3, 1], services: [.search]),
            ],
            archive: "test.pmtiles"
        )
        let test = Region(config)
        XCTAssertEqual("Alpha", test.coverageAt(LonLat(0.5, 0.5), .transit)?.name)
        XCTAssertNil(test.coverageAt(LonLat(2.5, 0.5), .transit))
        XCTAssertEqual("Alpha and Beta", test.coverageNames(.search))
    }

    func testUsesTheFixedTimeZoneFromItsStartDate() throws {
        let region = try loadRegion()
        guard let fixed = region.config.fixedTimeZone, let from = parseInstant(fixed.from) else { return }
        XCTAssertEqual(fixed.id, region.zoneAt(from).identifier)
        XCTAssertEqual(region.config.timeZone, region.zoneAt(from.addingTimeInterval(-1)).identifier)
    }

    func testUsesAStopsOwnTimeZone() throws {
        let region = try loadRegion()
        let now = try XCTUnwrap(parseInstant("2026-12-10T12:00:00Z"))
        XCTAssertEqual("Asia/Tokyo", region.zoneAt(now, timeZone: "Asia/Tokyo").identifier)
        for zone in [nil, region.config.timeZone, "Not/AZone"] {
            XCTAssertEqual(region.zoneAt(now), region.zoneAt(now, timeZone: zone))
        }
    }
}
