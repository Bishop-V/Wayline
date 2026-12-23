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

    func testNamesTheZonesOfATripBetweenClocks() throws {
        let start = try XCTUnwrap(parseInstant("2026-12-10T09:31:00Z"))
        let end = try XCTUnwrap(parseInstant("2026-12-10T11:57:00Z"))
        let london = try XCTUnwrap(TimeZone(identifier: "Europe/London"))
        let paris = try XCTUnwrap(TimeZone(identifier: "Europe/Paris"))
        let berlin = try XCTUnwrap(TimeZone(identifier: "Europe/Berlin"))
        let locale = Locale(identifier: "en_US")
        let across = Format.tripTimes(start: start, startZone: london, end: end, endZone: paris, locale: locale)
        XCTAssertNotNil(across.range(of: #"^9:31\sAM GMT – 12:57\sPM (CET|GMT\+1)$"#, options: .regularExpression), across)
        // Two zones on the same clock read as one.
        XCTAssertEqual("10:31 AM – 12:57 PM", Format.tripTimes(start: start, startZone: paris, end: end, endZone: berlin, locale: locale))
    }
}
