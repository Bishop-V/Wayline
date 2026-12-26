import XCTest
@testable import WaylineCore

final class HomeSheetTests: XCTestCase {
    func testNearestDetentPicksClosestStop() {
        XCTAssertEqual(SheetDetent.small, SheetDetent.nearest(fraction: 0.10))
        XCTAssertEqual(SheetDetent.small, SheetDetent.nearest(fraction: 0.30))
        XCTAssertEqual(SheetDetent.half, SheetDetent.nearest(fraction: 0.50))
        XCTAssertEqual(SheetDetent.full, SheetDetent.nearest(fraction: 0.80))
        XCTAssertEqual(SheetDetent.full, SheetDetent.nearest(fraction: 1.0))
    }

    func testSnapHonoursFlingVelocityAndSlowDrags() {
        // Upward fling steps up even before crossing midpoint.
        XCTAssertEqual(SheetDetent.half, SheetDetent.snap(current: .small, fraction: 0.22, velocityFractionPerSec: 0.8))
        XCTAssertEqual(SheetDetent.full, SheetDetent.snap(current: .half, fraction: 0.55, velocityFractionPerSec: 0.8))
        XCTAssertEqual(SheetDetent.full, SheetDetent.snap(current: .full, fraction: 0.92, velocityFractionPerSec: 0.8))
        // Downward fling steps down even if close to the higher stop.
        XCTAssertEqual(SheetDetent.half, SheetDetent.snap(current: .full, fraction: 0.82, velocityFractionPerSec: -0.8))
        XCTAssertEqual(SheetDetent.small, SheetDetent.snap(current: .half, fraction: 0.42, velocityFractionPerSec: -0.8))
        XCTAssertEqual(SheetDetent.small, SheetDetent.snap(current: .small, fraction: 0.14, velocityFractionPerSec: -0.8))
        // Slow drag snaps to nearest stop.
        XCTAssertEqual(SheetDetent.small, SheetDetent.snap(current: .half, fraction: 0.25, velocityFractionPerSec: -0.2))
        XCTAssertEqual(SheetDetent.half, SheetDetent.snap(current: .small, fraction: 0.45, velocityFractionPerSec: 0.2))
        XCTAssertEqual(SheetDetent.full, SheetDetent.snap(current: .half, fraction: 0.78, velocityFractionPerSec: 0.1))
    }

    func testAccessibilityCycleWrapsAroundStops() {
        XCTAssertEqual(SheetDetent.half, SheetDetent.small.nextAccessibilityStop())
        XCTAssertEqual(SheetDetent.full, SheetDetent.half.nextAccessibilityStop())
        XCTAssertEqual(SheetDetent.small, SheetDetent.full.nextAccessibilityStop())
    }

    func testSelectTabOpensFromSmallPreservesFullAndTogglesActiveTab() {
        let initial = HomeNavigationState()
        let youHalf = initial.selectTab(.you)
        XCTAssertEqual(HomeTab.you, youHalf.tab)
        XCTAssertEqual(SheetDetent.half, youHalf.detent)

        var youFull = youHalf
        youFull.detent = .full
        let contributeFull = youFull.selectTab(.contribute)
        XCTAssertEqual(HomeTab.contribute, contributeFull.tab)
        XCTAssertEqual(SheetDetent.full, contributeFull.detent)

        // Re-tapping active tab collapses from half or full to small, and expands small to half.
        let collapsedFromFull = contributeFull.selectTab(.contribute)
        XCTAssertEqual(SheetDetent.small, collapsedFromFull.detent)
        let expandedFromSmall = collapsedFromFull.selectTab(.contribute)
        XCTAssertEqual(SheetDetent.half, expandedFromSmall.detent)
        let collapsedFromHalf = expandedFromSmall.selectTab(.contribute)
        XCTAssertEqual(SheetDetent.small, collapsedFromHalf.detent)
    }

    func testBackFollowsOverlayPriorityAndPreservesUnderlyingTabAndDetent() {
        let stacked = HomeNavigationState(
            tab: .you,
            detent: .half,
            searchOpen: true,
            hasPlace: true,
            hasDirections: true,
            accountOpen: true,
            offlineAreasOpen: true
        )
        XCTAssertFalse(stacked.showsTabSheet)
        XCTAssertFalse(stacked.showsBottomBar)
        XCTAssertTrue(stacked.canGoBack)

        let r0 = stacked.back()
        XCTAssertEqual(HomeBackAction.closeOfflineAreas, r0.action)
        let r1 = r0.state.back()
        XCTAssertEqual(HomeBackAction.closeAccount, r1.action)
        let r2 = r1.state.back()
        XCTAssertEqual(HomeBackAction.closeSearch, r2.action)
        let r3 = r2.state.back()
        XCTAssertEqual(HomeBackAction.closeDirections, r3.action)
        XCTAssertEqual(HomeTab.you, r3.state.tab)
        XCTAssertEqual(SheetDetent.half, r3.state.detent)

        let r4 = r3.state.back()
        XCTAssertEqual(HomeBackAction.dismissPlace, r4.action)
        XCTAssertTrue(r4.state.showsTabSheet)
        XCTAssertTrue(r4.state.showsBottomBar)
        XCTAssertEqual(HomeTab.you, r4.state.tab)
        XCTAssertEqual(SheetDetent.half, r4.state.detent)

        let r5 = r4.state.back()
        XCTAssertEqual(HomeBackAction.collapseSheet, r5.action)
        XCTAssertEqual(HomeTab.you, r5.state.tab)
        XCTAssertEqual(SheetDetent.small, r5.state.detent)

        let r6 = r5.state.back()
        XCTAssertEqual(HomeBackAction.returnToExplore, r6.action)
        XCTAssertEqual(HomeTab.explore, r6.state.tab)
        XCTAssertEqual(SheetDetent.small, r6.state.detent)
        XCTAssertFalse(r6.state.canGoBack)

        let r7 = r6.state.back()
        XCTAssertEqual(HomeBackAction.exitApp, r7.action)
    }

    func testChromeVisibilityFollowsActiveSheetDetent() {
        let home = HomeNavigationState()
        XCTAssertEqual(SheetDetent.small, home.activeSheetDetent)
        XCTAssertTrue(home.showsMapFabs)
        XCTAssertTrue(home.showsTopSearchChrome)
        XCTAssertTrue(home.showsCategoryChips)
        XCTAssertFalse(home.searchBarShowsBack)

        var homeFull = home
        homeFull.detent = .full
        XCTAssertFalse(homeFull.showsMapFabs)
        XCTAssertFalse(homeFull.showsTopSearchChrome)
        XCTAssertFalse(homeFull.showsCategoryChips)

        var resultsHalf = home
        resultsHalf.hasSearchResults = true
        resultsHalf.resultsDetent = .half
        XCTAssertEqual(SheetDetent.half, resultsHalf.activeSheetDetent)
        XCTAssertTrue(resultsHalf.showsMapFabs)
        XCTAssertTrue(resultsHalf.showsTopSearchChrome)
        XCTAssertFalse(resultsHalf.showsCategoryChips)
        XCTAssertTrue(resultsHalf.searchBarShowsBack)

        var resultsFull = resultsHalf
        resultsFull.resultsDetent = .full
        XCTAssertFalse(resultsFull.showsMapFabs)
        XCTAssertFalse(resultsFull.showsTopSearchChrome)

        var placeHalf = home
        placeHalf.hasPlace = true
        placeHalf.placeDetent = .half
        XCTAssertEqual(SheetDetent.half, placeHalf.activeSheetDetent)
        XCTAssertTrue(placeHalf.showsMapFabs)
        XCTAssertTrue(placeHalf.showsTopSearchChrome)
        XCTAssertFalse(placeHalf.showsCategoryChips)
        XCTAssertFalse(placeHalf.searchBarShowsBack)

        var placeFull = placeHalf
        placeFull.placeDetent = .full
        XCTAssertFalse(placeFull.showsMapFabs)
        XCTAssertFalse(placeFull.showsTopSearchChrome)

        var directionsFull = home
        directionsFull.hasDirections = true
        directionsFull.directionsDetent = .full
        XCTAssertEqual(SheetDetent.full, directionsFull.activeSheetDetent)
        XCTAssertFalse(directionsFull.showsMapFabs)
        XCTAssertFalse(directionsFull.showsTopSearchChrome)
        XCTAssertFalse(directionsFull.showsCategoryChips)
    }

    func testBackCollapsesFullOverlaySheetsBeforeDismissing() {
        let fullPlace = HomeNavigationState(hasPlace: true, placeDetent: .full)
        let p1 = fullPlace.back()
        XCTAssertEqual(HomeBackAction.collapseOverlaySheet, p1.action)
        XCTAssertEqual(SheetDetent.half, p1.state.placeDetent)
        XCTAssertTrue(p1.state.hasPlace)
        let p2 = p1.state.back()
        XCTAssertEqual(HomeBackAction.dismissPlace, p2.action)
        XCTAssertFalse(p2.state.hasPlace)

        let fullResults = HomeNavigationState(hasSearchResults: true, resultsDetent: .full)
        let s1 = fullResults.back()
        XCTAssertEqual(HomeBackAction.collapseOverlaySheet, s1.action)
        XCTAssertEqual(SheetDetent.half, s1.state.resultsDetent)
        let s2 = s1.state.back()
        XCTAssertEqual(HomeBackAction.clearSearchResults, s2.action)

        let fullDirections = HomeNavigationState(hasDirections: true, directionsDetent: .full)
        let d1 = fullDirections.back()
        XCTAssertEqual(HomeBackAction.collapseOverlaySheet, d1.action)
        XCTAssertEqual(SheetDetent.half, d1.state.directionsDetent)
        let d2 = d1.state.back()
        XCTAssertEqual(HomeBackAction.closeDirections, d2.action)
    }

    func testPinFrameBoundsScalesWithLatitudeAndClamps() {
        let equator = PlaceFrame.pinFrameBounds(point: LonLat(0.0, 0.0), halfSpanDegrees: 0.01)
        XCTAssertEqual(equator.south, -0.01, accuracy: 1e-6)
        XCTAssertEqual(equator.north, 0.01, accuracy: 1e-6)
        XCTAssertEqual(equator.west, -0.01, accuracy: 1e-6)
        XCTAssertEqual(equator.east, 0.01, accuracy: 1e-6)

        let highLat = PlaceFrame.pinFrameBounds(point: LonLat(10.0, 60.0), halfSpanDegrees: 0.01)
        XCTAssertEqual(highLat.south, 59.99, accuracy: 1e-6)
        XCTAssertEqual(highLat.north, 60.01, accuracy: 1e-6)
        XCTAssertEqual(highLat.west, 9.98, accuracy: 1e-4)
        XCTAssertEqual(highLat.east, 10.02, accuracy: 1e-4)

        let edge = PlaceFrame.pinFrameBounds(point: LonLat(179.999, 84.999), halfSpanDegrees: 0.01)
        XCTAssertEqual(edge.east, 180.0, accuracy: 1e-6)
        XCTAssertEqual(edge.north, 85.0, accuracy: 1e-6)
    }
}
