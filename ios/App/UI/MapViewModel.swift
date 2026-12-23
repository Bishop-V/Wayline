import Foundation
import Observation
import WaylineCore

/// The start of a trip: where you are, or a place you chose.
enum Origin: Equatable {
    case myLocation
    case chosen(Place)

    var label: String {
        switch self {
        case .myLocation: return "Your location"
        case .chosen(let place): return place.name
        }
    }
}

struct Directions: Equatable {
    var origin: Origin
    /// Stops on the way, in order.
    var stops: [Place] = []
    var destination: Place
    var mode: TravelMode
    var timing: TripTiming = .now
    var options = TripOptions()
    var journeys: [Journey] = []
    /// The quickest time found for each travel mode, shown on the mode tabs.
    var modeTimes: [TravelMode: Double] = [:]
    var selected = 0
    var loading = false
    var error: String?
    /// A step picked in the step list, shown up close on the map.
    var focus: LonLat?
}

enum SearchTarget { case place, origin, destination, stop }

/// The screen's state, as in the Android app's MapViewModel.
@MainActor
@Observable
final class MapViewModel {
    let region: Region
    private let services: WaylineServices
    var serverBase: String { services.serverBase }
    private var api: WaylineApi { services.api }
    private var osmApi: OsmApi { services.osmApi }

    private(set) var homeState = HomeNavigationState()
    private(set) var nearbyPlaces: [Place] = []
    private(set) var nearbyLoading = false
    private(set) var nearbyError: String?
    @ObservationIgnored private var lastNearbyCenter: LonLat?

    private(set) var query = ""
    private(set) var searchOpen = false
    private(set) var searchTarget = SearchTarget.place
    private(set) var activeCategoryId: String?
    private(set) var results: [Place] = []
    private(set) var searching = false
    private(set) var searchError: String?
    private(set) var selected: Place?
    private(set) var directions: Directions?
    private(set) var guidance: GuidanceState?
    private(set) var guidanceLoading = false
    private(set) var spokenPrompt: (seq: Int, text: String)?
    @ObservationIgnored private let guidanceSession = GuidanceSession()
    @ObservationIgnored private var spokenSeq = 0
    private(set) var message: String?
    private(set) var archiveUrl: String?

    private var extrasPlaceId: String?
    private var detailsLoadingState = false
    private var departuresState: [Departure] = []
    private var departuresLoadingState = false
    private var departuresErrorState: String?

    var detailsLoading: Bool { detailsLoadingState && extrasPlaceId == selected?.id }
    var departures: [Departure] { extrasPlaceId == selected?.id ? departuresState : [] }
    var departuresLoading: Bool { departuresLoadingState && extrasPlaceId == selected?.id }
    var departuresError: String? { extrasPlaceId == selected?.id ? departuresErrorState : nil }
    private var photosState: [PlacePhoto] = []
    private var reviewsState: PlaceReviews?
    private var reviewsErrorState: String?
    private var mediaPlaceId: String?
    var photos: [PlacePhoto] { mediaPlaceId == selected?.id ? photosState : [] }
    /// nil while the reviews are loading or the place has none to look up.
    var reviews: PlaceReviews? { mediaPlaceId == selected?.id ? reviewsState : nil }
    var reviewsError: String? { mediaPlaceId == selected?.id ? reviewsErrorState : nil }
    @ObservationIgnored private var mediaTask: Task<Void, Never>?

    @ObservationIgnored private let recentSearchStore = RecentSearchStore()
    private(set) var recentSearches: [RecentSearch] = []
    private(set) var searchResultPlaces: [Place] = []
    private(set) var searchResultsTitle = ""
    private(set) var searchResultsLoading = false
    private(set) var searchResultsError: String?
    private(set) var searchFilter = SearchFilter()
    @ObservationIgnored private var searchAreaCenter: LonLat?
    @ObservationIgnored private var searchAreaZoom: Double?
    @ObservationIgnored private var searchAreaCategory: String?
    private(set) var showSearchThisArea = false

    var filteredSearchResults: [Place] {
        searchFilter.apply(searchResultPlaces, now: Date()) { point in hourZone(for: point) }
    }

    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var resultsTask: Task<Void, Never>?
    @ObservationIgnored private var routeTask: Task<Void, Never>?
    @ObservationIgnored private var editingStop: Int?
    /// The stops on the way for the trip being guided, so a reroute still goes through the ones not reached yet.
    @ObservationIgnored private var guidanceStops: [LonLat] = []
    @ObservationIgnored private var guidanceTask: Task<Void, Never>?
    @ObservationIgnored private var addressTask: Task<Void, Never>?
    @ObservationIgnored private var detailsTask: Task<Void, Never>?
    @ObservationIgnored private var departuresTask: Task<Void, Never>?
    @ObservationIgnored private var nearbyTask: Task<Void, Never>?
    @ObservationIgnored private var styles: [String: URL] = [:]
    @ObservationIgnored private var searchRun = 0

    private func syncHomeOverlays() {
        homeState.searchOpen = searchOpen
        homeState.hasPlace = selected != nil
        homeState.hasDirections = directions != nil
        homeState.hasGuidance = guidance != nil
        homeState.hasSearchResults = !searchResultPlaces.isEmpty || searchResultsLoading
    }

    /// Set by the map: where the camera is, so search prefers nearby places.
    @ObservationIgnored var cameraCenter: () -> LonLat
    @ObservationIgnored var cameraZoom: () -> Double = { 13 }

    /// The person's latest position, while location is on.
    private(set) var myLocation: LonLat?

    init(services: WaylineServices) {
        self.services = services
        region = services.region
        let center = services.region.center
        cameraCenter = { center }
        recentSearches = recentSearchStore.load()
        Task { archiveUrl = await services.api.mapArchiveUrl(fallbackArchive: services.region.config.archive) }
    }

    func onLocation(_ point: LonLat) {
        let first = myLocation == nil
        myLocation = point
        if first { locationAvailable() }
    }

    /// The map style with the server's address filled in, as a file MapLibre can open, or nil while the map
    /// archive is being found.
    func style(dark: Bool) -> URL? {
        guard let archive = archiveUrl else { return nil }
        let name = dark ? "dark" : "light"
        let key = name + "|" + archive
        if let url = styles[key] { return url }
        guard let source = Bundle.main.url(forResource: name, withExtension: "json", subdirectory: "styles"),
              let json = try? String(contentsOf: source, encoding: .utf8)
        else { return nil }
        let resolved = NativeStyle.resolve(json, serverBase: services.serverBase, archive: archive)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("wayline-\(name)-\(abs(archive.hashValue)).json")
        guard (try? resolved.write(to: file, atomically: true, encoding: .utf8)) != nil else { return nil }
        styles[key] = file
        return file
    }

    func openSearch(_ target: SearchTarget = .place) {
        searchTarget = target
        searchOpen = true
        if target != .place { updateQuery("") }
        syncHomeOverlays()
    }

    func openDirectionsSearch() {
        openSearch(.destination)
    }

    func closeSearch() {
        searchOpen = false
        searchTask?.cancel()
        searching = false
        if searchTarget != .place {
            searchTarget = .place
            query = selected?.name ?? ""
            results = []
        }
        syncHomeOverlays()
    }

    func selectTab(_ tab: HomeTab) {
        homeState = homeState.selectTab(tab)
    }

    func setSheetDetent(_ detent: SheetDetent) {
        homeState.detent = detent
    }

    func openAccount() {
        homeState.accountOpen = true
    }

    func closeAccount() {
        homeState.accountOpen = false
    }

    @discardableResult
    func handleBack() -> Bool {
        let result = homeState.back()
        switch result.action {
        case .closeAccount:
            closeAccount()
        case .endGuidance:
            stopGuidance()
        case .closeSearch:
            closeSearch()
        case .closeDirections:
            closeDirections()
        case .dismissPlace:
            dismissPlace()
        case .clearSearchResults:
            clearSearchResults()
        case .collapseSheet, .returnToExplore:
            homeState = result.state
        case .exitApp:
            return false
        }
        return true
    }

    func loadNearbyPlaces(near center: LonLat, force: Bool = false) {
        if !force, let last = lastNearbyCenter, approximateMeters(last, center) < 500, (!nearbyPlaces.isEmpty || nearbyLoading) {
            return
        }
        lastNearbyCenter = center
        nearbyTask?.cancel()
        nearbyLoading = true
        nearbyError = nil
        nearbyTask = Task {
            do {
                let list = try await api.nearbyPlaces(near: center, limit: 10)
                if Task.isCancelled { return }
                nearbyPlaces = list
            } catch let error as WaylineError {
                if !Task.isCancelled { nearbyError = error.message }
            } catch {}
            if !Task.isCancelled { nearbyLoading = false }
        }
    }

    func hourZone(for point: LonLat, now: Date = Date()) -> TimeZone? {
        if region.onMap(point) { return region.zoneAt(now) }
        if let here = myLocation, approximateMeters(here, point) < 150_000 { return .current }
        return nil
    }

    func onMapViewportChanged(center: LonLat, zoom: Double? = nil) {
        guard !searchResultPlaces.isEmpty || searchResultsLoading else {
            showSearchThisArea = false
            return
        }
        showSearchThisArea = SearchAreaPrompt.shouldShow(
            searchCenter: searchAreaCenter,
            currentCenter: center,
            searchZoom: searchAreaZoom,
            currentZoom: zoom ?? cameraZoom()
        )
    }

    private func recordRecentQuery(_ text: String, subtitle: String? = nil) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let item = RecentSearch(
            id: "q:\(trimmed.lowercased())",
            query: trimmed,
            subtitle: subtitle,
            timestampMs: Int64(Date().timeIntervalSince1970 * 1000)
        )
        recentSearches = RecentSearches.add(recentSearches, item: item)
        recentSearchStore.save(recentSearches)
    }

    private func recordRecentPlace(_ place: Place) {
        let item = RecentSearch(
            id: "p:\(place.id)",
            query: place.name,
            subtitle: place.subtitle.isEmpty ? nil : place.subtitle,
            placeId: place.id,
            lat: place.point.lat,
            lon: place.point.lon,
            kind: place.kind,
            timestampMs: Int64(Date().timeIntervalSince1970 * 1000)
        )
        recentSearches = RecentSearches.add(recentSearches, item: item)
        recentSearchStore.save(recentSearches)
    }

    func removeRecentSearch(_ id: String) {
        recentSearches = RecentSearches.remove(recentSearches, id: id)
        recentSearchStore.save(recentSearches)
    }

    func clearRecentSearches() {
        recentSearches = RecentSearches.clear()
        recentSearchStore.save(recentSearches)
    }

    func chooseRecentSearch(_ recent: RecentSearch) {
        if let placeId = recent.placeId, let lat = recent.lat, let lon = recent.lon {
            let place = Place(id: placeId, name: recent.query, point: LonLat(lon, lat), kind: recent.kind ?? "place")
            choose(place)
        } else {
            query = recent.query
            submitSearch(recent.query)
        }
    }

    func selectCategory(_ category: QuickCategory) {
        if activeCategoryId == category.id {
            clearSearchResults()
            return
        }
        activeCategoryId = category.id
        searchTarget = .place
        searchOpen = false
        selected = nil
        directions = nil
        query = category.title
        runFullSearch(category.title, category: category.id, near: cameraCenter())
    }

    func submitSearch(_ explicitQuery: String? = nil) {
        let text = (explicitQuery ?? query).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        searchOpen = false
        searchTask?.cancel()
        searching = false
        if searchTarget != .place {
            if let first = results.first { choose(first) }
            return
        }
        query = text
        selected = nil
        directions = nil
        recordRecentQuery(text)
        runFullSearch(text, category: nil, near: cameraCenter())
    }

    func searchThisArea() {
        let title = (searchResultsTitle.isEmpty ? query : searchResultsTitle).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty || (searchAreaCategory != nil && !searchAreaCategory!.isEmpty) else { return }
        runFullSearch(
            searchAreaCategory != nil ? "" : title,
            category: searchAreaCategory,
            near: cameraCenter(),
            displayTitle: title
        )
    }

    private func runFullSearch(_ text: String, category: String?, near: LonLat, displayTitle: String? = nil) {
        resultsTask?.cancel()
        searchResultsTitle = displayTitle ?? (text.isEmpty ? (category ?? "") : text)
        searchResultsLoading = true
        searchResultsError = nil
        searchAreaCenter = near
        searchAreaZoom = cameraZoom()
        searchAreaCategory = category
        showSearchThisArea = false
        searchFilter = SearchFilter()
        syncHomeOverlays()
        resultsTask = Task {
            do {
                let found = try await api.search(text, near: near, category: category)
                if Task.isCancelled { return }
                searchResultPlaces = found
                if found.isEmpty { searchResultsError = "No matching places found." }
            } catch let error as WaylineError {
                if !Task.isCancelled { searchResultsError = error.message }
            } catch {}
            if !Task.isCancelled {
                searchResultsLoading = false
                syncHomeOverlays()
            }
        }
    }

    func clearSearchResults() {
        resultsTask?.cancel()
        activeCategoryId = nil
        searchResultPlaces = []
        searchResultsTitle = ""
        searchResultsLoading = false
        searchResultsError = nil
        searchFilter = SearchFilter()
        searchAreaCenter = nil
        searchAreaZoom = nil
        searchAreaCategory = nil
        showSearchThisArea = false
        if selected == nil { query = "" }
        syncHomeOverlays()
    }

    func toggleOpenNowFilter() {
        searchFilter.openNow.toggle()
    }

    func cycleRatingFilter() {
        let options = SearchFilter.ratingOptions
        if let current = searchFilter.minRating {
            searchFilter.minRating = options.first { $0 > current }
        } else {
            searchFilter.minRating = options.first
        }
    }

    func cyclePriceFilter() {
        let available = SearchFilter.availablePrices(searchResultPlaces)
        guard !available.isEmpty else { return }
        if let current = searchFilter.maxPrice {
            searchFilter.maxPrice = available.first { $0 > current }
        } else {
            searchFilter.maxPrice = available.first
        }
    }

    func toggleCategoryFilter(_ kind: String) {
        if searchFilter.category?.caseInsensitiveCompare(kind) == .orderedSame {
            searchFilter.category = nil
        } else {
            searchFilter.category = kind
        }
    }

    func clearSearchFilters() {
        searchFilter = searchFilter.clear()
    }

    func updateQuery(_ text: String) {
        query = text
        if let active = activeCategoryId, QuickCategories.all.first(where: { $0.id == active })?.title != text {
            activeCategoryId = nil
        }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            searchTask?.cancel()
            searchError = nil
            results = []
            searching = false
            return
        }
        runSearch(trimmed, delay: true)
    }

    private func runSearch(_ text: String, delay: Bool) {
        searchError = nil
        searchTask?.cancel()
        searchRun += 1
        let run = searchRun
        let near = myLocation ?? cameraCenter()
        searching = false
        searchTask = Task {
            if delay {
                try? await Task.sleep(nanoseconds: 200_000_000)
                if Task.isCancelled { return }
            }
            searching = true
            defer { if searchRun == run { searching = false } }
            do {
                let found = try await api.suggest(text, near: near, limit: 5)
                if Task.isCancelled { return }
                results = found
                if found.isEmpty { searchError = "No places match \"\(text)\"." }
            } catch let error as WaylineError {
                if !Task.isCancelled { searchError = error.message }
            } catch {}
        }
    }

    func clearSearch() {
        activeCategoryId = nil
        updateQuery("")
        if !searchOpen {
            dismissPlace()
            clearSearchResults()
        }
    }

    func choose(_ place: Place) {
        searchOpen = false
        if searchTarget == .stop {
            searchTarget = .place
            query = selected?.name ?? ""
            results = []
            if var trip = directions {
                if let index = editingStop, trip.stops.indices.contains(index) {
                    trip.stops[index] = place
                } else {
                    trip.stops.append(place)
                }
                if trip.stops.count > 0 && trip.mode == .transit { trip.mode = .car }
                planTrip(trip, refreshTimes: true)
            }
            editingStop = nil
            syncHomeOverlays()
            return
        }
        if searchTarget == .origin {
            searchTarget = .place
            query = selected?.name ?? ""
            results = []
            if var trip = directions {
                trip.origin = .chosen(place)
                planTrip(trip, refreshTimes: true)
            }
            syncHomeOverlays()
            return
        }
        if searchTarget == .destination {
            searchTarget = .place
            activeCategoryId = nil
            query = place.name
            results = []
            selected = place
            recordRecentPlace(place)
            loadPlaceExtras(place)
            if var trip = directions {
                trip.destination = place
                planTrip(trip, refreshTimes: true)
            } else {
                startDirections(place)
            }
            syncHomeOverlays()
            return
        }
        activeCategoryId = nil
        query = place.name
        selected = place
        directions = nil
        recordRecentPlace(place)
        syncHomeOverlays()
        loadPlaceExtras(place)
    }

    func chooseMyLocationAsOrigin() {
        searchOpen = false
        searchTarget = .place
        query = selected?.name ?? ""
        if var trip = directions {
            trip.origin = .myLocation
            planTrip(trip, refreshTimes: true)
        }
        syncHomeOverlays()
    }

    /// A place someone tapped on the map, such as a shop label.
    func selectMapPlace(_ place: Place) {
        searchOpen = false
        activeCategoryId = nil
        selected = place
        query = place.name
        directions = nil
        syncHomeOverlays()
        loadPlaceExtras(place)
    }

    /// A long press drops a pin, then names it with the nearest street address.
    func dropPin(_ point: LonLat) {
        guard region.onMap(point) else {
            message = "Wayline's map covers \(region.config.area ?? region.name) for now."
            return
        }
        let pin = Place.droppedPin(point)
        selectMapPlace(pin)
        addressTask?.cancel()
        addressTask = Task {
            guard let address = try? await api.nearbyAddress(point), !Task.isCancelled else { return }
            if selected?.id == pin.id {
                let named = Place.droppedPin(point, address: address)
                selected = named
                query = named.name
            }
        }
    }

    func dismissPlace() {
        detailsTask?.cancel()
        departuresTask?.cancel()
        extrasPlaceId = nil
        detailsLoadingState = false
        departuresState = []
        departuresLoadingState = false
        departuresErrorState = nil
        activeCategoryId = nil
        selected = nil
        query = ""
        results = []
        syncHomeOverlays()
    }

    private func loadPlaceExtras(_ place: Place) {
        detailsTask?.cancel()
        departuresTask?.cancel()
        let requestId = place.id
        extrasPlaceId = requestId
        detailsLoadingState = !place.isDroppedPin
        departuresState = []
        departuresErrorState = nil
        departuresLoadingState = place.isTransitStop

        if !place.isDroppedPin {
            detailsTask = Task {
                defer { if selected?.id == requestId { detailsLoadingState = false } }
                guard let details = await osmApi.fetchDetails(place), !Task.isCancelled,
                      let current = selected, current.id == requestId
                else { return }
                let updated = current.mergeDetails(details)
                selected = updated
                if !place.isTransitStop && updated.isTransitStop { loadDepartures(for: updated) }
                if serverPlaceId(place) == nil && serverPlaceId(updated) != nil { loadMedia(for: updated) }
            }
        }
        if place.isTransitStop { loadDepartures(for: place) }
        loadMedia(for: place)
    }

    /// Photos and reviews, from the server's Wikimedia Commons and Mangrove lookups, as on the web place page.
    private func loadMedia(for place: Place) {
        mediaTask?.cancel()
        let requestId = place.id
        mediaPlaceId = requestId
        photosState = []
        reviewsState = nil
        reviewsErrorState = nil
        guard serverPlaceId(place) != nil else {
            reviewsState = PlaceReviews()
            return
        }
        let api = api
        mediaTask = Task {
            async let photos = api.placePhotos(place)
            do {
                let found = try await api.placeReviews(place)
                if Task.isCancelled || selected?.id != requestId { return }
                reviewsState = found
            } catch let error as WaylineError {
                if Task.isCancelled || selected?.id != requestId { return }
                reviewsErrorState = error.message
                reviewsState = PlaceReviews()
            } catch {}
            let list = await photos
            if Task.isCancelled || selected?.id != requestId { return }
            photosState = list
        }
    }

    /// Whether Start can begin guidance to a place straight away: location is on and it's in the routing area.
    func canStartGuidance(to place: Place) -> Bool {
        guard let here = myLocation else { return false }
        return region.coverageAt(here, .routing) != nil && region.coverageAt(place.point, .routing) != nil
    }

    /// Starts driving guidance to a place from the place sheet, without stopping at the route list.
    func startGuidance(to place: Place) {
        guard let here = myLocation else {
            message = "Turn on location first."
            return
        }
        guidanceTask?.cancel()
        guidanceLoading = true
        let api = api
        guidanceTask = Task {
            defer { guidanceLoading = false }
            do {
                let routes = try await api.navigationRoutes(stops: [here, place.point], mode: .car)
                if Task.isCancelled { return }
                guidanceStops = []
                guidance = guidanceSession.start(route: routes[0], destination: place, mode: .car)
                syncHomeOverlays()
            } catch let error as WaylineError {
                if !Task.isCancelled { message = error.message }
            } catch {}
        }
    }

    private func loadDepartures(for place: Place) {
        departuresTask?.cancel()
        let requestId = place.id
        departuresLoadingState = true
        departuresErrorState = nil
        departuresTask = Task {
            do {
                let list = try await api.departures(place)
                if Task.isCancelled { return }
                if selected?.id == requestId { departuresState = list }
            } catch let error as WaylineError {
                if !Task.isCancelled && selected?.id == requestId { departuresErrorState = error.message }
            } catch {}
            if !Task.isCancelled && selected?.id == requestId { departuresLoadingState = false }
        }
    }

    func startDirections(_ place: Place) {
        let mode: TravelMode = region.coverageAt(place.point, .transit) != nil ? .transit : .car
        let start = Directions(origin: .myLocation, destination: place, mode: mode)
        if myLocation == nil {
            var waiting = start
            waiting.error = "Choose a starting point, or turn on location."
            directions = waiting
            syncHomeOverlays()
            return
        }
        planTrip(start, refreshTimes: true)
        syncHomeOverlays()
    }

    func setMode(_ mode: TravelMode) {
        guard var trip = directions, trip.mode != mode else { return }
        if mode == .transit && !trip.stops.isEmpty {
            message = "Choose walking, biking, or driving for more than one stop."
            return
        }
        trip.mode = mode
        planTrip(trip, refreshTimes: false)
    }

    func selectJourney(_ index: Int) {
        guard let trip = directions, trip.journeys.indices.contains(index) else { return }
        directions?.selected = index
        directions?.focus = nil
    }

    /// Shows a step from the step list up close on the map; nil frames the whole route again.
    func previewStep(_ point: LonLat?) {
        directions?.focus = point
    }

    func addStop() {
        editingStop = nil
        openSearch(.stop)
    }

    func editStop(_ index: Int) {
        editingStop = index
        openSearch(.stop)
    }

    func removeStop(_ index: Int) {
        guard var trip = directions, trip.stops.indices.contains(index) else { return }
        trip.stops.remove(at: index)
        planTrip(trip, refreshTimes: true)
    }

    /// Moves a stop one place earlier on the way.
    func moveStopUp(_ index: Int) {
        guard var trip = directions, index > 0, trip.stops.indices.contains(index) else { return }
        trip.stops.swapAt(index, index - 1)
        planTrip(trip, refreshTimes: true)
    }

    /// Turns the trip around: the destination becomes the start, and the stops run the other way.
    func swapEnds() {
        guard var trip = directions else { return }
        let newDestination: Place
        switch trip.origin {
        case .chosen(let place): newDestination = place
        case .myLocation:
            guard let here = myLocation else {
                message = "Turn on location or choose a starting point first."
                return
            }
            newDestination = Place(id: "my-location", name: "Your location", point: here, kind: "Coordinates")
        }
        trip.origin = trip.destination.id == "my-location" ? .myLocation : .chosen(trip.destination)
        trip.destination = newDestination
        trip.stops.reverse()
        planTrip(trip, refreshTimes: true)
    }

    func setTripOptions(timing: TripTiming, options: TripOptions) {
        guard var trip = directions, trip.timing != timing || trip.options != options else { return }
        trip.timing = timing
        trip.options = options
        planTrip(trip, refreshTimes: true)
    }

    func closeDirections() {
        routeTask?.cancel()
        directions = nil
        syncHomeOverlays()
    }

    func retryDirections() {
        if let trip = directions { planTrip(trip, refreshTimes: true) }
    }

    /// Location has its first fix, so a trip waiting for a start can go ahead.
    private func locationAvailable() {
        guard let current = directions else { return }
        if current.origin == .myLocation && current.journeys.isEmpty && !current.loading { planTrip(current, refreshTimes: true) }
    }

    func messageShown() {
        message = nil
    }

    func startGuidance() {
        guard let current = directions else { return }
        if current.mode == .transit {
            message = "Turn-by-turn guidance is available for driving, cycling, and walking."
            return
        }
        let from: LonLat?
        switch current.origin {
        case .myLocation: from = myLocation
        case .chosen(let place): from = place.point
        }
        guard let from else {
            message = "Turn on location or choose a starting point first."
            return
        }
        guidanceTask?.cancel()
        guidanceLoading = true
        guidanceTask = Task {
            defer { guidanceLoading = false }
            do {
                let picked = current.journeys.indices.contains(current.selected) ? current.journeys[current.selected].navigationRoute : nil
                let route: OsrmRoute
                if let picked {
                    route = picked
                } else {
                    let stops = [from] + current.stops.map(\.point) + [current.destination.point]
                    let routes = try await api.navigationRoutes(stops: stops, mode: current.mode, options: current.options)
                    route = routes[0]
                }
                if Task.isCancelled { return }
                guidanceStops = current.stops.map(\.point)
                guidance = guidanceSession.start(route: route, destination: current.destination, mode: current.mode)
                syncHomeOverlays()
            } catch let error as WaylineError {
                if !Task.isCancelled { message = error.message }
            } catch {}
        }
    }

    func stopGuidance() {
        guidanceTask?.cancel()
        guidanceLoading = false
        guidanceSession.stop()
        guidance = nil
        spokenPrompt = nil
        syncHomeOverlays()
    }

    /// Goes from all directions to alerts only, then muted, and says which.
    func nextGuidanceSound() {
        guidance = guidanceSession.nextSound()
        if let guidance { message = guidance.sound.label }
    }

    func toggleGuidanceOverview() {
        guidance = guidanceSession.toggleOverview()
    }

    func onGuidanceLocation(_ fix: LocationFix) {
        guard let current = guidance else { return }
        let wasRerouting = current.rerouting
        guard let result = guidanceSession.onLocation(fix) else { return }
        guidance = result.state
        if let announcement = result.spokenAnnouncement {
            speak(announcement)
        }
        if result.state.rerouting && !wasRerouting {
            rerouteGuidance(from: fix, current: result.state)
        }
    }

    private func rerouteGuidance(from fix: LocationFix, current: GuidanceState) {
        guidanceTask?.cancel()
        speak("Rerouting", news: true)
        guidanceTask = Task {
            do {
                let steps = current.trip.steps
                let leg = steps.indices.contains(current.progress.stepIndex) ? steps[current.progress.stepIndex].leg : 0
                let remaining = Array(guidanceStops.dropFirst(leg))
                let routes = try await api.navigationRoutes(
                    stops: [fix.point] + remaining + [current.destination.point],
                    mode: current.mode,
                    heading: fix.bearing
                )
                if Task.isCancelled { return }
                guidance = guidanceSession.onRerouted(routes[0])
            } catch let error as WaylineError {
                if !Task.isCancelled {
                    guidance = guidanceSession.onRerouteFailed()
                    message = error.message
                }
            } catch {
                if !Task.isCancelled { guidance = guidanceSession.onRerouteFailed() }
            }
        }
    }

    /// Reads a direction out, or news that still matters when directions are off.
    private func speak(_ text: String, news: Bool = false) {
        let sound = guidance?.sound ?? .all
        guard sound == .all || (sound == .alerts && news) else { return }
        spokenSeq += 1
        spokenPrompt = (seq: spokenSeq, text: text)
    }

    func clearSpokenPrompt() {
        spokenPrompt = nil
    }

    private func planTrip(_ next: Directions, refreshTimes: Bool) {
        routeTask?.cancel()
        var trip = next
        trip.focus = nil
        let from: LonLat?
        switch next.origin {
        case .myLocation: from = myLocation
        case .chosen(let place): from = place.point
        }
        guard let from else {
            trip.journeys = []
            trip.loading = false
            trip.error = "Choose a starting point, or turn on location."
            directions = trip
            return
        }
        let points = [from] + next.stops.map(\.point) + [next.destination.point]
        let transit = next.mode == .transit
        let service: Service = transit ? .transit : .routing
        if points.contains(where: { region.coverageAt($0, service) == nil }) {
            trip.journeys = []
            trip.loading = false
            trip.error = "\(transit ? "Transit directions" : "Directions") work within \(region.coverageNames(service)) for now."
            directions = trip
            return
        }
        let originName: String = {
            if case .chosen(let place) = next.origin { return place.name }
            return "Your location"
        }()
        let stops = [TripStop(name: originName, point: from)] +
            next.stops.map { TripStop(name: $0.name, point: $0.point) } +
            [TripStop(name: next.destination.name, point: next.destination.point)]
        trip.journeys = []
        trip.selected = 0
        trip.loading = true
        trip.error = nil
        if refreshTimes { trip.modeTimes = [:] }
        directions = trip
        let api = api
        routeTask = Task {
            do {
                let journeys = try await api.planTrip(stops: stops, mode: next.mode, timing: next.timing, options: next.options)
                if Task.isCancelled { return }
                directions?.journeys = journeys
                directions?.loading = false
                directions?.error = journeys.isEmpty ? "No \(next.mode.label.lowercased()) routes found." : nil
                if let best = journeys.map(\.duration).min() { directions?.modeTimes[next.mode] = best }
            } catch let error as WaylineError {
                if Task.isCancelled { return }
                directions?.loading = false
                directions?.error = error.message
            } catch {}
            guard refreshTimes, !Task.isCancelled else { return }
            // The other modes' quickest times, for the mode tabs.
            for mode in TravelMode.allCases where mode != next.mode && !(mode == .transit && stops.count > 2) {
                guard let best = try? await api.planTrip(stops: stops, mode: mode, timing: next.timing, options: next.options)
                    .map(\.duration).min() else { continue }
                if Task.isCancelled { return }
                directions?.modeTimes[mode] = best
            }
        }
    }
}
