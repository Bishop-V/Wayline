package io.github.bishop_v.wayline.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class HomeSheetTest {
    @Test
    fun nearestDetentPicksClosestStop() {
        assertEquals(SheetDetent.SMALL, SheetDetent.nearest(0.10))
        assertEquals(SheetDetent.SMALL, SheetDetent.nearest(0.30))
        assertEquals(SheetDetent.HALF, SheetDetent.nearest(0.50))
        assertEquals(SheetDetent.FULL, SheetDetent.nearest(0.80))
        assertEquals(SheetDetent.FULL, SheetDetent.nearest(1.0))
    }

    @Test
    fun snapHonoursFlingVelocityAndSlowDrags() {
        // Upward fling steps up even before crossing midpoint.
        assertEquals(SheetDetent.HALF, SheetDetent.snap(SheetDetent.SMALL, 0.22, 0.8))
        assertEquals(SheetDetent.FULL, SheetDetent.snap(SheetDetent.HALF, 0.55, 0.8))
        assertEquals(SheetDetent.FULL, SheetDetent.snap(SheetDetent.FULL, 0.92, 0.8))
        // Downward fling steps down even if close to the higher stop.
        assertEquals(SheetDetent.HALF, SheetDetent.snap(SheetDetent.FULL, 0.82, -0.8))
        assertEquals(SheetDetent.SMALL, SheetDetent.snap(SheetDetent.HALF, 0.42, -0.8))
        assertEquals(SheetDetent.SMALL, SheetDetent.snap(SheetDetent.SMALL, 0.14, -0.8))
        // Slow drag snaps to nearest stop.
        assertEquals(SheetDetent.SMALL, SheetDetent.snap(SheetDetent.HALF, 0.25, -0.2))
        assertEquals(SheetDetent.HALF, SheetDetent.snap(SheetDetent.SMALL, 0.45, 0.2))
        assertEquals(SheetDetent.FULL, SheetDetent.snap(SheetDetent.HALF, 0.78, 0.1))
    }

    @Test
    fun accessibilityCycleWrapsAroundStops() {
        assertEquals(SheetDetent.HALF, SheetDetent.SMALL.nextAccessibilityStop())
        assertEquals(SheetDetent.FULL, SheetDetent.HALF.nextAccessibilityStop())
        assertEquals(SheetDetent.SMALL, SheetDetent.FULL.nextAccessibilityStop())
    }

    @Test
    fun selectTabOpensFromSmallPreservesFullAndTogglesActiveTab() {
        val initial = HomeNavigationState()
        val youHalf = initial.selectTab(HomeTab.YOU)
        assertEquals(HomeTab.YOU, youHalf.tab)
        assertEquals(SheetDetent.HALF, youHalf.detent)

        val youFull = youHalf.copy(detent = SheetDetent.FULL)
        val contributeFull = youFull.selectTab(HomeTab.CONTRIBUTE)
        assertEquals(HomeTab.CONTRIBUTE, contributeFull.tab)
        assertEquals(SheetDetent.FULL, contributeFull.detent)

        // Re-tapping active tab collapses from HALF or FULL to SMALL, and expands SMALL to HALF.
        val collapsedFromFull = contributeFull.selectTab(HomeTab.CONTRIBUTE)
        assertEquals(SheetDetent.SMALL, collapsedFromFull.detent)
        val expandedFromSmall = collapsedFromFull.selectTab(HomeTab.CONTRIBUTE)
        assertEquals(SheetDetent.HALF, expandedFromSmall.detent)
        val collapsedFromHalf = expandedFromSmall.selectTab(HomeTab.CONTRIBUTE)
        assertEquals(SheetDetent.SMALL, collapsedFromHalf.detent)
    }

    @Test
    fun backFollowsOverlayPriorityAndPreservesUnderlyingTabAndDetent() {
        val stacked = HomeNavigationState(
            tab = HomeTab.YOU,
            detent = SheetDetent.HALF,
            searchOpen = true,
            hasPlace = true,
            hasDirections = true,
            accountOpen = true,
            offlineAreasOpen = true,
        )
        assertFalse(stacked.showsTabSheet)
        assertFalse(stacked.showsBottomBar)
        assertTrue(stacked.canGoBack)

        val r0 = stacked.back()
        assertEquals(HomeBackAction.CLOSE_OFFLINE_AREAS, r0.action)
        val r1 = r0.state.back()
        assertEquals(HomeBackAction.CLOSE_ACCOUNT, r1.action)
        val r2 = r1.state.back()
        assertEquals(HomeBackAction.CLOSE_SEARCH, r2.action)
        val r3 = r2.state.back()
        assertEquals(HomeBackAction.CLOSE_DIRECTIONS, r3.action)
        assertEquals(HomeTab.YOU, r3.state.tab)
        assertEquals(SheetDetent.HALF, r3.state.detent)

        val r4 = r3.state.back()
        assertEquals(HomeBackAction.DISMISS_PLACE, r4.action)
        assertTrue(r4.state.showsTabSheet)
        assertTrue(r4.state.showsBottomBar)
        assertEquals(HomeTab.YOU, r4.state.tab)
        assertEquals(SheetDetent.HALF, r4.state.detent)

        val r5 = r4.state.back()
        assertEquals(HomeBackAction.COLLAPSE_SHEET, r5.action)
        assertEquals(HomeTab.YOU, r5.state.tab)
        assertEquals(SheetDetent.SMALL, r5.state.detent)

        val r6 = r5.state.back()
        assertEquals(HomeBackAction.RETURN_TO_EXPLORE, r6.action)
        assertEquals(HomeTab.EXPLORE, r6.state.tab)
        assertEquals(SheetDetent.SMALL, r6.state.detent)
        assertFalse(r6.state.canGoBack)

        val r7 = r6.state.back()
        assertEquals(HomeBackAction.EXIT_APP, r7.action)
    }

    @Test
    fun chromeVisibilityFollowsActiveSheetDetent() {
        val home = HomeNavigationState()
        assertEquals(SheetDetent.SMALL, home.activeSheetDetent)
        assertTrue(home.showsMapFabs)
        assertTrue(home.showsTopSearchChrome)
        assertTrue(home.showsCategoryChips)
        assertFalse(home.searchBarShowsBack)

        val homeFull = home.copy(detent = SheetDetent.FULL)
        assertFalse(homeFull.showsMapFabs)
        assertFalse(homeFull.showsTopSearchChrome)
        assertFalse(homeFull.showsCategoryChips)

        val resultsHalf = home.copy(hasSearchResults = true, resultsDetent = SheetDetent.HALF)
        assertEquals(SheetDetent.HALF, resultsHalf.activeSheetDetent)
        assertTrue(resultsHalf.showsMapFabs)
        assertTrue(resultsHalf.showsTopSearchChrome)
        assertFalse(resultsHalf.showsCategoryChips)
        assertTrue(resultsHalf.searchBarShowsBack)

        val resultsFull = resultsHalf.copy(resultsDetent = SheetDetent.FULL)
        assertFalse(resultsFull.showsMapFabs)
        assertFalse(resultsFull.showsTopSearchChrome)

        val placeHalf = home.copy(hasPlace = true, placeDetent = SheetDetent.HALF)
        assertEquals(SheetDetent.HALF, placeHalf.activeSheetDetent)
        assertTrue(placeHalf.showsMapFabs)
        assertTrue(placeHalf.showsTopSearchChrome)
        assertFalse(placeHalf.showsCategoryChips)
        assertFalse(placeHalf.searchBarShowsBack)

        val placeFull = placeHalf.copy(placeDetent = SheetDetent.FULL)
        assertFalse(placeFull.showsMapFabs)
        assertFalse(placeFull.showsTopSearchChrome)

        val directionsFull = home.copy(hasDirections = true, directionsDetent = SheetDetent.FULL)
        assertEquals(SheetDetent.FULL, directionsFull.activeSheetDetent)
        assertFalse(directionsFull.showsMapFabs)
        assertFalse(directionsFull.showsTopSearchChrome)
        assertFalse(directionsFull.showsCategoryChips)
    }

    @Test
    fun backCollapsesFullOverlaySheetsBeforeDismissing() {
        val fullPlace = HomeNavigationState(hasPlace = true, placeDetent = SheetDetent.FULL)
        val p1 = fullPlace.back()
        assertEquals(HomeBackAction.COLLAPSE_OVERLAY_SHEET, p1.action)
        assertEquals(SheetDetent.HALF, p1.state.placeDetent)
        assertTrue(p1.state.hasPlace)
        val p2 = p1.state.back()
        assertEquals(HomeBackAction.DISMISS_PLACE, p2.action)
        assertFalse(p2.state.hasPlace)

        val fullResults = HomeNavigationState(hasSearchResults = true, resultsDetent = SheetDetent.FULL)
        val s1 = fullResults.back()
        assertEquals(HomeBackAction.COLLAPSE_OVERLAY_SHEET, s1.action)
        assertEquals(SheetDetent.HALF, s1.state.resultsDetent)
        val s2 = s1.state.back()
        assertEquals(HomeBackAction.CLEAR_SEARCH_RESULTS, s2.action)

        val fullDirections = HomeNavigationState(hasDirections = true, directionsDetent = SheetDetent.FULL)
        val d1 = fullDirections.back()
        assertEquals(HomeBackAction.COLLAPSE_OVERLAY_SHEET, d1.action)
        assertEquals(SheetDetent.HALF, d1.state.directionsDetent)
        val d2 = d1.state.back()
        assertEquals(HomeBackAction.CLOSE_DIRECTIONS, d2.action)
    }

    @Test
    fun pinFrameBoundsScalesWithLatitudeAndClamps() {
        val equator = PlaceFrame.pinFrameBounds(LonLat(0.0, 0.0), halfSpanDegrees = 0.01)
        assertEquals(-0.01, equator.south, 1e-6)
        assertEquals(0.01, equator.north, 1e-6)
        assertEquals(-0.01, equator.west, 1e-6)
        assertEquals(0.01, equator.east, 1e-6)

        val highLat = PlaceFrame.pinFrameBounds(LonLat(10.0, 60.0), halfSpanDegrees = 0.01)
        assertEquals(59.99, highLat.south, 1e-6)
        assertEquals(60.01, highLat.north, 1e-6)
        // cos(60°) = 0.5, so lonDelta doubles to keep the frame visually balanced.
        assertEquals(9.98, highLat.west, 1e-4)
        assertEquals(10.02, highLat.east, 1e-4)

        val edge = PlaceFrame.pinFrameBounds(LonLat(179.999, 84.999), halfSpanDegrees = 0.01)
        assertEquals(180.0, edge.east, 1e-6)
        assertEquals(85.0, edge.north, 1e-6)
    }
}
