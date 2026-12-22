import Foundation
import XCTest
@testable import WaylineCore

final class NativeStyleTests: XCTestCase {
    func testPointsTheBundledStyleAtTheServer() throws {
        let file = repositoryRoot.appendingPathComponent("android/app/src/main/assets/styles/light.json")
        let style = try String(contentsOf: file, encoding: .utf8)
        let resolved = NativeStyle.resolve(style, serverBase: "https://example.org/wayline", archive: "https://example.org/wayline/maps/calgary.abc.pmtiles")
        XCTAssertFalse(resolved.contains("wayline.invalid"))
        XCTAssertTrue(resolved.contains("\"pmtiles://https://example.org/wayline/maps/calgary.abc.pmtiles\""))
        XCTAssertTrue(resolved.contains("\"https://example.org/wayline/maps/sprites/light\""))
        XCTAssertTrue(resolved.contains("https://example.org/wayline/maps/fonts/{fontstack}/{range}.pbf"))
    }

    func testReplacesOnlyTheArchiveUrl() {
        let style = #"{"sources":{"basemap":{"url":"pmtiles://https://wayline.invalid/maps/calgary.pmtiles"}},"sprite":"https://wayline.invalid/maps/sprites/dark"}"#
        XCTAssertEqual(
            #"{"sources":{"basemap":{"url":"pmtiles://https://a.test/maps/x.pmtiles"}},"sprite":"https://a.test/maps/sprites/dark"}"#,
            NativeStyle.resolve(style, serverBase: "https://a.test/", archive: "https://a.test/maps/x.pmtiles")
        )
    }
}
