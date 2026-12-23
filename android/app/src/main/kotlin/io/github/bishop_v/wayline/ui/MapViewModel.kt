package io.github.bishop_v.wayline.ui

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.bishop_v.wayline.BuildConfig
import io.github.bishop_v.wayline.WaylineApplication
import io.github.bishop_v.wayline.core.Departure
import io.github.bishop_v.wayline.core.GuidanceSession
import io.github.bishop_v.wayline.core.GuidanceState
import io.github.bishop_v.wayline.core.HomeBackAction
import io.github.bishop_v.wayline.core.HomeNavigationState
import io.github.bishop_v.wayline.core.HomeTab
import io.github.bishop_v.wayline.core.Journey
import io.github.bishop_v.wayline.core.LocationFix
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.NativeStyle
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.QuickCategories
import io.github.bishop_v.wayline.core.QuickCategory
import io.github.bishop_v.wayline.core.RecentSearch
import io.github.bishop_v.wayline.core.RecentSearches
import io.github.bishop_v.wayline.core.SearchAreaPrompt
import io.github.bishop_v.wayline.core.SearchFilter
import io.github.bishop_v.wayline.core.Service
import io.github.bishop_v.wayline.core.SheetDetent
import io.github.bishop_v.wayline.core.TravelMode
import io.github.bishop_v.wayline.core.WaylineException
import io.github.bishop_v.wayline.core.approximateMeters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId

/** The start of a trip: where you are, or a place you chose. */
sealed interface Origin {
    val label: String

    data object MyLocation : Origin {
        override val label = "Your location"
    }

    data class Chosen(val place: Place) : Origin {
        override val label get() = place.name
    }
}

data class Directions(
    val origin: Origin,
    val destination: Place,
    val mode: TravelMode,
    val journeys: List<Journey> = emptyList(),
    val selected: Int = 0,
    val loading: Boolean = false,
    val error: String? = null,
)

enum class SearchTarget { PLACE, ORIGIN, DESTINATION }

class MapViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as WaylineApplication
    val region = app.region
    val serverBase: String = BuildConfig.WAYLINE_SERVER
    private val api = app.api
    private val osmApi = app.osmApi

    var homeState by mutableStateOf(HomeNavigationState())
        private set
    var nearbyPlaces by mutableStateOf<List<Place>>(emptyList())
        private set
    var nearbyLoading by mutableStateOf(false)
        private set
    var nearbyError by mutableStateOf<String?>(null)
        private set
    private var lastNearbyCenter: LonLat? = null

    var query by mutableStateOf("")
        private set
    var searchOpen by mutableStateOf(false)
        private set
    var searchTarget by mutableStateOf(SearchTarget.PLACE)
        private set
    var activeCategoryId by mutableStateOf<String?>(null)
        private set
    var results by mutableStateOf<List<Place>>(emptyList())
        private set
    var searching by mutableStateOf(false)
        private set
    var searchError by mutableStateOf<String?>(null)
        private set
    var selected by mutableStateOf<Place?>(null)
        private set
    var directions by mutableStateOf<Directions?>(null)
        private set
    private val guidanceSession = GuidanceSession()
    var guidance by mutableStateOf<GuidanceState?>(null)
        private set
    var guidanceLoading by mutableStateOf(false)
        private set
    var spokenPrompt by mutableStateOf<Pair<Long, String>?>(null)
        private set
    private var spokenSeq = 0L
    var message by mutableStateOf<String?>(null)
        private set
    private var archiveUrl by mutableStateOf<String?>(null)

    private var extrasPlaceId by mutableStateOf<String?>(null)
    private var detailsLoadingState by mutableStateOf(false)
    private var departuresState by mutableStateOf<List<Departure>>(emptyList())
    private var departuresLoadingState by mutableStateOf(false)
    private var departuresErrorState by mutableStateOf<String?>(null)

    val detailsLoading: Boolean
        get() = detailsLoadingState && extrasPlaceId == selected?.id
    val departures: List<Departure>
        get() = if (extrasPlaceId == selected?.id) departuresState else emptyList()
    val departuresLoading: Boolean
        get() = departuresLoadingState && extrasPlaceId == selected?.id
    val departuresError: String?
        get() = if (extrasPlaceId == selected?.id) departuresErrorState else null

    private val recentSearchStore = RecentSearchStore(application)
    var recentSearches by mutableStateOf(recentSearchStore.load())
        private set
    var searchResultPlaces by mutableStateOf<List<Place>>(emptyList())
        private set
    var searchResultsTitle by mutableStateOf("")
        private set
    var searchResultsLoading by mutableStateOf(false)
        private set
    var searchResultsError by mutableStateOf<String?>(null)
        private set
    var searchFilter by mutableStateOf(SearchFilter())
        private set
    private var searchAreaCenter: LonLat? = null
    private var searchAreaZoom: Double? = null
    private var searchAreaCategory: String? = null
    var showSearchThisArea by mutableStateOf(false)
        private set

    val filteredSearchResults: List<Place>
        get() = searchFilter.apply(searchResultPlaces, now = Instant.now()) { point -> hourZoneFor(point) }

    var searchJob: Job? = null
        private set
    private var resultsJob: Job? = null
    private var routeJob: Job? = null
    private var guidanceJob: Job? = null
    private var addressJob: Job? = null
    private var detailsJob: Job? = null
    private var departuresJob: Job? = null
    private var nearbyJob: Job? = null

    private fun syncHomeOverlays() {
        homeState = homeState.copy(
            searchOpen = searchOpen,
            hasPlace = selected != null,
            hasDirections = directions != null,
            hasGuidance = guidance != null,
            hasSearchResults = searchResultPlaces.isNotEmpty() || searchResultsLoading,
        )
    }

    /** Set by the map: where the camera is, so search prefers nearby places. */
    var cameraCenter: () -> LonLat = { region.center }

    /** The person's latest position, while location is on. */
    var myLocation by mutableStateOf<LonLat?>(null)
        private set
    private fun currentLocation() = myLocation

    fun onLocation(point: LonLat) {
        val first = myLocation == null
        myLocation = point
        if (first) locationAvailable()
    }

    init {
        viewModelScope.launch {
            archiveUrl = api.mapArchiveUrl(region.config.archive)
        }
    }

    private val styles = mutableMapOf<Pair<Boolean, String>, String>()

    /** The map style with the server's address filled in, or null while the map archive is being found. */
    fun style(dark: Boolean): String? {
        val archive = archiveUrl ?: return null
        return styles.getOrPut(dark to archive) {
            val file = if (dark) "styles/dark.json" else "styles/light.json"
            val json = app.assets.open(file).bufferedReader().use { it.readText() }
            NativeStyle.resolve(json, BuildConfig.WAYLINE_SERVER, archive)
        }
    }

    fun openSearch(target: SearchTarget = SearchTarget.PLACE) {
        searchTarget = target
        searchOpen = true
        if (target == SearchTarget.ORIGIN || target == SearchTarget.DESTINATION) updateQuery("")
        syncHomeOverlays()
    }

    fun openDirectionsSearch() {
        openSearch(SearchTarget.DESTINATION)
    }

    fun closeSearch() {
        searchOpen = false
        searchJob?.cancel()
        if (searchTarget == SearchTarget.ORIGIN || searchTarget == SearchTarget.DESTINATION) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
        }
        syncHomeOverlays()
    }

    fun selectTab(tab: HomeTab) {
        homeState = homeState.selectTab(tab)
    }

    fun setSheetDetent(detent: SheetDetent) {
        homeState = homeState.copy(detent = detent)
    }

    fun openAccount() {
        homeState = homeState.copy(accountOpen = true)
    }

    fun closeAccount() {
        homeState = homeState.copy(accountOpen = false)
    }

    fun handleBack(): Boolean {
        val result = homeState.back()
        when (result.action) {
            HomeBackAction.CLOSE_ACCOUNT -> closeAccount()
            HomeBackAction.END_GUIDANCE -> stopGuidance()
            HomeBackAction.CLOSE_SEARCH -> closeSearch()
            HomeBackAction.CLOSE_DIRECTIONS -> closeDirections()
            HomeBackAction.DISMISS_PLACE -> dismissPlace()
            HomeBackAction.CLEAR_SEARCH_RESULTS -> clearSearchResults()
            HomeBackAction.COLLAPSE_SHEET, HomeBackAction.RETURN_TO_EXPLORE -> homeState = result.state
            HomeBackAction.EXIT_APP -> return false
        }
        return true
    }

    fun loadNearbyPlaces(center: LonLat, force: Boolean = false) {
        val last = lastNearbyCenter
        if (!force && last != null && approximateMeters(last, center) < 500.0 && (nearbyPlaces.isNotEmpty() || nearbyLoading)) {
            return
        }
        lastNearbyCenter = center
        nearbyJob?.cancel()
        nearbyLoading = true
        nearbyError = null
        nearbyJob = viewModelScope.launch {
            try {
                nearbyPlaces = api.nearbyPlaces(center, limit = 10)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                nearbyError = error.message
            } finally {
                nearbyLoading = false
            }
        }
    }

    fun hourZoneFor(point: LonLat, now: Instant = Instant.now()): ZoneId? {
        if (region.onMap(point)) return region.zoneAt(now)
        val here = currentLocation()
        if (here != null && approximateMeters(here, point) < 150_000.0) return ZoneId.systemDefault()
        return null
    }

    /** Set by the map: current zoom level for "Search this area" threshold calculation. */
    var cameraZoom: () -> Double = { 13.0 }

    fun onMapViewportChanged(center: LonLat, zoom: Double? = null) {
        if (searchResultPlaces.isEmpty() && !searchResultsLoading) {
            showSearchThisArea = false
            return
        }
        showSearchThisArea = SearchAreaPrompt.shouldShow(
            searchCenter = searchAreaCenter,
            currentCenter = center,
            searchZoom = searchAreaZoom,
            currentZoom = zoom ?: cameraZoom(),
        )
    }

    private fun recordRecentQuery(text: String, subtitle: String? = null) {
        val item = RecentSearch(
            id = "q:${text.trim().lowercase(java.util.Locale.ROOT)}",
            query = text.trim(),
            subtitle = subtitle,
            timestampMs = System.currentTimeMillis(),
        )
        recentSearches = RecentSearches.add(recentSearches, item)
        recentSearchStore.save(recentSearches)
    }

    private fun recordRecentPlace(place: Place) {
        val item = RecentSearch(
            id = "p:${place.id}",
            query = place.name,
            subtitle = place.subtitle.ifBlank { null },
            placeId = place.id,
            lat = place.point.lat,
            lon = place.point.lon,
            kind = place.kind,
            timestampMs = System.currentTimeMillis(),
        )
        recentSearches = RecentSearches.add(recentSearches, item)
        recentSearchStore.save(recentSearches)
    }

    fun removeRecentSearch(id: String) {
        recentSearches = RecentSearches.remove(recentSearches, id)
        recentSearchStore.save(recentSearches)
    }

    fun clearRecentSearches() {
        recentSearches = RecentSearches.clear()
        recentSearchStore.save(recentSearches)
    }

    fun chooseRecentSearch(recent: RecentSearch) {
        val placeId = recent.placeId
        val lat = recent.lat
        val lon = recent.lon
        if (placeId != null && lat != null && lon != null) {
            val place = Place(
                id = placeId,
                name = recent.query,
                point = LonLat(lon, lat),
                kind = recent.kind ?: "place",
            )
            choose(place)
        } else {
            query = recent.query
            submitSearch(recent.query)
        }
    }

    fun selectCategory(category: QuickCategory) {
        if (activeCategoryId == category.id) {
            clearSearchResults()
            return
        }
        activeCategoryId = category.id
        searchTarget = SearchTarget.PLACE
        searchOpen = false
        selected = null
        directions = null
        query = category.title
        runFullSearch(category.title, category = category.id, near = cameraCenter())
    }

    fun submitSearch(explicitQuery: String? = null) {
        val text = (explicitQuery ?: query).trim()
        if (text.isEmpty()) return
        searchOpen = false
        searchJob?.cancel()
        if (searchTarget == SearchTarget.ORIGIN || searchTarget == SearchTarget.DESTINATION) {
            results.firstOrNull()?.let { choose(it) }
            return
        }
        query = text
        selected = null
        directions = null
        recordRecentQuery(text)
        runFullSearch(text, category = null, near = cameraCenter())
    }

    fun searchThisArea() {
        val title = searchResultsTitle.ifBlank { query }.trim()
        if (title.isEmpty() && searchAreaCategory.isNullOrBlank()) return
        runFullSearch(
            text = if (searchAreaCategory != null) "" else title,
            category = searchAreaCategory,
            near = cameraCenter(),
            displayTitle = title,
        )
    }

    private fun runFullSearch(
        text: String,
        category: String?,
        near: LonLat,
        displayTitle: String = text.ifBlank { category.orEmpty() },
    ) {
        resultsJob?.cancel()
        searchResultsTitle = displayTitle
        searchResultsLoading = true
        searchResultsError = null
        searchAreaCenter = near
        searchAreaZoom = cameraZoom()
        searchAreaCategory = category
        showSearchThisArea = false
        searchFilter = SearchFilter()
        syncHomeOverlays()
        resultsJob = viewModelScope.launch {
            try {
                val found = api.search(query = text, near = near, category = category)
                searchResultPlaces = found
                if (found.isEmpty()) searchResultsError = "No matching places found."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                searchResultsError = error.message
            } finally {
                searchResultsLoading = false
                syncHomeOverlays()
            }
        }
    }

    fun clearSearchResults() {
        resultsJob?.cancel()
        activeCategoryId = null
        searchResultPlaces = emptyList()
        searchResultsTitle = ""
        searchResultsLoading = false
        searchResultsError = null
        searchFilter = SearchFilter()
        searchAreaCenter = null
        searchAreaZoom = null
        searchAreaCategory = null
        showSearchThisArea = false
        if (selected == null) query = ""
        syncHomeOverlays()
    }

    fun toggleOpenNowFilter() {
        searchFilter = searchFilter.copy(openNow = !searchFilter.openNow)
    }

    fun cycleRatingFilter() {
        val options = SearchFilter.ratingOptions
        val current = searchFilter.minRating
        val next = when {
            current == null -> options.first()
            else -> options.firstOrNull { it > current }
        }
        searchFilter = searchFilter.copy(minRating = next)
    }

    fun cyclePriceFilter() {
        val available = SearchFilter.availablePrices(searchResultPlaces)
        if (available.isEmpty()) return
        val current = searchFilter.maxPrice
        val next = when {
            current == null -> available.first()
            else -> available.firstOrNull { it > current }
        }
        searchFilter = searchFilter.copy(maxPrice = next)
    }

    fun toggleCategoryFilter(kind: String) {
        val next = if (searchFilter.category.equals(kind, ignoreCase = true)) null else kind
        searchFilter = searchFilter.copy(category = next)
    }

    fun clearSearchFilters() {
        searchFilter = searchFilter.clear()
    }

    fun updateQuery(text: String) {
        query = text
        if (activeCategoryId != null && QuickCategories.all.firstOrNull { it.id == activeCategoryId }?.title != text) {
            activeCategoryId = null
        }
        searchError = null
        searchJob?.cancel()
        if (text.isBlank()) {
            results = emptyList()
            searching = false
            return
        }
        searchJob = viewModelScope.launch {
            delay(200)
            searching = true
            try {
                results = api.suggest(text.trim(), currentLocation() ?: cameraCenter(), limit = 5)
                if (results.isEmpty()) searchError = "No places match \"${text.trim()}\"."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                searchError = error.message
            } finally {
                searching = false
            }
        }
    }

    fun clearSearch() {
        activeCategoryId = null
        updateQuery("")
        if (!searchOpen) {
            dismissPlace()
            clearSearchResults()
        }
    }

    fun choose(place: Place) {
        searchOpen = false
        if (searchTarget == SearchTarget.ORIGIN) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
            directions?.let { planTrip(it.copy(origin = Origin.Chosen(place))) }
            syncHomeOverlays()
            return
        }
        if (searchTarget == SearchTarget.DESTINATION) {
            searchTarget = SearchTarget.PLACE
            activeCategoryId = null
            query = place.name
            results = emptyList()
            selected = place
            recordRecentPlace(place)
            loadPlaceExtras(place)
            startDirections(place)
            syncHomeOverlays()
            return
        }
        activeCategoryId = null
        query = place.name
        selected = place
        directions = null
        recordRecentPlace(place)
        syncHomeOverlays()
        loadPlaceExtras(place)
    }

    fun chooseMyLocationAsOrigin() {
        searchOpen = false
        searchTarget = SearchTarget.PLACE
        query = selected?.name ?: ""
        directions?.let { planTrip(it.copy(origin = Origin.MyLocation)) }
        syncHomeOverlays()
    }

    /** A place someone tapped on the map, such as a shop label. */
    fun selectMapPlace(place: Place) {
        searchOpen = false
        activeCategoryId = null
        selected = place
        query = place.name
        directions = null
        syncHomeOverlays()
        loadPlaceExtras(place)
    }

    /** A long press drops a pin, then names it with the nearest street address. */
    fun dropPin(point: LonLat) {
        if (!region.onMap(point)) {
            message = "Wayline's map covers ${region.config.area ?: region.name} for now."
            return
        }
        val pin = Place.droppedPin(point)
        selectMapPlace(pin)
        addressJob?.cancel()
        addressJob = viewModelScope.launch {
            val address = runCatching { api.nearbyAddress(point) }.getOrNull() ?: return@launch
            if (selected?.id == pin.id) {
                val named = Place.droppedPin(point, address)
                selected = named
                query = named.name
            }
        }
    }

    fun dismissPlace() {
        detailsJob?.cancel()
        departuresJob?.cancel()
        extrasPlaceId = null
        detailsLoadingState = false
        departuresState = emptyList()
        departuresLoadingState = false
        departuresErrorState = null
        activeCategoryId = null
        selected = null
        query = ""
        results = emptyList()
        syncHomeOverlays()
    }

    private fun loadPlaceExtras(place: Place) {
        detailsJob?.cancel()
        departuresJob?.cancel()
        val requestId = place.id
        extrasPlaceId = requestId
        detailsLoadingState = !place.isDroppedPin
        departuresState = emptyList()
        departuresErrorState = null
        departuresLoadingState = place.isTransitStop

        if (!place.isDroppedPin) {
            detailsJob = viewModelScope.launch {
                try {
                    val details = osmApi.fetchDetails(place)
                    if (details != null && selected?.id == requestId) {
                        val updated = selected!!.mergeDetails(details)
                        selected = updated
                        if (!place.isTransitStop && updated.isTransitStop) {
                            loadDeparturesFor(updated)
                        }
                    }
                } finally {
                    if (selected?.id == requestId) detailsLoadingState = false
                }
            }
        }

        if (place.isTransitStop) {
            loadDeparturesFor(place)
        }
    }

    private fun loadDeparturesFor(place: Place) {
        departuresJob?.cancel()
        val requestId = place.id
        departuresLoadingState = true
        departuresErrorState = null
        departuresJob = viewModelScope.launch {
            try {
                val list = api.departures(place)
                if (selected?.id == requestId) {
                    departuresState = list
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                if (selected?.id == requestId) {
                    departuresErrorState = error.message
                }
            } finally {
                if (selected?.id == requestId) departuresLoadingState = false
            }
        }
    }

    fun startDirections(place: Place) {
        val origin = if (currentLocation() != null) Origin.MyLocation else null
        val mode = if (region.coverageAt(place.point, Service.TRANSIT) != null) TravelMode.TRANSIT else TravelMode.CAR
        val start = Directions(origin ?: Origin.MyLocation, place, mode)
        if (origin == null) {
            directions = start.copy(error = "Choose a starting point, or turn on location.")
            syncHomeOverlays()
            return
        }
        planTrip(start)
        syncHomeOverlays()
    }

    fun setMode(mode: TravelMode) {
        directions?.let { if (it.mode != mode) planTrip(it.copy(mode = mode)) }
    }

    fun selectJourney(index: Int) {
        directions = directions?.copy(selected = index)
    }

    fun closeDirections() {
        routeJob?.cancel()
        directions = null
        syncHomeOverlays()
    }

    fun retryDirections() {
        directions?.let { planTrip(it) }
    }

    /** Location has its first fix, so a trip waiting for a start can go ahead. */
    private fun locationAvailable() {
        val current = directions ?: return
        if (current.origin == Origin.MyLocation && current.journeys.isEmpty() && !current.loading) planTrip(current)
    }

    fun messageShown() {
        message = null
    }

    fun startGuidance() {
        val current = directions ?: return
        if (current.mode == TravelMode.TRANSIT) {
            message = "Turn-by-turn guidance is available for driving, cycling, and walking."
            return
        }
        val from = when (val origin = current.origin) {
            Origin.MyLocation -> currentLocation()
            is Origin.Chosen -> origin.place.point
        }
        if (from == null) {
            message = "Turn on location or choose a starting point first."
            return
        }
        guidanceJob?.cancel()
        guidanceLoading = true
        guidanceJob = viewModelScope.launch {
            try {
                val routes = api.navigationRoutes(from, current.destination.point, current.mode)
                val selectedRoute = routes.getOrNull(current.selected) ?: routes.first()
                guidance = guidanceSession.start(selectedRoute, current.destination, current.mode)
                syncHomeOverlays()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                message = error.message
            } finally {
                guidanceLoading = false
            }
        }
    }

    fun stopGuidance() {
        guidanceJob?.cancel()
        guidanceLoading = false
        guidanceSession.stop()
        guidance = null
        spokenPrompt = null
        syncHomeOverlays()
    }

    fun toggleGuidanceMute() {
        guidance = guidanceSession.toggleMute()
    }

    fun toggleGuidanceOverview() {
        guidance = guidanceSession.toggleOverview()
    }

    fun onGuidanceLocation(fix: LocationFix) {
        val current = guidance ?: return
        val wasRerouting = current.rerouting
        val result = guidanceSession.onLocation(fix) ?: return
        guidance = result.first
        result.second?.let { speak(it) }
        if (result.first.rerouting && !wasRerouting) {
            rerouteGuidance(fix, result.first)
        }
    }

    private fun rerouteGuidance(fix: LocationFix, current: GuidanceState) {
        guidanceJob?.cancel()
        speak("Rerouting")
        guidanceJob = viewModelScope.launch {
            try {
                val routes = api.navigationRoutes(
                    from = fix.point,
                    to = current.destination.point,
                    mode = current.mode,
                    heading = fix.bearing,
                )
                guidance = guidanceSession.onRerouted(routes.first())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                guidance = guidanceSession.onRerouteFailed()
                message = error.message
            }
        }
    }

    private fun speak(text: String) {
        if (guidance?.muted == true) return
        spokenSeq += 1
        spokenPrompt = spokenSeq to text
    }

    fun clearSpokenPrompt() {
        spokenPrompt = null
    }

    private fun planTrip(next: Directions) {
        routeJob?.cancel()
        val from = when (val origin = next.origin) {
            Origin.MyLocation -> currentLocation()
            is Origin.Chosen -> origin.place.point
        }
        if (from == null) {
            directions = next.copy(journeys = emptyList(), loading = false, error = "Choose a starting point, or turn on location.")
            return
        }
        val transit = next.mode == TravelMode.TRANSIT
        val service = if (transit) Service.TRANSIT else Service.ROUTING
        if (region.coverageAt(from, service) == null || region.coverageAt(next.destination.point, service) == null) {
            val what = if (transit) "Transit directions" else "Directions"
            directions = next.copy(journeys = emptyList(), loading = false,
                error = "$what work within ${region.coverageNames(service)} for now.")
            return
        }
        directions = next.copy(journeys = emptyList(), selected = 0, loading = true, error = null)
        routeJob = viewModelScope.launch {
            try {
                val journeys = api.plan(from, next.destination.point, next.mode)
                directions = directions?.copy(journeys = journeys, loading = false,
                    error = if (journeys.isEmpty()) "No ${next.mode.label.lowercase()} routes found." else null)
            } catch (error: CancellationException) {
                throw error
            } catch (error: WaylineException) {
                directions = directions?.copy(loading = false, error = error.message)
            }
        }
    }
}
