import Foundation

/// The three bottom-bar tabs on the home screen, matching Google Maps' Explore / You / Contribute layout.
public enum HomeTab: String, CaseIterable, Equatable, Hashable, Sendable {
    case explore
    case you
    case contribute

    public var title: String {
        switch self {
        case .explore: return "Explore"
        case .you: return "You"
        case .contribute: return "Contribute"
        }
    }
}

/// The three stopping heights for the draggable home tab sheet, as fractions of the available screen height.
/// `small` docks above the bottom bar; `full` leaves a thin strip of the live map visible behind the status bar.
public enum SheetDetent: Double, CaseIterable, Equatable, Hashable, Sendable {
    case small = 0.16
    case half = 0.48
    case full = 0.90

    public static let flingVelocityThreshold: Double = 0.6

    public var fraction: Double { rawValue }

    public func higher() -> SheetDetent {
        switch self {
        case .small: return .half
        case .half: return .full
        case .full: return .full
        }
    }

    public func lower() -> SheetDetent {
        switch self {
        case .small: return .small
        case .half: return .small
        case .full: return .half
        }
    }

    /// Cycles through stopping heights so screen-reader users can move the sheet with a single tap.
    public func nextAccessibilityStop() -> SheetDetent {
        switch self {
        case .small: return .half
        case .half: return .full
        case .full: return .small
        }
    }

    /// Returns the detent closest to `fraction`.
    public static func nearest(fraction: Double) -> SheetDetent {
        allCases.min { abs($0.fraction - fraction) < abs($1.fraction - fraction) } ?? .small
    }

    /// Resolves the resting detent after a drag finishes at `fraction` with upward velocity
    /// `velocityFractionPerSec` (in screen-heights per second; positive means dragging up).
    public static func snap(current: SheetDetent, fraction: Double, velocityFractionPerSec: Double) -> SheetDetent {
        if velocityFractionPerSec >= flingVelocityThreshold {
            if fraction > current.fraction {
                return allCases.first { $0.fraction > current.fraction } ?? .full
            }
            return current.higher()
        }
        if velocityFractionPerSec <= -flingVelocityThreshold {
            return current.lower()
        }
        return nearest(fraction: fraction)
    }
}

/// Shared camera framing helper for keeping a selected pin centred in the visible map area above a sheet.
public enum PlaceFrame {
    public static func pinFrameBounds(point: LonLat, halfSpanDegrees: Double = 0.0025) -> Bounds {
        let latDelta = abs(halfSpanDegrees)
        let cosLat = max(0.1, cos(point.lat * .pi / 180.0))
        let lonDelta = latDelta / cosLat
        return Bounds(
            west: min(max(point.lon - lonDelta, -180.0), 180.0),
            south: min(max(point.lat - latDelta, -85.0), 85.0),
            east: min(max(point.lon + lonDelta, -180.0), 180.0),
            north: min(max(point.lat + latDelta, -85.0), 85.0)
        )
    }
}

public enum HomeBackAction: Equatable, Sendable {
    case closeOfflineAreas
    case closeAccount
    case endGuidance
    case closeSearch
    case collapseOverlaySheet
    case closeDirections
    case dismissPlace
    case clearSearchResults
    case collapseSheet
    case returnToExplore
    case exitApp
}

public struct HomeBackResult: Equatable, Sendable {
    public let state: HomeNavigationState
    public let action: HomeBackAction

    public init(state: HomeNavigationState, action: HomeBackAction) {
        self.state = state
        self.action = action
    }
}

/// Navigation state for the home screen, bottom tabs, draggable sheet and overlays.
/// Mirrored from `android/core`'s `HomeSheet.kt` so both apps share the same tabs, sheet heights and Back behaviour.
public struct HomeNavigationState: Equatable, Sendable {
    public var tab: HomeTab
    public var detent: SheetDetent
    public var searchOpen: Bool
    public var hasPlace: Bool
    public var hasDirections: Bool
    public var hasGuidance: Bool
    public var hasSearchResults: Bool
    public var accountOpen: Bool
    public var offlineAreasOpen: Bool
    public var placeDetent: SheetDetent
    public var resultsDetent: SheetDetent
    public var directionsDetent: SheetDetent

    public init(
        tab: HomeTab = .explore,
        detent: SheetDetent = .small,
        searchOpen: Bool = false,
        hasPlace: Bool = false,
        hasDirections: Bool = false,
        hasGuidance: Bool = false,
        hasSearchResults: Bool = false,
        accountOpen: Bool = false,
        offlineAreasOpen: Bool = false,
        placeDetent: SheetDetent = .half,
        resultsDetent: SheetDetent = .half,
        directionsDetent: SheetDetent = .half
    ) {
        self.tab = tab
        self.detent = detent
        self.searchOpen = searchOpen
        self.hasPlace = hasPlace
        self.hasDirections = hasDirections
        self.hasGuidance = hasGuidance
        self.hasSearchResults = hasSearchResults
        self.accountOpen = accountOpen
        self.offlineAreasOpen = offlineAreasOpen
        self.placeDetent = placeDetent
        self.resultsDetent = resultsDetent
        self.directionsDetent = directionsDetent
    }

    public var showsTabSheet: Bool { !searchOpen && !hasPlace && !hasDirections && !hasGuidance && !hasSearchResults }
    public var showsBottomBar: Bool { !searchOpen && !hasPlace && !hasDirections && !hasGuidance && !hasSearchResults }

    public var activeSheetDetent: SheetDetent {
        if hasDirections { return directionsDetent }
        if hasPlace { return placeDetent }
        if hasSearchResults { return resultsDetent }
        return detent
    }

    public var showsMapFabs: Bool { !hasGuidance && !searchOpen && activeSheetDetent != .full }
    public var showsTopSearchChrome: Bool { !hasGuidance && !hasDirections && (searchOpen || activeSheetDetent != .full) }
    public var showsCategoryChips: Bool { showsTopSearchChrome && !searchOpen && !hasSearchResults && !hasPlace }
    public var searchBarShowsBack: Bool { searchOpen || hasSearchResults }

    public var canGoBack: Bool {
        offlineAreasOpen || accountOpen || hasGuidance || searchOpen || hasDirections || hasPlace || hasSearchResults || detent != .small || tab != .explore
    }

    public func selectTab(_ next: HomeTab) -> HomeNavigationState {
        let nextDetent: SheetDetent
        if next == tab {
            nextDetent = detent == .small ? .half : .small
        } else {
            nextDetent = detent == .small ? .half : detent
        }
        var copy = self
        copy.tab = next
        copy.detent = nextDetent
        copy.accountOpen = false
        return copy
    }

    public func back() -> HomeBackResult {
        var copy = self
        if offlineAreasOpen {
            copy.offlineAreasOpen = false
            return HomeBackResult(state: copy, action: .closeOfflineAreas)
        }
        if accountOpen {
            copy.accountOpen = false
            return HomeBackResult(state: copy, action: .closeAccount)
        }
        if hasGuidance {
            copy.hasGuidance = false
            return HomeBackResult(state: copy, action: .endGuidance)
        }
        if searchOpen {
            copy.searchOpen = false
            return HomeBackResult(state: copy, action: .closeSearch)
        }
        if hasDirections && directionsDetent == .full {
            copy.directionsDetent = .half
            return HomeBackResult(state: copy, action: .collapseOverlaySheet)
        }
        if hasDirections {
            copy.hasDirections = false
            return HomeBackResult(state: copy, action: .closeDirections)
        }
        if hasPlace && placeDetent == .full {
            copy.placeDetent = .half
            return HomeBackResult(state: copy, action: .collapseOverlaySheet)
        }
        if hasPlace {
            copy.hasPlace = false
            return HomeBackResult(state: copy, action: .dismissPlace)
        }
        if hasSearchResults && resultsDetent == .full {
            copy.resultsDetent = .half
            return HomeBackResult(state: copy, action: .collapseOverlaySheet)
        }
        if hasSearchResults {
            copy.hasSearchResults = false
            return HomeBackResult(state: copy, action: .clearSearchResults)
        }
        if detent != .small {
            copy.detent = .small
            return HomeBackResult(state: copy, action: .collapseSheet)
        }
        if tab != .explore {
            copy.tab = .explore
            copy.detent = .small
            return HomeBackResult(state: copy, action: .returnToExplore)
        }
        return HomeBackResult(state: self, action: .exitApp)
    }
}
