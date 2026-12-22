import Foundation
import XCTest
@testable import WaylineCore

final class FormatTests: XCTestCase {
    func testDurations() {
        XCTAssertEqual("1 min", Format.duration(20))
        XCTAssertEqual("12 min", Format.duration(12 * 60 + 10))
        XCTAssertEqual("1 hr", Format.duration(3600))
        XCTAssertEqual("2 hr 5 min", Format.duration(2 * 3600 + 5 * 60))
    }

    func testDistances() {
        XCTAssertEqual("850 m", Format.distance(847))
        XCTAssertEqual("1.2 km", Format.distance(1_234))
        XCTAssertEqual("15 km", Format.distance(14_620))
    }

    func testClockTimes() {
        XCTAssertEqual("5:07 PM", Format.clock("2026-12-10T23:07:00Z", zone: TimeZone(identifier: "Etc/GMT+6")!, locale: Locale(identifier: "en_US")))
    }
}
