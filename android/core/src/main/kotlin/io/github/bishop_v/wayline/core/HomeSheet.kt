package io.github.bishop_v.wayline.core

import kotlin.math.abs

/** The three bottom-bar tabs on the home screen, matching Google Maps' Explore / You / Contribute layout. */
enum class HomeTab(val title: String) {
    EXPLORE("Explore"),
    YOU("You"),
    CONTRIBUTE("Contribute"),
}

/**
 * The three stopping heights for the draggable home tab sheet, as fractions of the available screen height.
 * `SMALL` docks above the bottom bar; `FULL` leaves a thin strip of the live map visible behind the status bar.
 */
enum class SheetDetent(val fraction: Double) {
    SMALL(0.16),
    HALF(0.48),
    FULL(0.90);

    fun higher(): SheetDetent = when (this) {
        SMALL -> HALF
        HALF -> FULL
        FULL -> FULL
    }

    fun lower(): SheetDetent = when (this) {
        SMALL -> SMALL
        HALF -> SMALL
        FULL -> HALF
    }

    /** Cycles through stopping heights so screen-reader users can move the sheet with a single tap. */
    fun nextAccessibilityStop(): SheetDetent = when (this) {
        SMALL -> HALF
        HALF -> FULL
        FULL -> SMALL
    }

    companion object {
        const val FLING_VELOCITY_THRESHOLD = 0.6

        /** Returns the detent closest to [fraction]. */
        fun nearest(fraction: Double): SheetDetent =
            entries.minBy { abs(it.fraction - fraction) }

        /**
         * Resolves the resting detent after a drag finishes at [fraction] with upward velocity
         * [velocityFractionPerSec] (in screen-heights per second; positive means dragging up).
         */
        fun snap(current: SheetDetent, fraction: Double, velocityFractionPerSec: Double): SheetDetent {
            if (velocityFractionPerSec >= FLING_VELOCITY_THRESHOLD) {
                if (fraction > current.fraction) {
                    return entries.firstOrNull { it.fraction > current.fraction } ?: FULL
                }
                return current.higher()
            }
            if (velocityFractionPerSec <= -FLING_VELOCITY_THRESHOLD) {
                return current.lower()
            }
            return nearest(fraction)
        }
    }
}

enum class HomeBackAction {
    CLOSE_OFFLINE_AREAS,
    CLOSE_ACCOUNT,
    END_GUIDANCE,
    CLOSE_SEARCH,
    CLOSE_DIRECTIONS,
    DISMISS_PLACE,
    CLEAR_SEARCH_RESULTS,
    COLLAPSE_SHEET,
    RETURN_TO_EXPLORE,
    EXIT_APP,
}

data class HomeBackResult(
    val state: HomeNavigationState,
    val action: HomeBackAction,
)

/**
 * Navigation state for the home screen, bottom tabs, draggable sheet and overlays.
 * Mirrored in the iOS core package so both apps share the same tabs, sheet heights and Back behaviour.
 */
data class HomeNavigationState(
    val tab: HomeTab = HomeTab.EXPLORE,
    val detent: SheetDetent = SheetDetent.SMALL,
    val searchOpen: Boolean = false,
    val hasPlace: Boolean = false,
    val hasDirections: Boolean = false,
    val hasGuidance: Boolean = false,
    val hasSearchResults: Boolean = false,
    val accountOpen: Boolean = false,
    val offlineAreasOpen: Boolean = false,
) {
    val showsTabSheet: Boolean get() = !searchOpen && !hasPlace && !hasDirections && !hasGuidance && !hasSearchResults
    val showsBottomBar: Boolean get() = !searchOpen && !hasPlace && !hasDirections && !hasGuidance && !hasSearchResults
    val canGoBack: Boolean
        get() = offlineAreasOpen || accountOpen || hasGuidance || searchOpen || hasDirections || hasPlace || hasSearchResults || detent != SheetDetent.SMALL || tab != HomeTab.EXPLORE

    fun selectTab(next: HomeTab): HomeNavigationState {
        val nextDetent = if (next == tab) {
            if (detent == SheetDetent.SMALL) SheetDetent.HALF else SheetDetent.SMALL
        } else {
            if (detent == SheetDetent.SMALL) SheetDetent.HALF else detent
        }
        return copy(tab = next, detent = nextDetent, accountOpen = false)
    }

    fun back(): HomeBackResult = when {
        offlineAreasOpen -> HomeBackResult(copy(offlineAreasOpen = false), HomeBackAction.CLOSE_OFFLINE_AREAS)
        accountOpen -> HomeBackResult(copy(accountOpen = false), HomeBackAction.CLOSE_ACCOUNT)
        hasGuidance -> HomeBackResult(copy(hasGuidance = false), HomeBackAction.END_GUIDANCE)
        searchOpen -> HomeBackResult(copy(searchOpen = false), HomeBackAction.CLOSE_SEARCH)
        hasDirections -> HomeBackResult(copy(hasDirections = false), HomeBackAction.CLOSE_DIRECTIONS)
        hasPlace -> HomeBackResult(copy(hasPlace = false), HomeBackAction.DISMISS_PLACE)
        hasSearchResults -> HomeBackResult(copy(hasSearchResults = false), HomeBackAction.CLEAR_SEARCH_RESULTS)
        detent != SheetDetent.SMALL -> HomeBackResult(copy(detent = SheetDetent.SMALL), HomeBackAction.COLLAPSE_SHEET)
        tab != HomeTab.EXPLORE -> HomeBackResult(copy(tab = HomeTab.EXPLORE, detent = SheetDetent.SMALL), HomeBackAction.RETURN_TO_EXPLORE)
        else -> HomeBackResult(this, HomeBackAction.EXIT_APP)
    }
}
