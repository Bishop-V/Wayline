package io.github.bishop_v.wayline.ui

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.bishop_v.wayline.BuildConfig
import io.github.bishop_v.wayline.WaylineApplication
import io.github.bishop_v.wayline.core.Bounds
import io.github.bishop_v.wayline.core.Departure
import io.github.bishop_v.wayline.core.Journey
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.NativeStyle
import io.github.bishop_v.wayline.core.OfflineArea
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.PmTilesEstimate
import io.github.bishop_v.wayline.core.QuickCategories
import io.github.bishop_v.wayline.core.QuickCategory
import io.github.bishop_v.wayline.core.Service
import io.github.bishop_v.wayline.core.TravelMode
import io.github.bishop_v.wayline.core.WaylineException
import io.github.bishop_v.wayline.core.approximateMeters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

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

enum class SearchTarget { PLACE, ORIGIN }

class MapViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as WaylineApplication
    val region = app.region
    private val api = app.api
    private val osmApi = app.osmApi
    private val offlineManager = app.offlineManager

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
    var message by mutableStateOf<String?>(null)
        private set
    private var archiveUrl by mutableStateOf<String?>(null)

    var offlineAreas by mutableStateOf(offlineManager.listAreas())
        private set
    var allowMobileData by mutableStateOf(offlineManager.allowMobileData)
        private set
    var offlineScreenOpen by mutableStateOf(false)
        private set
    var offlineSuggestedName by mutableStateOf("")
        private set
    var offlineEstimate by mutableStateOf<PmTilesEstimate?>(null)
        private set
    var offlineEstimating by mutableStateOf(false)
        private set
    var offlineDownloading by mutableStateOf(false)
        private set
    var offlineProgress by mutableStateOf<Pair<Long, Long>?>(null)
        private set
    var offlineError by mutableStateOf<String?>(null)
        private set
    var isOnline by mutableStateOf(offlineManager.isOnline())
        private set
    var activeOfflineAreaId by mutableStateOf<String?>(null)
        private set
    private var offlineTargetBounds: Bounds? = null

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

    private var searchJob: Job? = null
    private var routeJob: Job? = null
    private var addressJob: Job? = null
    private var detailsJob: Job? = null
    private var departuresJob: Job? = null
    private var offlineEstimateJob: Job? = null
    private var offlineDownloadJob: Job? = null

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
            offlineManager.online.collect { onlineNow ->
                isOnline = onlineNow
                if (onlineNow && archiveUrl == null) {
                    archiveUrl = runCatching { api.mapArchiveUrl(region.config.archive) }.getOrNull()
                }
            }
        }
    }

    private val styles = mutableMapOf<String, String>()

    /**
     * Online style when connected, or local file:// PMTiles/fonts/sprites style for a downloaded area
     * when offline (airplane mode).
     */
    fun style(dark: Boolean): String? {
        val online = isOnline && archiveUrl != null
        if (online) {
            val archive = archiveUrl!!
            return styles.getOrPut("online:$dark:$archive") {
                val file = if (dark) "styles/dark.json" else "styles/light.json"
                val json = app.assets.open(file).bufferedReader().use { it.readText() }
                NativeStyle.resolve(json, BuildConfig.WAYLINE_SERVER, archive)
            }
        }
        val focusPoint = selected?.point ?: cameraCenter()
        val area = offlineAreas.firstOrNull { it.id == activeOfflineAreaId && focusPoint in it.bounds }
            ?: offlineAreas.firstOrNull { focusPoint in it.bounds }
            ?: offlineAreas.firstOrNull { it.id == activeOfflineAreaId }
            ?: offlineAreas.firstOrNull()
            ?: return null
        val archiveFile = offlineManager.archiveFile(area)
        if (!archiveFile.exists()) return null
        return styles.getOrPut("offline:$dark:${area.id}") {
            val file = if (dark) "styles/dark.json" else "styles/light.json"
            val json = app.assets.open(file).bufferedReader().use { it.readText() }
            NativeStyle.resolveOffline(
                json,
                localArchivePath = archiveFile.absolutePath,
                localAssetsRootPath = offlineManager.assetsRootDir.absolutePath,
            )
        }
    }

    fun isOnUnmeteredWifi(): Boolean = offlineManager.isUnmeteredWifi()

    fun openOfflineAreas(visibleBounds: Bounds?) {
        val target = visibleBounds ?: region.mapBounds
        offlineTargetBounds = target
        offlineScreenOpen = true
        offlineError = null
        offlineAreas = offlineManager.listAreas()
        offlineSuggestedName = selected?.name?.takeIf { selected?.isDroppedPin == false }
            ?: if (region.onMap(target.center)) {
                region.config.area ?: region.name
            } else {
                String.format(Locale.US, "%.2f, %.2f", target.center.lat, target.center.lon)
            }
        refreshOfflineEstimate(target)
    }

    fun closeOfflineAreas() {
        offlineEstimateJob?.cancel()
        offlineScreenOpen = false
        offlineError = null
    }

    private fun refreshOfflineEstimate(bounds: Bounds) {
        offlineEstimateJob?.cancel()
        offlineEstimate = null
        if (!offlineManager.isOnline()) {
            offlineEstimating = false
            return
        }
        offlineEstimating = true
        offlineError = null
        offlineEstimateJob = viewModelScope.launch {
            try {
                val url = archiveUrl ?: api.mapArchiveUrl(region.config.archive).also { archiveUrl = it }
                offlineEstimate = offlineManager.estimateArea(url, bounds)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                offlineError = error.message
            } finally {
                offlineEstimating = false
            }
        }
    }

    fun updateAllowMobileData(enabled: Boolean) {
        offlineManager.allowMobileData = enabled
        allowMobileData = enabled
        if (offlineError?.contains("Wi-Fi", ignoreCase = true) == true) offlineError = null
    }

    fun startOfflineDownload(areaName: String) {
        val bounds = offlineTargetBounds ?: return
        offlineDownloadJob?.cancel()
        offlineDownloading = true
        offlineProgress = 0L to 1L
        offlineError = null
        offlineDownloadJob = viewModelScope.launch {
            try {
                val url = archiveUrl ?: api.mapArchiveUrl(region.config.archive).also { archiveUrl = it }
                val area = offlineManager.downloadArea(url, areaName, bounds) { done, total ->
                    offlineProgress = done to total
                }
                offlineAreas = offlineManager.listAreas()
                activeOfflineAreaId = area.id
                message = "Downloaded ${area.name} for offline use."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                offlineError = error.message
            } finally {
                offlineDownloading = false
                offlineProgress = null
            }
        }
    }

    fun cancelOfflineDownload() {
        offlineDownloadJob?.cancel()
        offlineDownloading = false
        offlineProgress = null
    }

    fun renameOfflineArea(id: String, newName: String) {
        offlineAreas = offlineManager.renameArea(id, newName)
    }

    fun deleteOfflineArea(id: String) {
        offlineAreas = offlineManager.deleteArea(id)
        styles.keys.removeAll { it.endsWith(":$id") }
        if (activeOfflineAreaId == id) activeOfflineAreaId = offlineAreas.firstOrNull()?.id
    }

    fun openOfflineAreaOnMap(area: OfflineArea, jump: (Bounds) -> Unit) {
        activeOfflineAreaId = area.id
        offlineScreenOpen = false
        jump(area.bounds)
    }

    fun openSearch(target: SearchTarget = SearchTarget.PLACE) {
        searchTarget = target
        searchOpen = true
        if (target == SearchTarget.ORIGIN) updateQuery("")
    }

    fun closeSearch() {
        searchOpen = false
        searchJob?.cancel()
        if (searchTarget == SearchTarget.ORIGIN) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
        }
    }

    fun hourZoneFor(point: LonLat, now: Instant = Instant.now()): ZoneId? {
        if (region.onMap(point)) return region.zoneAt(now)
        val here = currentLocation()
        if (here != null && approximateMeters(here, point) < 150_000.0) return ZoneId.systemDefault()
        return null
    }

    fun selectCategory(category: QuickCategory) {
        if (activeCategoryId == category.id) {
            activeCategoryId = null
            searchOpen = false
            selected = null
            updateQuery("")
            return
        }
        activeCategoryId = category.id
        searchTarget = SearchTarget.PLACE
        searchOpen = true
        selected = null
        directions = null
        query = category.title
        searchError = null
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            searching = true
            try {
                executeSearch(category.title)
            } finally {
                searching = false
            }
        }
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
            delay(250)
            searching = true
            try {
                executeSearch(text.trim())
            } finally {
                searching = false
            }
        }
    }

    private suspend fun executeSearch(q: String) {
        val origin = currentLocation() ?: cameraCenter()
        if (!offlineManager.isOnline()) {
            val hits = offlineManager.searchOffline(q, near = origin)
            results = hits
            if (hits.isEmpty()) {
                searchError = if (offlineAreas.isEmpty()) {
                    "You're offline. Download an offline area to search without a connection."
                } else {
                    "No offline places match \"$q\"."
                }
            }
            return
        }
        try {
            val remote = api.geocode(q, origin)
            if (remote.isNotEmpty()) {
                results = remote
            } else {
                val localHits = if (offlineAreas.isNotEmpty()) offlineManager.searchOffline(q, near = origin) else emptyList()
                results = localHits
                if (localHits.isEmpty()) searchError = "No places match \"$q\"."
            }
        } catch (error: WaylineException) {
            if (offlineAreas.isNotEmpty()) {
                val localHits = offlineManager.searchOffline(q, near = origin)
                if (localHits.isNotEmpty()) {
                    results = localHits
                    return
                }
            }
            searchError = error.message
        }
    }

    fun clearSearch() {
        activeCategoryId = null
        updateQuery("")
        if (!searchOpen) dismissPlace()
    }

    fun choose(place: Place) {
        searchOpen = false
        if (searchTarget == SearchTarget.ORIGIN) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
            directions?.let { planTrip(it.copy(origin = Origin.Chosen(place))) }
            return
        }
        activeCategoryId = null
        query = place.name
        selected = place
        directions = null
        loadPlaceExtras(place)
    }

    fun chooseMyLocationAsOrigin() {
        searchOpen = false
        searchTarget = SearchTarget.PLACE
        query = selected?.name ?: ""
        directions?.let { planTrip(it.copy(origin = Origin.MyLocation)) }
    }

    /** A place someone tapped on the map, such as a shop label. */
    fun selectMapPlace(place: Place) {
        searchOpen = false
        activeCategoryId = null
        selected = place
        query = place.name
        directions = null
        loadPlaceExtras(place)
    }

    /** A long press drops a pin, then names it with the nearest street address. */
    fun dropPin(point: LonLat) {
        if (!region.onMap(point) && offlineManager.areaCovering(point) == null) {
            message = "Wayline's map covers ${region.config.area ?: region.name} for now."
            return
        }
        val pin = Place.droppedPin(point)
        selectMapPlace(pin)
        if (!offlineManager.isOnline()) return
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
    }

    private fun loadPlaceExtras(place: Place) {
        detailsJob?.cancel()
        departuresJob?.cancel()
        val requestId = place.id
        extrasPlaceId = requestId
        departuresState = emptyList()

        if (!offlineManager.isOnline()) {
            detailsLoadingState = false
            departuresLoadingState = false
            departuresErrorState = if (place.isTransitStop) "Departures need an internet connection." else null
            return
        }

        detailsLoadingState = !place.isDroppedPin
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
        if (!offlineManager.isOnline()) {
            directions = start.copy(error = "Directions need an internet connection.")
            return
        }
        if (origin == null) {
            directions = start.copy(error = "Choose a starting point, or turn on location.")
            return
        }
        planTrip(start)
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

    private fun planTrip(next: Directions) {
        routeJob?.cancel()
        if (!offlineManager.isOnline()) {
            directions = next.copy(
                journeys = emptyList(),
                loading = false,
                error = "Directions need an internet connection.",
            )
            return
        }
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
                val msg = if (!offlineManager.isOnline()) "Directions need an internet connection." else error.message
                directions = directions?.copy(loading = false, error = msg)
            }
        }
    }
}
