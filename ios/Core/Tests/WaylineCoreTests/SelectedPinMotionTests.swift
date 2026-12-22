import XCTest
@testable import WaylineCore

final class SelectedPinMotionTests: XCTestCase {
    func testGrowsFromNothingPastFullSizeAndSettles() {
        XCTAssertEqual(0, SelectedPinMotion.growScale(0))
        XCTAssertEqual(SelectedPinMotion.overshoot, SelectedPinMotion.growScale(0.6), accuracy: 0.001)
        XCTAssertEqual(1, SelectedPinMotion.growScale(1), accuracy: 0.001)
        let sizes = (0...100).map { SelectedPinMotion.growScale(Float($0) / 100) }
        XCTAssertTrue(sizes.allSatisfy { $0 >= 0 && $0 <= SelectedPinMotion.overshoot + 0.001 })
    }

    func testFadesInEarlyAndShrinksToNothing() {
        XCTAssertEqual(1, SelectedPinMotion.growOpacity(0.15), accuracy: 0.001)
        XCTAssertEqual(1, SelectedPinMotion.shrinkScale(0))
        XCTAssertEqual(0, SelectedPinMotion.shrinkScale(1), accuracy: 0.001)
        XCTAssertGreaterThan(SelectedPinMotion.shrinkScale(0.5), 0.5, "shrinking starts slowly, like CSS ease-in")
    }

    func testMatchesCssEaseCurves() {
        // CSS's ease-in-out, cubic-bezier(0.42, 0, 0.58, 1), passes through its middle.
        XCTAssertEqual(0.5, SelectedPinMotion.cubicBezier(0.42, 0, 0.58, 1, 0.5), accuracy: 0.001)
    }
}
