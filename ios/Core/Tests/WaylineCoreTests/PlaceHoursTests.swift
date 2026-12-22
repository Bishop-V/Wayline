import Foundation
import XCTest
@testable import WaylineCore

final class PlaceHoursTests: XCTestCase {
    private let calgary = TimeZone(identifier: "America/Edmonton")!

    private func at(_ text: String) -> Date { parseInstant(text)! }

    func testReturnsNilWhenZoneMissing() {
        XCTAssertNil(PlaceHours.evaluate("Mo-Fr 09:00-17:00", now: at("2026-12-14T18:00:00Z"), zone: nil))
    }

    func testEvaluatesOpenStatusAndTransitionWithinDay() throws {
        // 2026-12-14 is a Monday; 18:00 UTC is late morning in Calgary.
        let evaluated = try XCTUnwrap(PlaceHours.evaluate(
            "Mo-Fr 09:00-17:00; Sa 10:00-14:00; Su off", now: at("2026-12-14T18:00:00Z"), clock24h: false, zone: calgary
        ))
        XCTAssertTrue(evaluated.open)
        XCTAssertEqual("Closes 5 p.m.", evaluated.transition)
        XCTAssertEqual("Monday", evaluated.schedule[0].day)
        XCTAssertTrue(evaluated.schedule[0].current)
        XCTAssertEqual("9 a.m.–5 p.m.", evaluated.schedule[0].hours)
        XCTAssertEqual("Sunday", evaluated.schedule[6].day)
        XCTAssertEqual("Closed", evaluated.schedule[6].hours)
    }

    func testEvaluatesTwentyFourSevenInAnyClockFormat() throws {
        let evaluated = try XCTUnwrap(PlaceHours.evaluate("24/7", now: at("2026-12-14T18:00:00Z"), clock24h: true, zone: calgary))
        XCTAssertTrue(evaluated.open)
        XCTAssertEqual("", evaluated.transition)
        XCTAssertTrue(evaluated.schedule.allSatisfy { $0.hours == "Open 24 hours" })
    }

    func testHandlesOvernightHoursAndClosedLookahead() throws {
        // Just after midnight on Tuesday in Calgary: still inside Monday's 18:00-02:00.
        let openLate = try XCTUnwrap(PlaceHours.evaluate(
            "Mo-Sa 18:00-02:00; Su closed", now: at("2026-12-15T07:30:00Z"), clock24h: true, zone: calgary
        ))
        XCTAssertTrue(openLate.open)
        XCTAssertEqual("Closes 02:00", openLate.transition)

        // Monday morning in Calgary: opens today at 18:00.
        let closedNow = try XCTUnwrap(PlaceHours.evaluate(
            "Mo-Sa 18:00-02:00; Su closed", now: at("2026-12-14T16:00:00Z"), clock24h: true, zone: calgary
        ))
        XCTAssertFalse(closedNow.open)
        XCTAssertEqual("Opens 18:00", closedNow.transition)
    }
}
