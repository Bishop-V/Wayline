package io.github.bishop_v.wayline.ui

import android.app.Application
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.bishop_v.wayline.BuildConfig
import io.github.bishop_v.wayline.WaylineApplication
import io.github.bishop_v.wayline.core.AirMap
import io.github.bishop_v.wayline.core.Bounds
import io.github.bishop_v.wayline.core.Departure
import io.github.bishop_v.wayline.core.GuidanceSession
import io.github.bishop_v.wayline.core.GuidanceSound
import io.github.bishop_v.wayline.core.GuidanceState
import io.github.bishop_v.wayline.core.HomeBackAction
import io.github.bishop_v.wayline.core.HomeNavigationState
import io.github.bishop_v.wayline.core.HomeTab
import io.github.bishop_v.wayline.core.Journey
import io.github.bishop_v.wayline.core.LocationFix
import io.github.bishop_v.wayline.core.LayerCatalog
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.MapLayerState
import io.github.bishop_v.wayline.core.NativeStyle
import io.github.bishop_v.wayline.core.OfflineArea
import io.github.bishop_v.wayline.core.OfflineSelectionBox
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.PlacePhoto
import io.github.bishop_v.wayline.core.PlaceReviews
import io.github.bishop_v.wayline.core.PmTilesEstimate
import io.github.bishop_v.wayline.core.QuickCategories
import io.github.bishop_v.wayline.core.QuickCategory
import io.github.bishop_v.wayline.core.RecentSearch
import io.github.bishop_v.wayline.core.ListSync
import io.github.bishop_v.wayline.core.ListSyncCrypto
import io.github.bishop_v.wayline.core.SavedListRules
import io.github.bishop_v.wayline.core.SignedOutException
import io.github.bishop_v.wayline.core.SavedLists
import io.github.bishop_v.wayline.core.RecentSearches
import io.github.bishop_v.wayline.core.SearchAreaPrompt
import io.github.bishop_v.wayline.core.SearchFilter
import io.github.bishop_v.wayline.core.SelectionHandle
import io.github.bishop_v.wayline.core.Service
import io.github.bishop_v.wayline.core.SheetDetent
import io.github.bishop_v.wayline.core.TravelMode
import io.github.bishop_v.wayline.core.TripOptions
import io.github.bishop_v.wayline.core.TripStop
import io.github.bishop_v.wayline.core.TripTiming
import io.github.bishop_v.wayline.core.WaylineException
import io.github.bishop_v.wayline.core.approximateMeters
import io.github.bishop_v.wayline.core.serverPlaceId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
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
    /** Stops on the way, in order. */
    val stops: List<Place> = emptyList(),
    val timing: TripTiming = TripTiming.Now,
    val options: TripOptions = TripOptions(),
    val journeys: List<Journey> = emptyList(),
    /** The quickest time found for each travel mode, shown on the mode tabs. */
    val modeTimes: Map<TravelMode, Double> = emptyMap(),
    val selected: Int = 0,
    val loading: Boolean = false,
    val error: String? = null,
    /** A step picked in the step list, shown up close on the map. */
    val focus: LonLat? = null,
)

enum class SearchTarget { PLACE, ORIGIN, DESTINATION, STOP }

class MapViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as WaylineApplication
    val region = app.region
    val serverBase: String = BuildConfig.WAYLINE_SERVER
    private val api = app.api
    private val osmApi = app.osmApi
    private val offlineManager = app.offlineManager
    private var editingStop: Int? = null

    /** The stops on the way for the trip being guided, so a reroute still goes through the ones not reached yet. */
    private var guidanceStops: List<LonLat> = emptyList()
    private var guidanceOptions = TripOptions()
    private var rerouteAnnounced = false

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
    var guidanceStepsOpen by mutableStateOf(false)
        private set
    var guidanceFocus by mutableStateOf<LonLat?>(null)
        private set
    private var arrivalKey: String? = null
    private var arrivalJob: Job? = null

    /** Says a direction aloud. Called directly, since the screen's own updates stop while the phone is locked. */
    var onSpeak: ((String) -> Unit)? = null
    var message by mutableStateOf<String?>(null)
        private set
    private var archiveUrl by mutableStateOf<String?>(null)

    val layerCatalog = app.layerCatalog
    private val layerStore = application.getSharedPreferences("map_layers", Context.MODE_PRIVATE)

    /** What the layers sheet is set to. */
    var mapLayers by mutableStateOf(layerCatalog.read(layerStore.getString("choices", null)))
        private set

    /** What the map can draw of that right now. Guidance keeps to the default map, which is the clearest to follow. */
    val shownLayers: MapLayerState
        get() = if (guidance != null) MapLayerState() else layerCatalog.usable(mapLayers, isOnline)
    var airMap by mutableStateOf(AirMap())
        private set
    private var airJob: Job? = null
    private var airFailureShown = false

    var offlineAreas by mutableStateOf(offlineManager.listAreas())
        private set
    var allowMobileData by mutableStateOf(offlineManager.allowMobileData)
        private set
    val offlineScreenOpen: Boolean
        get() = homeState.offlineAreasOpen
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
    var serverReachable by mutableStateOf(true)
        private set
    var activeOfflineAreaId by mutableStateOf<String?>(null)
        private set
    var selectingOfflineArea by mutableStateOf(false)
        private set
    var selectionBox by mutableStateOf(OfflineSelectionBox())
        private set
    var pendingResumeName by mutableStateOf(offlineManager.pendingResumeName())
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

    private var mediaPlaceId by mutableStateOf<String?>(null)
    private var photosState by mutableStateOf<List<PlacePhoto>>(emptyList())
    private var reviewsState by mutableStateOf<PlaceReviews?>(null)
    private var reviewsErrorState by mutableStateOf<String?>(null)
    private var mediaJob: Job? = null
    val photos: List<PlacePhoto>
        get() = if (mediaPlaceId == selected?.id) photosState else emptyList()

    /** Null while the reviews are loading. */
    val reviews: PlaceReviews?
        get() = if (mediaPlaceId == selected?.id) reviewsState else null
    val reviewsError: String?
        get() = if (mediaPlaceId == selected?.id) reviewsErrorState else null

    private val savedListStore = SavedListStore(application)
    /** The person's saved lists, kept on this device only. */
    var savedLists by mutableStateOf(savedListStore.load())
        private set
    /** The list open in the You tab, whose places the map shows. */
    var openListId by mutableStateOf<String?>(null)
        private set
    val openList get() = openListId?.let { SavedListRules.listById(savedLists, it) }
    /** Whether the Save picker is open for the selected place. */
    var savePickerOpen by mutableStateOf(false)
        private set

    private fun changeLists(next: SavedLists) {
        savedLists = next
        savedListStore.save(next)
        listsEdited()
    }

    // Signing in is optional. While signed in, saved lists sync with the account's other devices.
    private val accountStore = DeviceAccountStore(application)
    var deviceSignIn by mutableStateOf(accountStore.signIn())
        private set
    var listSyncMode by mutableStateOf(ListSyncMode.OFF)
        private set

    // OpenStreetMap contributions: edits, missing places, one-tap questions, and public notes.
    val contributionsConfig = app.contributionsConfig
    private val osmContribute = app.osmContribute
    private val osmSessionStore = OsmSessionStore(application)
    var osmUseTestServer by mutableStateOf(osmSessionStore.loadUseTestServer())
        private set
    val osmEndpoint get() = contributionsConfig.endpoint(osmUseTestServer)
    var osmSession by mutableStateOf(
        osmSessionStore.loadSession()?.takeIf { it.server == contributionsConfig.endpoint(osmSessionStore.loadUseTestServer()).api },
    )
        private set
    var osmBusy by mutableStateOf(false)
        private set
    var osmError by mutableStateOf<String?>(null)
        private set
    var handledOsmIds by mutableStateOf(osmSessionStore.loadHandledOsmIds())
        private set
    var suggestEditPlace by mutableStateOf<Place?>(null)
        private set
    var suggestEditInitialNote by mutableStateOf("")
        private set
    var suggestEditLoaded by mutableStateOf<io.github.bishop_v.wayline.core.LoadedOsmElement?>(null)
        private set
    var suggestEditLoading by mutableStateOf(false)
        private set
    var pickingNewPlacePin by mutableStateOf(false)
        private set
    var newPlacePoint by mutableStateOf<LonLat?>(null)
        private set
    var nearbyOsmDuplicates by mutableStateOf<List<io.github.bishop_v.wayline.core.NearbyOsmFeature>>(emptyList())
        private set
    var loadingOsmDuplicates by mutableStateOf(false)
        private set
    var publicNoteOpen by mutableStateOf(false)
        private set
    var accountBusy by mutableStateOf(false)
        private set
    var accountError by mutableStateOf<String?>(null)
        private set
    private var syncJob: Job? = null
    private var syncAgain = false
    private var editTimer: Job? = null

    fun signIn(username: String, password: String) {
        if (accountBusy) return
        accountBusy = true
        accountError = null
        viewModelScope.launch {
            try {
                val signIn = api.signIn(username, password, "Wayline on " + android.os.Build.MODEL)
                accountStore.saveSignIn(signIn)
                deviceSignIn = signIn
                syncLists()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                accountError = error.message ?: "Couldn't sign in. Try again."
            } finally {
                accountBusy = false
            }
        }
    }

    /** Signs this phone out. Its lists stay on it. */
    fun signOut() {
        val signIn = deviceSignIn ?: return
        syncJob?.cancel()
        accountStore.forget()
        deviceSignIn = null
        listSyncMode = ListSyncMode.OFF
        accountError = null
        viewModelScope.launch { runCatching { api.signOut(signIn.token) } }
    }

    private fun listsEdited() {
        if (deviceSignIn == null) return
        editTimer?.cancel()
        editTimer = viewModelScope.launch {
            delay(1500)
            syncLists()
        }
    }

    /** Syncs the lists with the account, when signed in; a sync asked for during one runs after it. */
    fun syncLists() {
        val signIn = deviceSignIn ?: return
        if (syncJob?.isActive == true) {
            syncAgain = true
            return
        }
        syncJob = viewModelScope.launch {
            try {
                val key = api.syncKey(signIn.token)
                if (key == null) {
                    accountStore.saveSyncKey(null)
                    listSyncMode = ListSyncMode.PRIVATE
                    return@launch
                }
                if (accountStore.syncKey() != key) accountStore.saveSyncKey(key)
                val before = savedLists
                val result = ListSync.sync(
                    api.listSyncServer(signIn.token),
                    ListSyncCrypto(key),
                    accountStore.syncState(signIn.accountId),
                    before,
                )
                if (savedLists !== before) {
                    // Edited while this sync ran: keep the edit, and sync again from where the last sync got to.
                    syncAgain = true
                    return@launch
                }
                if (result.changed) {
                    savedLists = result.lists
                    savedListStore.save(result.lists)
                }
                accountStore.saveSyncState(signIn.accountId, result.state)
                listSyncMode = ListSyncMode.SERVER
                if (result.again) syncAgain = true
            } catch (error: CancellationException) {
                throw error
            } catch (error: SignedOutException) {
                // The server no longer knows this sign-in, such as after a password change elsewhere.
                accountStore.forget()
                deviceSignIn = null
                listSyncMode = ListSyncMode.OFF
                accountError = "You were signed out on the server. Sign in again to sync your lists."
            } catch (error: Exception) {
                // Offline or the server is busy: the lists stay as they are, and the next sync tries again.
            } finally {
                if (syncAgain) {
                    syncAgain = false
                    viewModelScope.launch(Dispatchers.Main) { syncLists() }
                }
            }
        }
    }

    fun openSavePicker() { savePickerOpen = selected != null }
    fun closeSavePicker() { savePickerOpen = false }

    fun toggleSaved(listId: String) {
        val place = selected ?: return
        changeLists(SavedListRules.togglePlace(savedLists, listId, place))
    }

    /** Makes a new list, and saves the selected place on it when the Save picker is open. */
    fun newList(name: String, description: String = "", icon: String = "bookmark", color: String? = null) {
        val (next, list) = SavedListRules.createList(savedLists, name, icon = icon, color = color, description = description) ?: return
        val place = selected
        changeLists(if (savePickerOpen && place != null) SavedListRules.togglePlace(next, list.id, place) else next)
    }

    fun editSavedList(id: String, name: String, description: String, icon: String, color: String) =
        changeLists(SavedListRules.editList(savedLists, id, name = name, description = description, icon = icon, color = color))

    fun openSavedList(id: String?) { openListId = id }
    fun setListShown(id: String, shown: Boolean) = changeLists(SavedListRules.setShown(savedLists, id, shown))
    fun deleteSavedList(id: String) {
        changeLists(SavedListRules.deleteList(savedLists, id))
        if (openListId == id && SavedListRules.listById(savedLists, id) == null) openListId = null
    }
    fun removeSavedPlace(listId: String, place: Place) = changeLists(SavedListRules.removePlace(savedLists, listId, place))
    fun savedListNames(place: Place) = SavedListRules.listsWith(savedLists, place).map { it.name }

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
    private var offlineEstimateJob: Job? = null
    private var offlineDownloadJob: Job? = null
    private var offlineDownloadRun = 0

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
        syncLists()
        viewModelScope.launch {
            offlineManager.online.collect { onlineNow ->
                isOnline = onlineNow
                if (onlineNow) {
                    serverReachable = true
                    if (archiveUrl == null) {
                        archiveUrl = runCatching { api.mapArchiveUrl(region.config.archive) }.getOrNull()
                        archiveUrl?.let { offlineManager.lastArchiveUrl = it }
                    }
                }
            }
        }
        viewModelScope.launch {
            offlineManager.downloadState.collect { state ->
                offlineDownloading = state.active
                offlineProgress = if (state.active) {
                    state.downloadedBytes to state.totalBytes.coerceAtLeast(1L)
                } else {
                    null
                }
                pendingResumeName = offlineManager.pendingResumeName()
                state.completedArea?.let { area ->
                    offlineAreas = offlineManager.listAreas()
                    activeOfflineAreaId = area.id
                    message = "Downloaded ${area.name} for offline use."
                    offlineManager.clearDownloadMessage()
                }
                state.error?.let { err ->
                    offlineError = err
                    offlineManager.clearDownloadMessage()
                }
            }
        }
    }

    fun onMapLoadFailed() {
        serverReachable = false
    }

    private val styles = mutableMapOf<String, String>()

    /** The middle of the map when it last came to rest, so the style can change as the map moves to another area. */
    private var viewCenter by mutableStateOf<LonLat?>(null)

    /**
     * The online map, or the downloaded area in view when there's no connection or the server can't be reached.
     * Where no area reaches, the online map stays, since the phone still holds the parts of it seen lately.
     */
    fun chooseMapType(type: String) = keepLayers(mapLayers.choose(type))

    fun toggleMapDetail(detail: String) {
        airFailureShown = false
        keepLayers(mapLayers.toggle(detail))
    }

    private fun keepLayers(next: MapLayerState) {
        mapLayers = next
        layerStore.edit().putString("choices", next.saved()).apply()
    }

    /** Reads the air quality over the map view, a [width] by [height] dp rectangle, while that layer is on. */
    fun loadAirQuality(view: Bounds, width: Double, height: Double) {
        airJob?.cancel()
        if (LayerCatalog.AIR_QUALITY !in shownLayers.details) {
            airMap = AirMap()
            return
        }
        airJob = viewModelScope.launch {
            val grid = LayerCatalog.airGrid(view, width, height)
            try {
                airMap = AirMap(layerCatalog.readings(grid.points, api.airQuality(grid.points)), grid.radius)
            } catch (error: WaylineException) {
                // Once is enough: the map asks again every time it moves.
                if (!airFailureShown) message = error.message
                airFailureShown = true
            }
        }
    }

    fun style(dark: Boolean): String? {
        val center = viewCenter ?: cameraCenter()
        val useOffline = !isOnline || !serverReachable
        val here = if (useOffline) offlineAreas.filter { center in it.bounds && offlineManager.archiveFile(it).exists() } else emptyList()
        val area = here.firstOrNull { it.id == activeOfflineAreaId } ?: here.firstOrNull()
        if (area == null) {
            val archive = archiveUrl ?: offlineManager.lastArchiveUrl.takeIf { useOffline } ?: return null
            return styles.getOrPut("online:$dark:$archive") {
                val file = if (dark) "styles/dark.json" else "styles/light.json"
                val json = app.assets.open(file).bufferedReader().use { it.readText() }
                NativeStyle.resolve(json, BuildConfig.WAYLINE_SERVER, archive)
            }
        }
        val archiveFile = offlineManager.archiveFile(area)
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
        selectingOfflineArea = false
        homeState = homeState.copy(accountOpen = false, offlineAreasOpen = true)
        offlineError = null
        offlineAreas = offlineManager.listAreas()
        pendingResumeName = offlineManager.pendingResumeName()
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
        selectingOfflineArea = false
        homeState = homeState.copy(offlineAreasOpen = false)
        offlineError = null
    }

    fun beginSelectingOfflineArea(boundsFromBox: (OfflineSelectionBox) -> Bounds) {
        homeState = homeState.copy(offlineAreasOpen = false)
        selectionBox = OfflineSelectionBox()
        selectingOfflineArea = true
        val bounds = boundsFromBox(selectionBox)
        offlineTargetBounds = bounds
        refreshOfflineEstimate(bounds, debounceMs = 0L)
    }

    fun updateOfflineSelectionBox(
        handle: SelectionHandle,
        dx: Double,
        dy: Double,
        boundsFromBox: (OfflineSelectionBox) -> Bounds,
    ) {
        selectionBox = selectionBox.dragged(handle, dx, dy)
        val bounds = boundsFromBox(selectionBox)
        offlineTargetBounds = bounds
        refreshOfflineEstimate(bounds, debounceMs = 300L)
    }

    fun updateOfflineSelectionBounds(bounds: Bounds) {
        if (!selectingOfflineArea) return
        offlineTargetBounds = bounds
        refreshOfflineEstimate(bounds, debounceMs = 300L)
    }

    fun confirmOfflineSelection(bounds: Bounds) {
        offlineTargetBounds = bounds
        selectingOfflineArea = false
        homeState = homeState.copy(offlineAreasOpen = true)
        offlineSuggestedName = selected?.name?.takeIf { selected?.isDroppedPin == false }
            ?: if (region.onMap(bounds.center)) {
                region.config.area ?: region.name
            } else {
                String.format(Locale.US, "%.2f, %.2f", bounds.center.lat, bounds.center.lon)
            }
        refreshOfflineEstimate(bounds, debounceMs = 0L)
    }

    fun cancelOfflineSelection() {
        offlineEstimateJob?.cancel()
        selectingOfflineArea = false
        homeState = homeState.copy(offlineAreasOpen = true)
    }

    private fun refreshOfflineEstimate(bounds: Bounds, debounceMs: Long = 0L) {
        offlineEstimateJob?.cancel()
        offlineEstimate = null
        if (!offlineManager.isOnline()) {
            offlineEstimating = false
            return
        }
        offlineEstimating = true
        offlineError = null
        offlineEstimateJob = viewModelScope.launch {
            if (debounceMs > 0L) delay(debounceMs)
            try {
                val url = archiveUrl ?: api.mapArchiveUrl(region.config.archive).also { archiveUrl = it }
                offlineEstimate = offlineManager.estimateArea(url, bounds)
                serverReachable = true
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                serverReachable = false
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
        offlineError = null
        viewModelScope.launch {
            val url = archiveUrl ?: runCatching {
                api.mapArchiveUrl(region.config.archive)
            }.getOrNull()?.also { archiveUrl = it }
            if (url == null) {
                serverReachable = false
                offlineError = "The map is unavailable right now."
                return@launch
            }
            offlineManager.startDownload(
                archiveUrl = url,
                name = areaName,
                bounds = bounds,
                estimatedBytes = offlineEstimate?.tileBytes ?: 0L,
            )
        }
    }

    fun cancelOfflineDownload() {
        offlineDownloadRun++
        offlineDownloadJob?.cancel()
        offlineManager.cancelDownload()
        pendingResumeName = offlineManager.pendingResumeName()
    }

    fun resumeOfflineDownload() {
        offlineError = null
        offlineManager.resumeDownload()
    }

    fun discardPendingOfflineDownload() {
        offlineManager.discardPendingDownload()
        pendingResumeName = offlineManager.pendingResumeName()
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
        homeState = homeState.copy(offlineAreasOpen = false)
        jump(area.bounds)
    }

    fun openSearch(target: SearchTarget = SearchTarget.PLACE) {
        searchTarget = target
        searchOpen = true
        if (target != SearchTarget.PLACE) updateQuery("")
        syncHomeOverlays()
    }

    fun openDirectionsSearch() {
        openSearch(SearchTarget.DESTINATION)
    }

    fun closeSearch() {
        searchOpen = false
        searchJob?.cancel()
        if (searchTarget != SearchTarget.PLACE) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
        }
        syncHomeOverlays()
    }

    fun selectTab(tab: HomeTab) {
        homeState = homeState.selectTab(tab)
        if (tab == HomeTab.YOU) syncLists()
    }

    fun setSheetDetent(detent: SheetDetent) {
        homeState = homeState.copy(detent = detent)
    }

    fun setPlaceDetent(detent: SheetDetent) {
        homeState = homeState.copy(placeDetent = detent)
    }

    fun setResultsDetent(detent: SheetDetent) {
        homeState = homeState.copy(resultsDetent = detent)
    }

    fun setDirectionsDetent(detent: SheetDetent) {
        homeState = homeState.copy(directionsDetent = detent)
    }

    fun openAccount() {
        homeState = homeState.copy(accountOpen = true)
    }

    fun closeAccount() {
        homeState = homeState.copy(accountOpen = false)
    }

    fun handleBack(): Boolean {
        if (pickingNewPlacePin) {
            cancelAddMissingPlace()
            return true
        }
        if (guidanceStepsOpen) {
            closeGuidanceSteps()
            return true
        }
        if (guidance?.powerSaving == true) {
            setGuidancePowerSaving(false)
            return true
        }
        val result = homeState.back()
        when (result.action) {
            HomeBackAction.CLOSE_OFFLINE_AREAS -> closeOfflineAreas()
            HomeBackAction.CLOSE_ACCOUNT -> closeAccount()
            HomeBackAction.END_GUIDANCE -> stopGuidance()
            HomeBackAction.CLOSE_SEARCH -> closeSearch()
            HomeBackAction.COLLAPSE_OVERLAY_SHEET -> homeState = result.state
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
                if (!offlineManager.isOnline()) {
                    nearbyPlaces = offlineManager.nearbyOffline(center, limit = 10)
                    if (nearbyPlaces.isEmpty()) {
                        nearbyError = if (offlineAreas.isEmpty()) {
                            "You're offline. Download an offline area to browse without a connection."
                        } else {
                            "No downloaded places near here."
                        }
                    }
                    return@launch
                }
                nearbyPlaces = api.nearbyPlaces(center, limit = 10)
                serverReachable = true
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                serverReachable = false
                val fallback = if (offlineAreas.isNotEmpty()) offlineManager.nearbyOffline(center, limit = 10) else emptyList()
                if (fallback.isNotEmpty()) {
                    nearbyPlaces = fallback
                } else {
                    nearbyError = error.message
                }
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
    var currentZoom by mutableStateOf(13.0)
        private set

    fun onMapViewportChanged(center: LonLat, zoom: Double? = null) {
        viewCenter = center
        currentZoom = zoom ?: cameraZoom()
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
        homeState = homeState.copy(resultsDetent = SheetDetent.HALF)
        runFullSearch(category.title, category = category.id, near = cameraCenter())
    }

    fun submitSearch(explicitQuery: String? = null) {
        val text = (explicitQuery ?: query).trim()
        if (text.isEmpty()) return
        searchOpen = false
        searchJob?.cancel()
        if (searchTarget != SearchTarget.PLACE) {
            results.firstOrNull()?.let { choose(it) }
            return
        }
        query = text
        selected = null
        directions = null
        recordRecentQuery(text)
        homeState = homeState.copy(resultsDetent = SheetDetent.HALF)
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
                val searchQuery = text.ifBlank { category.orEmpty() }
                if (!offlineManager.isOnline()) {
                    val hits = offlineManager.searchOffline(searchQuery, near = near, limit = 20)
                    searchResultPlaces = hits
                    if (hits.isEmpty()) {
                        searchResultsError = if (offlineAreas.isEmpty()) {
                            "You're offline. Download an offline area to search without a connection."
                        } else {
                            "No offline places match \"$searchQuery\"."
                        }
                    }
                    return@launch
                }
                val found = api.search(query = text, near = near, category = category)
                serverReachable = true
                if (found.isNotEmpty()) {
                    searchResultPlaces = found
                } else {
                    val localHits = if (offlineAreas.isNotEmpty()) offlineManager.searchOffline(searchQuery, near = near, limit = 20) else emptyList()
                    searchResultPlaces = localHits
                    if (localHits.isEmpty()) searchResultsError = "No matching places found."
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                serverReachable = false
                val searchQuery = text.ifBlank { category.orEmpty() }
                val localHits = if (offlineAreas.isNotEmpty()) offlineManager.searchOffline(searchQuery, near = near, limit = 20) else emptyList()
                if (localHits.isNotEmpty()) {
                    searchResultPlaces = localHits
                } else {
                    searchResultsError = error.message
                }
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
            val q = text.trim()
            val near = currentLocation() ?: cameraCenter()
            try {
                if (!offlineManager.isOnline()) {
                    val hits = offlineManager.searchOffline(q, near = near, limit = 5)
                    results = hits
                    if (hits.isEmpty()) {
                        searchError = if (offlineAreas.isEmpty()) {
                            "You're offline. Download an offline area to search without a connection."
                        } else {
                            "No offline places match \"$q\"."
                        }
                    }
                    return@launch
                }
                val remote = api.suggest(q, near, limit = 5)
                serverReachable = true
                if (remote.isNotEmpty()) {
                    results = remote
                } else {
                    val localHits = if (offlineAreas.isNotEmpty()) offlineManager.searchOffline(q, near = near, limit = 5) else emptyList()
                    results = localHits
                    if (localHits.isEmpty()) searchError = "No places match \"$q\"."
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                serverReachable = false
                val localHits = if (offlineAreas.isNotEmpty()) offlineManager.searchOffline(q, near = near, limit = 5) else emptyList()
                if (localHits.isNotEmpty()) {
                    results = localHits
                } else {
                    searchError = error.message
                }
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
        if (searchTarget == SearchTarget.STOP) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
            directions?.let { trip ->
                val index = editingStop
                val stops = if (index != null && index in trip.stops.indices) {
                    trip.stops.toMutableList().also { it[index] = place }
                } else {
                    trip.stops + place
                }
                val mode = if (trip.mode == TravelMode.TRANSIT) TravelMode.CAR else trip.mode
                planTrip(trip.copy(stops = stops, mode = mode), refreshTimes = true)
            }
            editingStop = null
            syncHomeOverlays()
            return
        }
        if (searchTarget == SearchTarget.ORIGIN) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
            directions?.let { planTrip(it.copy(origin = Origin.Chosen(place)), refreshTimes = true) }
            syncHomeOverlays()
            return
        }
        if (searchTarget == SearchTarget.DESTINATION) {
            searchTarget = SearchTarget.PLACE
            activeCategoryId = null
            query = place.name
            results = emptyList()
            selected = place
            homeState = homeState.copy(placeDetent = SheetDetent.HALF)
            recordRecentPlace(place)
            loadPlaceExtras(place)
            val trip = directions
            if (trip != null) planTrip(trip.copy(destination = place), refreshTimes = true) else startDirections(place)
            syncHomeOverlays()
            return
        }
        activeCategoryId = null
        query = place.name
        selected = place
        directions = null
        homeState = homeState.copy(placeDetent = SheetDetent.HALF)
        recordRecentPlace(place)
        syncHomeOverlays()
        loadPlaceExtras(place)
    }

    fun chooseMyLocationAsOrigin() {
        searchOpen = false
        searchTarget = SearchTarget.PLACE
        query = selected?.name ?: ""
        directions?.let { planTrip(it.copy(origin = Origin.MyLocation), refreshTimes = true) }
        syncHomeOverlays()
    }

    /** A place someone tapped on the map, such as a shop label. */
    fun selectMapPlace(place: Place) {
        searchOpen = false
        activeCategoryId = null
        selected = place
        query = place.name
        directions = null
        homeState = homeState.copy(placeDetent = SheetDetent.HALF)
        syncHomeOverlays()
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
        syncHomeOverlays()
    }

    private fun loadPlaceExtras(place: Place) {
        detailsJob?.cancel()
        departuresJob?.cancel()
        mediaJob?.cancel()
        val requestId = place.id
        extrasPlaceId = requestId
        departuresState = emptyList()

        if (!offlineManager.isOnline()) {
            detailsLoadingState = false
            departuresLoadingState = false
            departuresErrorState = if (place.isTransitStop) "Departures need an internet connection." else null
            mediaPlaceId = requestId
            photosState = emptyList()
            reviewsState = PlaceReviews()
            reviewsErrorState = null
            return
        }

        detailsLoadingState = !place.isDroppedPin
        departuresErrorState = null
        departuresLoadingState = place.isTransitStop

        if (!place.isDroppedPin) {
            detailsJob = viewModelScope.launch {
                try {
                    val details = api.placeDetails(place) ?: osmApi.fetchDetails(place)
                    if (details != null && selected?.id == requestId) {
                        val updated = selected!!.mergeDetails(details)
                        selected = updated
                        if (!place.isTransitStop && updated.isTransitStop) {
                            loadDeparturesFor(updated)
                        }
                        if (serverPlaceId(place) == null && serverPlaceId(updated) != null) loadMedia(updated)
                    }
                } finally {
                    if (selected?.id == requestId) detailsLoadingState = false
                }
            }
        }

        if (place.isTransitStop) {
            loadDeparturesFor(place)
        }
        loadMedia(place)
    }

    /** Photos and reviews, from the server's Wikimedia Commons and Mangrove lookups, as on the web place page. */
    private fun loadMedia(place: Place) {
        mediaJob?.cancel()
        val requestId = place.id
        mediaPlaceId = requestId
        photosState = emptyList()
        reviewsState = null
        reviewsErrorState = null
        if (serverPlaceId(place) == null) {
            reviewsState = PlaceReviews()
            return
        }
        mediaJob = viewModelScope.launch {
            val photos = async { api.placePhotos(place) }
            try {
                val found = api.placeReviews(place)
                if (selected?.id == requestId) reviewsState = found
            } catch (error: CancellationException) {
                throw error
            } catch (error: WaylineException) {
                if (selected?.id == requestId) {
                    reviewsErrorState = error.message
                    reviewsState = PlaceReviews()
                }
            }
            val list = photos.await()
            if (selected?.id == requestId) photosState = list
        }
    }

    /** Whether Start can begin guidance to a place straight away: location is on and it's in the routing area. */
    fun canStartGuidance(place: Place): Boolean {
        if (!isOnline) return false
        val here = currentLocation() ?: return false
        return region.coverageAt(here, Service.ROUTING) != null && region.coverageAt(place.point, Service.ROUTING) != null
    }

    /** Starts driving guidance to a place from the place sheet, without stopping at the route list. */
    fun startGuidance(place: Place) {
        if (!offlineManager.isOnline()) {
            message = "Directions need an internet connection."
            return
        }
        val here = currentLocation()
        if (here == null) {
            message = "Turn on location first."
            return
        }
        guidanceJob?.cancel()
        guidanceLoading = true
        guidanceJob = viewModelScope.launch {
            try {
                val route = api.navigationRoutes(listOf(here, place.point), TravelMode.CAR).first()
                guidanceStops = emptyList()
                guidanceOptions = TripOptions()
                guidance = guidanceSession.start(route, place, TravelMode.CAR)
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
        homeState = homeState.copy(directionsDetent = SheetDetent.HALF)
        if (!offlineManager.isOnline()) {
            directions = start.copy(error = "Directions need an internet connection.")
            syncHomeOverlays()
            return
        }
        if (origin == null) {
            directions = start.copy(error = "Choose a starting point, or turn on location.")
            syncHomeOverlays()
            return
        }
        planTrip(start, refreshTimes = true)
        syncHomeOverlays()
    }

    fun setMode(mode: TravelMode) {
        val trip = directions ?: return
        if (trip.mode == mode) return
        if (mode == TravelMode.TRANSIT && trip.stops.isNotEmpty()) {
            message = "Choose walking, biking, or driving for more than one stop."
            return
        }
        planTrip(trip.copy(mode = mode), refreshTimes = false)
    }

    fun selectJourney(index: Int) {
        val trip = directions ?: return
        if (index !in trip.journeys.indices) return
        directions = trip.copy(selected = index, focus = null)
    }

    /** Shows a step from the step list up close on the map; null frames the whole route again. */
    fun previewStep(point: LonLat?) {
        directions = directions?.copy(focus = point)
    }

    fun addStop() {
        editingStop = null
        openSearch(SearchTarget.STOP)
    }

    fun editStop(index: Int) {
        editingStop = index
        openSearch(SearchTarget.STOP)
    }

    fun removeStop(index: Int) {
        val trip = directions ?: return
        if (index !in trip.stops.indices) return
        planTrip(trip.copy(stops = trip.stops.filterIndexed { i, _ -> i != index }), refreshTimes = true)
    }

    /** Moves a stop one place earlier on the way. */
    fun moveStopUp(index: Int) {
        val trip = directions ?: return
        if (index <= 0 || index !in trip.stops.indices) return
        val stops = trip.stops.toMutableList().also { java.util.Collections.swap(it, index, index - 1) }
        planTrip(trip.copy(stops = stops), refreshTimes = true)
    }

    /** Turns the trip around: the destination becomes the start, and the stops run the other way. */
    fun swapEnds() {
        val trip = directions ?: return
        val newDestination = when (val origin = trip.origin) {
            is Origin.Chosen -> origin.place
            Origin.MyLocation -> {
                val here = currentLocation()
                if (here == null) {
                    message = "Turn on location or choose a starting point first."
                    return
                }
                Place(id = "my-location", name = "Your location", point = here, kind = "Coordinates")
            }
        }
        val newOrigin = if (trip.destination.id == "my-location") Origin.MyLocation else Origin.Chosen(trip.destination)
        planTrip(trip.copy(origin = newOrigin, destination = newDestination, stops = trip.stops.reversed()), refreshTimes = true)
    }

    fun setTripOptions(timing: TripTiming, options: TripOptions) {
        val trip = directions ?: return
        if (trip.timing == timing && trip.options == options) return
        planTrip(trip.copy(timing = timing, options = options), refreshTimes = true)
    }

    fun closeDirections() {
        routeJob?.cancel()
        directions = null
        syncHomeOverlays()
    }

    fun retryDirections() {
        directions?.let { planTrip(it, refreshTimes = true) }
    }

    /** Location has its first fix, so a trip waiting for a start can go ahead. */
    private fun locationAvailable() {
        val current = directions ?: return
        if (current.origin == Origin.MyLocation && current.journeys.isEmpty() && !current.loading) planTrip(current, refreshTimes = true)
    }

    fun messageShown() {
        message = null
    }

    fun startGuidance() {
        val current = directions ?: return
        if (!offlineManager.isOnline()) {
            message = "Directions need an internet connection."
            return
        }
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
                val selectedRoute = current.journeys.getOrNull(current.selected)?.navigationRoute
                    ?: api.navigationRoutes(
                        listOf(from) + current.stops.map { it.point } + current.destination.point,
                        current.mode,
                        options = current.options,
                    ).first()
                guidanceStops = current.stops.map { it.point }
                guidanceOptions = current.options
                guidanceFocus = null
                guidanceStepsOpen = false
                arrivalKey = null
                arrivalJob?.cancel()
                val started = guidanceSession.start(selectedRoute, current.destination, current.mode)
                guidance = started
                maybeUpdateArrival(started)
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
        arrivalJob?.cancel()
        arrivalKey = null
        guidanceStepsOpen = false
        guidanceFocus = null
        guidanceLoading = false
        guidanceSession.stop()
        guidance = null
        rerouteAnnounced = false
        syncHomeOverlays()
    }

    /** Goes from all directions to alerts only, then muted, and says which. */
    fun nextGuidanceSound() {
        guidance = guidanceSession.nextSound()
        guidance?.let { message = it.sound.label }
    }

    fun toggleGuidanceOverview() {
        guidanceFocus = null
        guidance = guidanceSession.toggleOverview()
    }

    fun toggleGuidancePowerSaving() {
        guidance = guidanceSession.togglePowerSaving()
    }

    fun setGuidancePowerSaving(enabled: Boolean) {
        guidance = guidanceSession.setPowerSaving(enabled)
    }

    fun openGuidanceSteps() {
        if (guidance != null) guidanceStepsOpen = true
    }

    fun closeGuidanceSteps() {
        guidanceStepsOpen = false
    }

    fun previewGuidanceStep(point: LonLat) {
        guidanceStepsOpen = false
        guidanceFocus = point
        guidance = guidanceSession.onUserPanMap()
    }

    fun onGuidanceMapPan() {
        if (guidance == null) return
        guidanceFocus = null
        guidance = guidanceSession.onUserPanMap()
    }

    fun recenterGuidance() {
        guidanceFocus = null
        guidance = guidanceSession.recenter()
    }

    fun walkFromHere() {
        val current = guidance ?: return
        if (!offlineManager.isOnline()) {
            message = "Directions need an internet connection."
            return
        }
        val origin = currentLocation() ?: current.progress.snapped
        val target = io.github.bishop_v.wayline.core.ArrivalGuidanceRules.bestWalkTarget(current.arrival, current.destination.point)
        val destination = current.destination.copy(point = target)
        val sound = current.sound
        guidanceJob?.cancel()
        arrivalJob?.cancel()
        arrivalKey = null
        guidanceStepsOpen = false
        guidanceFocus = null
        guidanceLoading = true
        guidanceJob = viewModelScope.launch {
            try {
                val routes = api.navigationRoutes(listOf(origin, target), TravelMode.WALK)
                guidanceStops = emptyList()
                guidanceOptions = TripOptions()
                val next = guidanceSession.start(routes.first(), destination, TravelMode.WALK, sound = sound)
                guidance = next
                maybeUpdateArrival(next)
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

    private fun maybeUpdateArrival(state: GuidanceState) {
        val near = io.github.bishop_v.wayline.core.ArrivalGuidanceRules.nearArrival(
            state.progress.remainingDistance,
            showing = state.arrival != null,
        )
        if (!near) {
            if (state.arrival != null || arrivalKey != null) {
                arrivalJob?.cancel()
                arrivalKey = null
                guidance = guidanceSession.setArrival(null)
            }
            return
        }
        val key = "${state.mode}:${state.destination.point.lat},${state.destination.point.lon}"
        if (arrivalKey == key) return
        arrivalKey = key
        arrivalJob?.cancel()
        val destination = state.destination.point
        val includeParking = state.mode == TravelMode.CAR
        arrivalJob = viewModelScope.launch {
            val loaded = osmApi.fetchArrivalGuidance(destination, includeParking)
            if (arrivalKey == key && loaded != null) {
                guidance = guidanceSession.setArrival(loaded)
            }
        }
    }

    fun onGuidanceLocation(fix: LocationFix) {
        val current = guidance ?: return
        val wasRerouting = current.rerouting
        val result = guidanceSession.onLocation(fix) ?: return
        guidance = result.first
        if (result.first.arrived) guidanceStepsOpen = false
        maybeUpdateArrival(result.first)
        result.second?.let { speak(it) }
        if (result.first.offRouteStrikes == 0) rerouteAnnounced = false
        if (result.first.rerouting && !wasRerouting) {
            rerouteGuidance(fix, result.first)
        }
    }

    private fun rerouteGuidance(fix: LocationFix, current: GuidanceState) {
        guidanceJob?.cancel()
        // Later tries, after one that failed, are quiet.
        val firstTry = !rerouteAnnounced
        rerouteAnnounced = true
        if (firstTry) speak("Rerouting", news = true)
        guidanceJob = viewModelScope.launch {
            try {
                val stopsAhead = guidanceStops.drop(current.legsDone)
                val routes = api.navigationRoutes(
                    stops = listOf(fix.point) + stopsAhead + current.destination.point,
                    mode = current.mode,
                    // Standing still, a phone's heading is only noise.
                    heading = fix.bearing.takeIf { (fix.speed ?: 0.0) > 1.0 },
                    options = guidanceOptions,
                )
                guidanceStops = stopsAhead
                arrivalKey = null
                val next = guidanceSession.onRerouted(routes.first())
                guidance = next
                if (next != null) maybeUpdateArrival(next)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WaylineException) {
                guidance = guidanceSession.onRerouteFailed()
                if (firstTry) message = error.message
            }
        }
    }

    /** Reads a direction out, or news that still matters when directions are off. */
    private fun speak(text: String, news: Boolean = false) {
        val sound = guidance?.sound ?: GuidanceSound.ALL
        if (sound == GuidanceSound.MUTED || sound == GuidanceSound.ALERTS && !news) return
        onSpeak?.invoke(text)
    }

    private fun planTrip(next: Directions, refreshTimes: Boolean) {
        routeJob?.cancel()
        if (!offlineManager.isOnline()) {
            directions = next.copy(
                journeys = emptyList(),
                loading = false,
                focus = null,
                error = "Directions need an internet connection.",
            )
            return
        }
        val from = when (val origin = next.origin) {
            Origin.MyLocation -> currentLocation()
            is Origin.Chosen -> origin.place.point
        }
        if (from == null) {
            directions = next.copy(journeys = emptyList(), loading = false, focus = null, error = "Choose a starting point, or turn on location.")
            return
        }
        val points = listOf(from) + next.stops.map { it.point } + next.destination.point
        val transit = next.mode == TravelMode.TRANSIT
        val service = if (transit) Service.TRANSIT else Service.ROUTING
        if (points.any { region.coverageAt(it, service) == null }) {
            val what = if (transit) "Transit directions" else "Directions"
            directions = next.copy(journeys = emptyList(), loading = false, focus = null,
                error = "$what work within ${region.coverageNames(service)} for now.")
            return
        }
        val stops = listOf(TripStop.at(next.origin.label, from)) +
            next.stops.map { TripStop.at(it.name, it.point) } +
            TripStop.at(next.destination.name, next.destination.point)
        directions = next.copy(
            journeys = emptyList(), selected = 0, loading = true, error = null, focus = null,
            modeTimes = if (refreshTimes) emptyMap() else next.modeTimes,
        )
        routeJob = viewModelScope.launch {
            try {
                val journeys = api.planTrip(stops, next.mode, next.timing, next.options)
                val best = journeys.minOfOrNull { it.duration }
                directions = directions?.let { trip ->
                    trip.copy(
                        journeys = journeys, loading = false,
                        error = if (journeys.isEmpty()) "No ${next.mode.label.lowercase()} routes found." else null,
                        modeTimes = if (best != null) trip.modeTimes + (next.mode to best) else trip.modeTimes,
                    )
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: WaylineException) {
                directions = directions?.copy(loading = false, error = error.message)
            }
            if (!refreshTimes) return@launch
            // The other modes' quickest times, for the mode tabs.
            for (mode in TravelMode.entries) {
                if (mode == next.mode || (mode == TravelMode.TRANSIT && stops.size > 2)) continue
                val best = try {
                    api.planTrip(stops, mode, next.timing, next.options).minOfOrNull { it.duration }
                } catch (error: CancellationException) {
                    throw error
                } catch (error: WaylineException) {
                    null
                } ?: continue
                directions = directions?.let { it.copy(modeTimes = it.modeTimes + (mode to best)) }
            }
        }
    }

    // --- OpenStreetMap contributions ---

    fun updateOsmUseTestServer(enabled: Boolean) {
        if (osmUseTestServer == enabled) return
        osmUseTestServer = enabled
        osmSessionStore.saveUseTestServer(enabled)
        osmSession = osmSessionStore.loadSession()?.takeIf { it.server == osmEndpoint.api }
        osmError = null
    }

    /** Builds the system-browser PKCE authorization URL and persists the pending state + verifier. */
    fun beginOsmSignIn(): String? {
        val ep = osmEndpoint
        if (!ep.loginAvailable) {
            message = "OpenStreetMap sign-in is not set up for this server."
            return null
        }
        val state = io.github.bishop_v.wayline.core.OsmPkce.generateState()
        val verifier = io.github.bishop_v.wayline.core.OsmPkce.generateVerifier()
        val challenge = io.github.bishop_v.wayline.core.OsmPkce.codeChallenge(verifier)
        osmSessionStore.savePendingAuth(PendingOsmAuth(state = state, verifier = verifier, server = ep.api))
        return io.github.bishop_v.wayline.core.OsmPkce.authorizeUrl(ep, state = state, challenge = challenge)
    }

    fun completeOsmSignIn(callbackUri: String) {
        val pending = osmSessionStore.loadPendingAuth() ?: return
        osmSessionStore.savePendingAuth(null)
        val ep = osmEndpoint
        if (pending.server != ep.api) {
            message = "This sign-in link has expired. Start again from Wayline."
            return
        }
        when (val result = io.github.bishop_v.wayline.core.OsmPkce.parseCallback(callbackUri, pending.state)) {
            is io.github.bishop_v.wayline.core.OsmAuthCallbackResult.Cancelled -> {
                message = "Sign-in was cancelled."
            }
            is io.github.bishop_v.wayline.core.OsmAuthCallbackResult.Error -> {
                message = result.message
            }
            is io.github.bishop_v.wayline.core.OsmAuthCallbackResult.Code -> {
                osmBusy = true
                osmError = null
                viewModelScope.launch {
                    try {
                        val session = osmContribute.exchangeCode(ep, result.code, pending.verifier)
                        osmSession = session
                        osmSessionStore.saveSession(session)
                        message = "Signed in to OpenStreetMap as ${session.userName}."
                    } catch (err: Exception) {
                        message = err.message ?: "The sign-in could not be completed."
                    } finally {
                        osmBusy = false
                    }
                }
            }
        }
    }

    fun signOutOsm() {
        val current = osmSession
        osmSession = null
        osmSessionStore.saveSession(null)
        if (current != null) {
            val ep = osmEndpoint
            viewModelScope.launch { osmContribute.revokeToken(ep, current.token) }
        }
    }

    fun questionFor(place: Place): io.github.bishop_v.wayline.core.PlaceQuestion? =
        io.github.bishop_v.wayline.core.PlaceQuestionPicker.pick(place, contributionsConfig, handledOsmIds)

    fun nearbyQuestions(limit: Int = 5): List<Pair<Place, io.github.bishop_v.wayline.core.PlaceQuestion>> =
        nearbyPlaces.mapNotNull { place -> questionFor(place)?.let { place to it } }.take(limit)

    fun dismissQuestion(question: io.github.bishop_v.wayline.core.PlaceQuestion) {
        osmSessionStore.markHandled(question.osmId)
        handledOsmIds = osmSessionStore.loadHandledOsmIds()
    }

    fun answerQuestion(
        place: Place,
        question: io.github.bishop_v.wayline.core.PlaceQuestion,
        choice: io.github.bishop_v.wayline.core.PlaceQuestionChoice,
    ) {
        if (choice.opensHoursEditor) {
            openSuggestEdit(place, initialNote = "Opening hours: ")
            return
        }
        val session = osmSession
        val ep = osmEndpoint
        val today = io.github.bishop_v.wayline.core.PlaceQuestionPicker.todayIso()
        val locale = Locale.getDefault().toLanguageTag()
        osmBusy = true
        osmError = null
        viewModelScope.launch {
            try {
                val comment = choice.comment
                val noteReport = choice.noteReport
                if (session != null && choice.tagChanges.isNotEmpty() && comment != null) {
                    val loaded = osmContribute.loadElement(ep, question.osmId)
                    if (choice.onlyIfMissingKey != null && !loaded.tags[choice.onlyIfMissingKey].isNullOrBlank()) {
                        dismissQuestion(question)
                        message = "Someone already added this. Thanks!"
                    } else {
                        val res = osmContribute.saveTags(ep, session.token, loaded, choice.tagChanges, comment, survey = true, locale = locale)
                        dismissQuestion(question)
                        message = if (res != null) "Thanks. Your answer is on OpenStreetMap." else "Someone already added this. Thanks!"
                    }
                } else if (noteReport != null) {
                    val text = io.github.bishop_v.wayline.core.PlaceQuestionPicker.formatNoteText(
                        place.name, question.osmId, noteReport, today, ep.website,
                    )
                    osmContribute.createNote(ep, session?.token, place.point, text)
                    dismissQuestion(question)
                    message = "Thanks. Local mappers can now see your note."
                } else {
                    dismissQuestion(question)
                    message = "Sign in with OpenStreetMap to save that answer directly."
                }
            } catch (err: io.github.bishop_v.wayline.core.OsmContributeException) {
                if (err.status == 401 || err.status == 403) signOutOsm()
                message = err.message
            } catch (err: Exception) {
                message = err.message ?: "Could not save your answer."
            } finally {
                osmBusy = false
            }
        }
    }

    fun openSuggestEdit(place: Place, initialNote: String = "") {
        suggestEditPlace = place
        suggestEditInitialNote = initialNote
        suggestEditLoaded = null
        osmError = null
        val osmId = place.osmId?.takeIf { io.github.bishop_v.wayline.core.PlaceQuestionPicker.isValidOsmId(it) }
        if (osmSession != null && osmId != null) {
            suggestEditLoading = true
            val ep = osmEndpoint
            viewModelScope.launch {
                try {
                    suggestEditLoaded = osmContribute.loadElement(ep, osmId)
                } catch (err: Exception) {
                    osmError = err.message
                } finally {
                    suggestEditLoading = false
                }
            }
        } else {
            suggestEditLoading = false
        }
    }

    fun closeSuggestEdit() {
        suggestEditPlace = null
        suggestEditLoaded = null
        suggestEditLoading = false
        suggestEditInitialNote = ""
        osmError = null
    }

    fun savePlaceEdit(draft: io.github.bishop_v.wayline.core.PlaceEditDraft) {
        val session = osmSession ?: return
        val loaded = suggestEditLoaded ?: return
        val ep = osmEndpoint
        val changes = io.github.bishop_v.wayline.core.OsmEditRules.buildEditTagChanges(loaded.tags, draft)
        if (changes.isEmpty()) {
            closeSuggestEdit()
            return
        }
        osmBusy = true
        osmError = null
        viewModelScope.launch {
            try {
                osmContribute.saveTags(ep, session.token, loaded, changes, draft.comment, draft.survey, Locale.getDefault().toLanguageTag())
                closeSuggestEdit()
                message = "Saved your edit to OpenStreetMap."
            } catch (err: io.github.bishop_v.wayline.core.OsmContributeException) {
                if (err.status == 401 || err.status == 403) signOutOsm()
                osmError = err.message
            } catch (err: Exception) {
                osmError = err.message ?: "Could not save your edit."
            } finally {
                osmBusy = false
            }
        }
    }

    fun sendPlaceNote(place: Place, report: String) {
        val ep = osmEndpoint
        val today = io.github.bishop_v.wayline.core.PlaceQuestionPicker.todayIso()
        val text = io.github.bishop_v.wayline.core.PlaceQuestionPicker.formatNoteText(
            place.name, place.osmId, report, today, ep.website,
        )
        osmBusy = true
        osmError = null
        viewModelScope.launch {
            try {
                osmContribute.createNote(ep, osmSession?.token, place.point, text)
                closeSuggestEdit()
                message = "Thanks. Local mappers can now see your note."
            } catch (err: Exception) {
                osmError = err.message ?: "Could not send note."
            } finally {
                osmBusy = false
            }
        }
    }

    fun beginAddMissingPlace(at: LonLat? = null) {
        osmError = null
        if (at != null) {
            pickingNewPlacePin = false
            openNewPlaceSheet(at)
        } else {
            selected = null
            directions = null
            currentZoom = cameraZoom()
            pickingNewPlacePin = true
            syncHomeOverlays()
        }
    }

    fun cancelAddMissingPlace() {
        pickingNewPlacePin = false
        newPlacePoint = null
        nearbyOsmDuplicates = emptyList()
        osmError = null
    }

    fun confirmNewPlacePin() {
        pickingNewPlacePin = false
        openNewPlaceSheet(cameraCenter())
    }

    private fun openNewPlaceSheet(point: LonLat) {
        newPlacePoint = point
        nearbyOsmDuplicates = emptyList()
        loadingOsmDuplicates = true
        val ep = osmEndpoint
        viewModelScope.launch {
            try {
                nearbyOsmDuplicates = osmContribute.featuresNear(ep, point, 60.0)
            } catch (_: Exception) {
                nearbyOsmDuplicates = emptyList()
            } finally {
                loadingOsmDuplicates = false
            }
        }
    }

    fun createMissingPlace(
        category: io.github.bishop_v.wayline.core.MissingPlaceCategory,
        name: String,
        hours: String,
        phone: String,
        website: String,
        wheelchair: String,
        comment: String,
        survey: Boolean,
    ) {
        val point = newPlacePoint ?: return
        val session = osmSession ?: return
        val ep = osmEndpoint
        val tags = buildMap {
            putAll(category.tags)
            if (name.trim().isNotEmpty()) put("name", name.trim())
            if (hours.trim().isNotEmpty()) put("opening_hours", hours.trim())
            if (phone.trim().isNotEmpty()) put("phone", phone.trim())
            if (website.trim().isNotEmpty()) put("website", website.trim())
            if (wheelchair.isNotEmpty()) put("wheelchair", wheelchair)
        }
        osmBusy = true
        osmError = null
        viewModelScope.launch {
            try {
                osmContribute.createPlace(ep, session.token, point, tags, comment, survey, Locale.getDefault().toLanguageTag())
                cancelAddMissingPlace()
                message = "Added to OpenStreetMap."
            } catch (err: io.github.bishop_v.wayline.core.OsmContributeException) {
                if (err.status == 401 || err.status == 403) signOutOsm()
                osmError = err.message
            } catch (err: Exception) {
                osmError = err.message ?: "Could not add this place."
            } finally {
                osmBusy = false
            }
        }
    }

    fun sendMissingPlaceNote(report: String) {
        val point = newPlacePoint ?: return
        val ep = osmEndpoint
        val today = io.github.bishop_v.wayline.core.PlaceQuestionPicker.todayIso()
        val text = io.github.bishop_v.wayline.core.PlaceQuestionPicker.formatNoteText(null, null, report, today, ep.website)
        osmBusy = true
        osmError = null
        viewModelScope.launch {
            try {
                osmContribute.createNote(ep, osmSession?.token, point, text)
                cancelAddMissingPlace()
                message = "Thanks. Local mappers can now see your note."
            } catch (err: Exception) {
                osmError = err.message ?: "Could not send note."
            } finally {
                osmBusy = false
            }
        }
    }

    fun openPublicNote() {
        publicNoteOpen = true
        osmError = null
    }

    fun closePublicNote() {
        publicNoteOpen = false
    }

    fun sendStandaloneNote(report: String) {
        val point = cameraCenter()
        val ep = osmEndpoint
        val today = io.github.bishop_v.wayline.core.PlaceQuestionPicker.todayIso()
        val text = io.github.bishop_v.wayline.core.PlaceQuestionPicker.formatNoteText(null, null, report, today, ep.website)
        osmBusy = true
        viewModelScope.launch {
            try {
                osmContribute.createNote(ep, osmSession?.token, point, text)
                publicNoteOpen = false
                message = "Thanks. Local mappers can now see your note."
            } catch (err: Exception) {
                message = err.message ?: "Could not send note."
            } finally {
                osmBusy = false
            }
        }
    }
}
