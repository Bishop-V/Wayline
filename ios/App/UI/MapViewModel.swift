import Foundation
import UIKit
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
    private var offlineManager: OfflineManager { services.offlineManager }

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
    private(set) var guidanceStepsOpen = false
    private(set) var guidanceFocus: LonLat?
    @ObservationIgnored private var arrivalKey: String?
    @ObservationIgnored private var arrivalTask: Task<Void, Never>?
    @ObservationIgnored private let guidanceSession = GuidanceSession()
    /// Says a direction aloud. Called directly, since the screen's own updates stop while the phone is locked.
    @ObservationIgnored var onSpeak: ((String) -> Void)?
    @ObservationIgnored private var guidanceOptions = TripOptions()
    @ObservationIgnored private var rerouteAnnounced = false
    private(set) var message: String?
    private(set) var archiveUrl: String?

    var layerCatalog: LayerCatalog { services.layerCatalog }
    /// What the layers sheet is set to.
    private(set) var mapLayers = MapLayerState()
    /// What the map can draw of that right now. Guidance keeps to the default map, which is the clearest to follow.
    var shownLayers: MapLayerState { guidance != nil ? MapLayerState() : layerCatalog.usable(mapLayers, online: isOnline) }
    private(set) var airMap = AirMap()
    @ObservationIgnored private var airTask: Task<Void, Never>?
    @ObservationIgnored private var airFailureShown = false
    private static let layersKey = "map_layers"

    private(set) var offlineAreas: [OfflineArea] = []
    private(set) var allowMobileData = false
    var offlineScreenOpen: Bool { homeState.offlineAreasOpen }
    private(set) var offlineSuggestedName = ""
    private(set) var offlineEstimate: PmTilesEstimate?
    private(set) var offlineEstimating = false
    private(set) var offlineDownloading = false
    private(set) var offlineProgress: (done: Int64, total: Int64)?
    private(set) var offlineError: String?
    private(set) var isOnline = true
    private(set) var serverReachable = true
    private(set) var activeOfflineAreaId: String?
    private(set) var selectingOfflineArea = false
    private(set) var selectionBox = OfflineSelectionBox()
    private(set) var pendingResumeName: String?
    /// The middle of the map when it last came to rest, so the style can change as the map moves to another area.
    private var viewCenter: LonLat?
    @ObservationIgnored private var offlineTargetBounds: Bounds?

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

    @ObservationIgnored private let savedListStore = SavedListStore()
    /// The person's saved lists, kept on this device only.
    private(set) var savedLists = SavedListRules.read(nil)
    /// The list open in the You tab, whose places the map shows.
    private(set) var openListId: String?
    var openList: SavedList? { openListId.flatMap { SavedListRules.listById(savedLists, $0) } }
    /// Whether the Save picker is open for the selected place.
    var savePickerOpen = false

    private func changeLists(_ next: SavedLists) {
        savedLists = next
        savedListStore.save(next)
        listsEdited()
    }

    // Signing in is optional. While signed in, saved lists sync with the account's other devices.
    @ObservationIgnored private let accountStore = DeviceAccountStore()
    private(set) var deviceSignIn: DeviceSignIn?
    private(set) var listSyncMode = ListSyncMode.off
    private(set) var accountBusy = false
    private(set) var accountError: String?
    @ObservationIgnored private var syncTask: Task<Void, Never>?
    @ObservationIgnored private var syncAgain = false
    @ObservationIgnored private var editTask: Task<Void, Never>?

    var contributionsConfig: ContributionsConfig { services.contributionsConfig }
    private var osmContribute: OsmContributeClient { services.osmContribute }
    @ObservationIgnored private let osmSessionStore = OsmSessionStore()
    private(set) var osmUseTestServer = false
    var osmEndpoint: OsmEndpoint { contributionsConfig.endpoint(useTestServer: osmUseTestServer) }
    private(set) var osmSession: OsmSession?
    private(set) var osmBusy = false
    private(set) var osmError: String?
    private(set) var handledOsmIds: Set<String> = []
    private(set) var suggestEditPlace: Place?
    private(set) var suggestEditInitialNote = ""
    private(set) var suggestEditLoaded: LoadedOsmElement?
    private(set) var suggestEditLoading = false
    private(set) var pickingNewPlacePin = false
    private(set) var currentZoom = 13.0
    private(set) var newPlacePoint: LonLat?
    private(set) var nearbyOsmDuplicates: [NearbyOsmFeature] = []
    private(set) var loadingOsmDuplicates = false
    private(set) var publicNoteOpen = false

    func signIn(username: String, password: String) {
        guard !accountBusy else { return }
        accountBusy = true
        accountError = nil
        Task { @MainActor in
            defer { accountBusy = false }
            do {
                let signIn = try await services.api.signIn(username: username, password: password, deviceName: "Wayline on " + UIDevice.current.model)
                accountStore.saveSignIn(signIn)
                deviceSignIn = signIn
                syncLists()
            } catch {
                accountError = (error as? WaylineError)?.message ?? "Couldn't sign in. Try again."
            }
        }
    }

    /// Signs this phone out. Its lists stay on it.
    func signOut() {
        guard let signIn = deviceSignIn else { return }
        syncTask?.cancel()
        accountStore.forget(accountId: signIn.accountId)
        deviceSignIn = nil
        listSyncMode = .off
        accountError = nil
        let api = services.api
        Task { await api.signOut(token: signIn.token) }
    }

    private func listsEdited() {
        guard deviceSignIn != nil else { return }
        editTask?.cancel()
        editTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if !Task.isCancelled { syncLists() }
        }
    }

    /// Syncs the lists with the account, when signed in; a sync asked for during one runs after it.
    func syncLists() {
        guard let signIn = deviceSignIn else { return }
        if syncTask != nil {
            syncAgain = true
            return
        }
        let api = services.api
        syncTask = Task { @MainActor in
            defer {
                syncTask = nil
                if syncAgain {
                    syncAgain = false
                    syncLists()
                }
            }
            do {
                guard let key = try await api.syncKey(token: signIn.token) else {
                    accountStore.saveSyncKey(nil)
                    listSyncMode = .private
                    return
                }
                if accountStore.syncKey() != key { accountStore.saveSyncKey(key) }
                guard let crypto = ListSyncCrypto(key: key) else { return }
                let before = savedLists
                let result = try await ListSync.sync(
                    server: api.listSyncServer(token: signIn.token), crypto: crypto,
                    saved: accountStore.syncState(accountId: signIn.accountId), current: before
                )
                if savedLists != before {
                    // Edited while this sync ran: keep the edit, and sync again from where the last sync got to.
                    syncAgain = true
                    return
                }
                if result.changed {
                    savedLists = result.lists
                    savedListStore.save(result.lists)
                }
                accountStore.saveSyncState(accountId: signIn.accountId, result.state)
                listSyncMode = .server
                if result.again { syncAgain = true }
            } catch is SignedOutError {
                // The server no longer knows this sign-in, such as after a password change elsewhere.
                accountStore.forget(accountId: signIn.accountId)
                deviceSignIn = nil
                listSyncMode = .off
                accountError = "You were signed out on the server. Sign in again to sync your lists."
            } catch {
                // Offline or the server is busy: the lists stay as they are, and the next sync tries again.
            }
        }
    }

    func openSavePicker() { savePickerOpen = selected != nil }

    func toggleSaved(listId: String) {
        guard let place = selected else { return }
        changeLists(SavedListRules.togglePlace(savedLists, listId, place))
    }

    /// Makes a new list, and saves the selected place on it when the Save picker is open.
    func newList(name: String, description: String = "", icon: String = "bookmark", color: String? = nil) {
        guard let made = SavedListRules.createList(savedLists, name: name, icon: icon, color: color, description: description) else { return }
        let (next, list) = made
        if savePickerOpen, let place = selected {
            changeLists(SavedListRules.togglePlace(next, list.id, place))
        } else {
            changeLists(next)
        }
    }

    func editSavedList(id: String, name: String, description: String, icon: String, color: String) {
        changeLists(SavedListRules.editList(savedLists, id, name: name, description: description, icon: icon, color: color))
    }

    func openSavedList(_ id: String?) { openListId = id }
    func setListShown(_ id: String, shown: Bool) { changeLists(SavedListRules.setShown(savedLists, id, shown)) }
    func deleteSavedList(_ id: String) {
        changeLists(SavedListRules.deleteList(savedLists, id))
        if openListId == id, SavedListRules.listById(savedLists, id) == nil { openListId = nil }
    }
    func removeSavedPlace(listId: String, place: Place) { changeLists(SavedListRules.removePlace(savedLists, listId, place)) }
    func savedListNames(_ place: Place) -> [String] { SavedListRules.listsWith(savedLists, place).map(\.name) }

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
    @ObservationIgnored private var offlineEstimateTask: Task<Void, Never>?
    @ObservationIgnored private var offlineDownloadTask: Task<Void, Never>?
    @ObservationIgnored private var offlineDownloadRun = 0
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
        savedLists = savedListStore.load()
        deviceSignIn = accountStore.signIn()
        let useTest = osmSessionStore.loadUseTestServer()
        osmUseTestServer = useTest
        let endpointApi = services.contributionsConfig.endpoint(useTestServer: useTest).api
        osmSession = osmSessionStore.loadSession().flatMap { $0.server == endpointApi ? $0 : nil }
        handledOsmIds = osmSessionStore.loadHandledOsmIds()
        syncLists()
        offlineAreas = services.offlineManager.listAreas()
        allowMobileData = services.offlineManager.allowMobileData
        mapLayers = services.layerCatalog.read(UserDefaults.standard.string(forKey: Self.layersKey))
        isOnline = services.offlineManager.isOnline()
        pendingResumeName = services.offlineManager.pendingResumeName()
        services.offlineManager.setOnlineChangeHandler { [weak self] onlineNow in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isOnline = onlineNow
                if onlineNow {
                    self.serverReachable = true
                    if self.archiveUrl == nil {
                        self.archiveUrl = await self.services.api.mapArchiveUrl(fallbackArchive: self.services.region.config.archive)
                        self.offlineManager.lastArchiveURL = self.archiveUrl
                    }
                }
            }
        }
    }

    func chooseMapType(_ type: String) { keepLayers(mapLayers.choose(type)) }

    func toggleMapDetail(_ detail: String) {
        airFailureShown = false
        keepLayers(mapLayers.toggle(detail))
    }

    private func keepLayers(_ next: MapLayerState) {
        mapLayers = next
        UserDefaults.standard.set(next.saved, forKey: Self.layersKey)
    }

    /// Reads the air quality over the map view, a `width` by `height` point rectangle, while that layer is on.
    func loadAirQuality(view: Bounds, width: Double, height: Double) {
        airTask?.cancel()
        guard shownLayers.details.contains(LayerCatalog.airQualityId) else {
            if airMap != AirMap() { airMap = AirMap() }
            return
        }
        airTask = Task {
            let grid = LayerCatalog.airGrid(view, width: width, height: height)
            do {
                let indexes = try await api.airQuality(grid.points)
                if Task.isCancelled { return }
                airMap = AirMap(readings: layerCatalog.readings(grid.points, indexes: indexes), radius: grid.radius)
            } catch let error as WaylineError {
                // Once is enough: the map asks again every time it moves.
                if !Task.isCancelled && !airFailureShown {
                    message = error.message
                    airFailureShown = true
                }
            } catch {}
        }
    }

    func onMapLoadFailed() {
        serverReachable = false
    }

    func onLocation(_ point: LonLat) {
        let first = myLocation == nil
        myLocation = point
        if first { locationAvailable() }
    }

    /// The online map, or the downloaded area in view when there's no connection or the server can't be reached.
    /// Where no area reaches, the online map stays, since the phone still holds the parts of it seen lately.
    func style(dark: Bool) -> URL? {
        let name = dark ? "dark" : "light"
        let useOffline = !isOnline || !serverReachable
        let here = useOffline ? offlineAreas.filter {
            $0.bounds.contains(viewCenter ?? cameraCenter()) && FileManager.default.fileExists(atPath: offlineManager.archiveFile(for: $0).path)
        } : []
        guard let area = here.first(where: { $0.id == activeOfflineAreaId }) ?? here.first else {
            guard let archive = archiveUrl ?? (useOffline ? offlineManager.lastArchiveURL : nil) else { return nil }
            let key = "online|\(name)|\(archive)"
            if let url = styles[key] { return url }
            guard let source = Bundle.main.url(forResource: name, withExtension: "json", subdirectory: "styles"),
                  let json = try? String(contentsOf: source, encoding: .utf8)
            else { return nil }
            let resolved = hidingStopNames(NativeStyle.resolve(json, serverBase: services.serverBase, archive: archive))
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("wayline-\(name)-\(abs(archive.hashValue)).json")
            guard (try? resolved.write(to: file, atomically: true, encoding: .utf8)) != nil else { return nil }
            styles[key] = file
            return file
        }
        let archiveURL = offlineManager.archiveFile(for: area)
        let key = "offline|\(name)|\(area.id)"
        if let url = styles[key] { return url }
        guard let source = Bundle.main.url(forResource: name, withExtension: "json", subdirectory: "styles"),
              let json = try? String(contentsOf: source, encoding: .utf8)
        else { return nil }
        let resolved = hidingStopNames(NativeStyle.resolveOffline(
            json,
            localArchivePath: archiveURL.path,
            localAssetsRootPath: offlineManager.assetsRootDir.path
        ))
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("wayline-offline-\(name)-\(area.id).json")
        guard (try? resolved.write(to: file, atomically: true, encoding: .utf8)) != nil else { return nil }
        styles[key] = file
        return file
    }

    func isOnUnmeteredWifi() -> Bool { offlineManager.isUnmeteredWifi() }

    func openOfflineAreas(visibleBounds: Bounds?) {
        let target = visibleBounds ?? region.mapBounds
        offlineTargetBounds = target
        selectingOfflineArea = false
        homeState.accountOpen = false
        homeState.offlineAreasOpen = true
        offlineError = nil
        offlineAreas = offlineManager.listAreas()
        pendingResumeName = offlineManager.pendingResumeName()
        if let selected, !selected.isDroppedPin {
            offlineSuggestedName = selected.name
        } else if region.onMap(target.center) {
            offlineSuggestedName = region.config.area ?? region.name
        } else {
            offlineSuggestedName = String(
                format: "%.2f, %.2f",
                locale: Locale(identifier: "en_US_POSIX"),
                target.center.lat,
                target.center.lon
            )
        }
        refreshOfflineEstimate(bounds: target)
    }

    func closeOfflineAreas() {
        offlineEstimateTask?.cancel()
        selectingOfflineArea = false
        homeState.offlineAreasOpen = false
        offlineError = nil
    }

    func beginSelectingOfflineArea(boundsFromBox: (OfflineSelectionBox) -> Bounds) {
        homeState.offlineAreasOpen = false
        selectionBox = OfflineSelectionBox()
        selectingOfflineArea = true
        let bounds = boundsFromBox(selectionBox)
        offlineTargetBounds = bounds
        refreshOfflineEstimate(bounds: bounds, debounceMs: 0)
    }

    func updateOfflineSelectionBox(
        handle: SelectionHandle,
        dx: Double,
        dy: Double,
        boundsFromBox: (OfflineSelectionBox) -> Bounds
    ) {
        selectionBox = selectionBox.dragged(handle: handle, dx: dx, dy: dy)
        let bounds = boundsFromBox(selectionBox)
        offlineTargetBounds = bounds
        refreshOfflineEstimate(bounds: bounds, debounceMs: 300)
    }

    func updateOfflineSelectionBounds(_ bounds: Bounds) {
        guard selectingOfflineArea else { return }
        offlineTargetBounds = bounds
        refreshOfflineEstimate(bounds: bounds, debounceMs: 300)
    }

    func confirmOfflineSelection(_ bounds: Bounds) {
        offlineTargetBounds = bounds
        selectingOfflineArea = false
        homeState.offlineAreasOpen = true
        if let selected, !selected.isDroppedPin {
            offlineSuggestedName = selected.name
        } else if region.onMap(bounds.center) {
            offlineSuggestedName = region.config.area ?? region.name
        } else {
            offlineSuggestedName = String(
                format: "%.2f, %.2f",
                locale: Locale(identifier: "en_US_POSIX"),
                bounds.center.lat,
                bounds.center.lon
            )
        }
        refreshOfflineEstimate(bounds: bounds, debounceMs: 0)
    }

    func cancelOfflineSelection() {
        offlineEstimateTask?.cancel()
        selectingOfflineArea = false
        homeState.offlineAreasOpen = true
    }

    private func refreshOfflineEstimate(bounds: Bounds, debounceMs: UInt64 = 0) {
        offlineEstimateTask?.cancel()
        offlineEstimate = nil
        guard offlineManager.isOnline() else {
            offlineEstimating = false
            return
        }
        offlineEstimating = true
        offlineError = nil
        offlineEstimateTask = Task {
            defer { offlineEstimating = false }
            if debounceMs > 0 {
                try? await Task.sleep(nanoseconds: debounceMs * 1_000_000)
                if Task.isCancelled { return }
            }
            do {
                let resolvedString: String
                if let existing = archiveUrl {
                    resolvedString = existing
                } else {
                    let fetched = await api.mapArchiveUrl(fallbackArchive: region.config.archive)
                    archiveUrl = fetched
                    resolvedString = fetched
                }
                guard let url = URL(string: resolvedString) else {
                    offlineError = "Invalid map archive address."
                    return
                }
                let est = try await offlineManager.estimateArea(archiveURL: url, bounds: bounds)
                if !Task.isCancelled {
                    serverReachable = true
                    offlineEstimate = est
                }
            } catch let error as WaylineError {
                if !Task.isCancelled {
                    serverReachable = false
                    offlineError = error.message
                }
            } catch {}
        }
    }

    func updateAllowMobileData(_ enabled: Bool) {
        offlineManager.allowMobileData = enabled
        allowMobileData = enabled
        if offlineError?.localizedCaseInsensitiveContains("Wi-Fi") == true { offlineError = nil }
    }

    func startOfflineDownload(areaName: String) {
        guard let bounds = offlineTargetBounds else { return }
        startDownload(areaName: areaName, bounds: bounds, estimatedBytes: offlineEstimate?.tileBytes ?? 0)
    }

    func resumeOfflineDownload() {
        guard let meta = offlineManager.pendingDownloadMeta() else { return }
        startDownload(areaName: meta.name, bounds: meta.bounds, archiveOverride: meta.archiveUrl, estimatedBytes: 0)
    }

    func discardPendingOfflineDownload() {
        if offlineDownloading { cancelOfflineDownload() }
        offlineManager.discardPendingDownload()
        pendingResumeName = nil
    }

    private func startDownload(areaName: String, bounds: Bounds, archiveOverride: String? = nil, estimatedBytes: Int64) {
        offlineDownloadTask?.cancel()
        offlineDownloading = true
        offlineProgress = (done: 0, total: 1)
        offlineError = nil
        // A cancelled download takes a moment to stop, and mustn't then clear the state of the one after it.
        offlineDownloadRun += 1
        let run = offlineDownloadRun
        offlineDownloadTask = Task {
            defer {
                if run == offlineDownloadRun {
                    offlineDownloading = false
                    offlineProgress = nil
                    pendingResumeName = offlineManager.pendingResumeName()
                }
            }
            do {
                let resolvedString: String
                if let archiveOverride {
                    resolvedString = archiveOverride
                } else if let existing = archiveUrl {
                    resolvedString = existing
                } else {
                    let fetched = await api.mapArchiveUrl(fallbackArchive: region.config.archive)
                    archiveUrl = fetched
                    resolvedString = fetched
                }
                guard let url = URL(string: resolvedString) else {
                    offlineError = "Invalid map archive address."
                    return
                }
                let area = try await offlineManager.downloadArea(
                    archiveURL: url,
                    name: areaName,
                    bounds: bounds,
                    estimatedBytes: estimatedBytes
                ) { done, total in
                    Task { @MainActor [weak self] in
                        guard let self, run == self.offlineDownloadRun, self.offlineDownloading else { return }
                        self.offlineProgress = (done: done, total: total)
                    }
                }
                if Task.isCancelled { return }
                offlineAreas = offlineManager.listAreas()
                activeOfflineAreaId = area.id
                message = "Downloaded \(area.name) for offline use."
            } catch let error as WaylineError {
                if !Task.isCancelled { offlineError = error.message }
            } catch {}
        }
    }

    func cancelOfflineDownload() {
        offlineDownloadRun += 1
        offlineDownloadTask?.cancel()
        offlineDownloading = false
        offlineProgress = nil
        pendingResumeName = offlineManager.pendingResumeName()
    }

    func renameOfflineArea(id: String, newName: String) {
        offlineAreas = offlineManager.renameArea(id: id, newName: newName)
    }

    func deleteOfflineArea(id: String) {
        offlineAreas = offlineManager.deleteArea(id: id)
        styles = styles.filter { !$0.key.hasSuffix("|\(id)") }
        if activeOfflineAreaId == id { activeOfflineAreaId = offlineAreas.first?.id }
    }

    func openOfflineAreaOnMap(_ area: OfflineArea, jump: (Bounds) -> Void) {
        activeOfflineAreaId = area.id
        homeState.offlineAreasOpen = false
        jump(area.bounds)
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
        if tab == .you { syncLists() }
    }

    func setSheetDetent(_ detent: SheetDetent) {
        homeState.detent = detent
    }

    func setPlaceDetent(_ detent: SheetDetent) {
        homeState.placeDetent = detent
    }

    func setResultsDetent(_ detent: SheetDetent) {
        homeState.resultsDetent = detent
    }

    func setDirectionsDetent(_ detent: SheetDetent) {
        homeState.directionsDetent = detent
    }

    func openAccount() {
        homeState.accountOpen = true
    }

    func closeAccount() {
        homeState.accountOpen = false
    }

    @discardableResult
    func handleBack() -> Bool {
        if pickingNewPlacePin {
            cancelAddMissingPlace()
            return true
        }
        if guidanceStepsOpen {
            closeGuidanceSteps()
            return true
        }
        if guidance?.powerSaving == true {
            setGuidancePowerSaving(false)
            return true
        }
        let result = homeState.back()
        switch result.action {
        case .closeOfflineAreas:
            closeOfflineAreas()
        case .closeAccount:
            closeAccount()
        case .endGuidance:
            stopGuidance()
        case .closeSearch:
            closeSearch()
        case .collapseOverlaySheet:
            homeState = result.state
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
            defer { if !Task.isCancelled { nearbyLoading = false } }
            if !offlineManager.isOnline() {
                let hits = await offlineManager.nearbyOffline(center: center, limit: 10)
                if Task.isCancelled { return }
                nearbyPlaces = hits
                if hits.isEmpty {
                    nearbyError = offlineAreas.isEmpty
                        ? "You're offline. Download an offline area to browse without a connection."
                        : "No downloaded places near here."
                }
                return
            }
            do {
                let list = try await api.nearbyPlaces(near: center, limit: 10)
                if Task.isCancelled { return }
                serverReachable = true
                nearbyPlaces = list
            } catch let error as WaylineError {
                if Task.isCancelled { return }
                serverReachable = false
                let fallback = offlineAreas.isEmpty ? [] : await offlineManager.nearbyOffline(center: center, limit: 10)
                if !fallback.isEmpty {
                    nearbyPlaces = fallback
                } else {
                    nearbyError = error.message
                }
            } catch {}
        }
    }

    func hourZone(for point: LonLat, now: Date = Date()) -> TimeZone? {
        if region.onMap(point) { return region.zoneAt(now) }
        if let here = myLocation, approximateMeters(here, point) < 150_000 { return .current }
        return nil
    }

    func onMapViewportChanged(center: LonLat, zoom: Double? = nil) {
        viewCenter = center
        currentZoom = zoom ?? cameraZoom()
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
        homeState.resultsDetent = .half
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
        homeState.resultsDetent = .half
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
            let searchQuery = text.isEmpty ? (category ?? "") : text
            defer {
                if !Task.isCancelled {
                    searchResultsLoading = false
                    syncHomeOverlays()
                }
            }
            if !offlineManager.isOnline() {
                let hits = await offlineManager.searchOffline(query: searchQuery, near: near, limit: 20)
                if Task.isCancelled { return }
                searchResultPlaces = hits
                if hits.isEmpty {
                    searchResultsError = offlineAreas.isEmpty
                        ? "You're offline. Download an offline area to search without a connection."
                        : "No offline places match \"\(searchQuery)\"."
                }
                return
            }
            do {
                let found = try await api.search(text, near: near, category: category)
                if Task.isCancelled { return }
                serverReachable = true
                if !found.isEmpty {
                    searchResultPlaces = found
                } else {
                    let localHits = offlineAreas.isEmpty ? [] : await offlineManager.searchOffline(query: searchQuery, near: near, limit: 20)
                    searchResultPlaces = localHits
                    if localHits.isEmpty { searchResultsError = "No matching places found." }
                }
            } catch let error as WaylineError {
                if Task.isCancelled { return }
                serverReachable = false
                let localHits = offlineAreas.isEmpty ? [] : await offlineManager.searchOffline(query: searchQuery, near: near, limit: 20)
                if !localHits.isEmpty {
                    searchResultPlaces = localHits
                } else {
                    searchResultsError = error.message
                }
            } catch {}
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
            if !offlineManager.isOnline() {
                let hits = await offlineManager.searchOffline(query: text, near: near, limit: 5)
                if Task.isCancelled { return }
                results = hits
                if hits.isEmpty {
                    searchError = offlineAreas.isEmpty
                        ? "You're offline. Download an offline area to search without a connection."
                        : "No offline places match \"\(text)\"."
                }
                return
            }
            do {
                let remote = try await api.suggest(text, near: near, limit: 5)
                if Task.isCancelled { return }
                serverReachable = true
                if !remote.isEmpty {
                    results = remote
                } else {
                    let localHits = offlineAreas.isEmpty ? [] : await offlineManager.searchOffline(query: text, near: near, limit: 5)
                    results = localHits
                    if localHits.isEmpty { searchError = "No places match \"\(text)\"." }
                }
            } catch let error as WaylineError {
                if Task.isCancelled { return }
                serverReachable = false
                let localHits = offlineAreas.isEmpty ? [] : await offlineManager.searchOffline(query: text, near: near, limit: 5)
                if !localHits.isEmpty {
                    results = localHits
                } else {
                    searchError = error.message
                }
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
            homeState.placeDetent = .half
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
        homeState.placeDetent = .half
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
        homeState.placeDetent = .half
        syncHomeOverlays()
        loadPlaceExtras(place)
    }

    /// A long press drops a pin, then names it with the nearest street address.
    func dropPin(_ point: LonLat) {
        guard region.onMap(point) || offlineManager.areaCovering(point) != nil else {
            message = "Wayline's map covers \(region.config.area ?? region.name) for now."
            return
        }
        let pin = Place.droppedPin(point)
        selectMapPlace(pin)
        guard offlineManager.isOnline() else { return }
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
        mediaTask?.cancel()
        let requestId = place.id
        extrasPlaceId = requestId
        departuresState = []

        if !offlineManager.isOnline() {
            detailsLoadingState = false
            departuresLoadingState = false
            departuresErrorState = place.isTransitStop ? "Departures need an internet connection." : nil
            mediaPlaceId = requestId
            photosState = []
            reviewsState = PlaceReviews()
            reviewsErrorState = nil
            return
        }

        detailsLoadingState = !place.isDroppedPin
        departuresErrorState = nil
        departuresLoadingState = place.isTransitStop

        if !place.isDroppedPin {
            detailsTask = Task {
                defer { if selected?.id == requestId { detailsLoadingState = false } }
                var found = await api.placeDetails(place)
                if found == nil, !Task.isCancelled { found = await osmApi.fetchDetails(place) }
                guard let details = found, !Task.isCancelled,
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
        guard isOnline, let here = myLocation else { return false }
        return region.coverageAt(here, .routing) != nil && region.coverageAt(place.point, .routing) != nil
    }

    /// Starts driving guidance to a place from the place sheet, without stopping at the route list.
    func startGuidance(to place: Place) {
        guard offlineManager.isOnline() else {
            message = "Directions need an internet connection."
            return
        }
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
                guidanceOptions = TripOptions()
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
        homeState.directionsDetent = .half
        if !offlineManager.isOnline() {
            var offline = start
            offline.error = "Directions need an internet connection."
            directions = offline
            syncHomeOverlays()
            return
        }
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
        guard offlineManager.isOnline() else {
            message = "Directions need an internet connection."
            return
        }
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
                guidanceOptions = current.options
                guidanceFocus = nil
                guidanceStepsOpen = false
                arrivalKey = nil
                arrivalTask?.cancel()
                let started = guidanceSession.start(route: route, destination: current.destination, mode: current.mode)
                guidance = started
                maybeUpdateArrival(started)
                syncHomeOverlays()
            } catch let error as WaylineError {
                if !Task.isCancelled { message = error.message }
            } catch {}
        }
    }

    func stopGuidance() {
        guidanceTask?.cancel()
        arrivalTask?.cancel()
        arrivalKey = nil
        guidanceStepsOpen = false
        guidanceFocus = nil
        guidanceLoading = false
        guidanceSession.stop()
        guidance = nil
        rerouteAnnounced = false
        syncHomeOverlays()
    }

    /// Goes from all directions to alerts only, then muted, and says which.
    func nextGuidanceSound() {
        guidance = guidanceSession.nextSound()
        if let guidance { message = guidance.sound.label }
    }

    func toggleGuidanceOverview() {
        guidanceFocus = nil
        guidance = guidanceSession.toggleOverview()
    }

    func toggleGuidancePowerSaving() {
        guidance = guidanceSession.togglePowerSaving()
    }

    func setGuidancePowerSaving(_ enabled: Bool) {
        guidance = guidanceSession.setPowerSaving(enabled)
    }

    func openGuidanceSteps() {
        if guidance != nil { guidanceStepsOpen = true }
    }

    func closeGuidanceSteps() {
        guidanceStepsOpen = false
    }

    func previewGuidanceStep(_ point: LonLat) {
        guidanceStepsOpen = false
        guidanceFocus = point
        guidance = guidanceSession.onUserPanMap()
    }

    func onGuidanceMapPan() {
        guard guidance != nil else { return }
        guidanceFocus = nil
        guidance = guidanceSession.onUserPanMap()
    }

    func recenterGuidance() {
        guidanceFocus = nil
        guidance = guidanceSession.recenter()
    }

    func walkFromHere() {
        guard let current = guidance else { return }
        guard offlineManager.isOnline() else {
            message = "Directions need an internet connection."
            return
        }
        let origin = myLocation ?? current.progress.snapped
        let target = ArrivalGuidanceRules.bestWalkTarget(guidance: current.arrival, fallback: current.destination.point)
        var destination = current.destination
        destination.point = target
        let sound = current.sound
        guidanceTask?.cancel()
        arrivalTask?.cancel()
        arrivalKey = nil
        guidanceStepsOpen = false
        guidanceFocus = nil
        guidanceLoading = true
        guidanceTask = Task {
            defer { guidanceLoading = false }
            do {
                let routes = try await api.navigationRoutes(stops: [origin, target], mode: .walk)
                if Task.isCancelled { return }
                guidanceStops = []
                guidanceOptions = TripOptions()
                let next = guidanceSession.start(route: routes[0], destination: destination, mode: .walk, sound: sound)
                guidance = next
                maybeUpdateArrival(next)
                syncHomeOverlays()
            } catch let error as WaylineError {
                if !Task.isCancelled { message = error.message }
            } catch {}
        }
    }

    private func maybeUpdateArrival(_ state: GuidanceState) {
        let near = ArrivalGuidanceRules.nearArrival(
            remainingMetres: state.progress.remainingDistance,
            showing: state.arrival != nil
        )
        if !near {
            if state.arrival != nil || arrivalKey != nil {
                arrivalTask?.cancel()
                arrivalKey = nil
                guidance = guidanceSession.setArrival(nil)
            }
            return
        }
        let key = "\(state.mode):\(state.destination.point.lat),\(state.destination.point.lon)"
        if arrivalKey == key { return }
        arrivalKey = key
        arrivalTask?.cancel()
        let destination = state.destination.point
        let includeParking = state.mode == .car
        arrivalTask = Task { @MainActor in
            let loaded = await osmApi.fetchArrivalGuidance(destination: destination, includeParking: includeParking)
            if !Task.isCancelled, arrivalKey == key, let loaded {
                guidance = guidanceSession.setArrival(loaded)
            }
        }
    }

    func onGuidanceLocation(_ fix: LocationFix) {
        guard let current = guidance else { return }
        let wasRerouting = current.rerouting
        guard let result = guidanceSession.onLocation(fix) else { return }
        guidance = result.state
        if result.state.arrived { guidanceStepsOpen = false }
        maybeUpdateArrival(result.state)
        if let announcement = result.spokenAnnouncement {
            speak(announcement)
        }
        if result.state.offRouteStrikes == 0 { rerouteAnnounced = false }
        if result.state.rerouting && !wasRerouting {
            rerouteGuidance(from: fix, current: result.state)
        }
    }

    private func rerouteGuidance(from fix: LocationFix, current: GuidanceState) {
        guidanceTask?.cancel()
        // Later tries, after one that failed, are quiet.
        let firstTry = !rerouteAnnounced
        rerouteAnnounced = true
        if firstTry { speak("Rerouting", news: true) }
        guidanceTask = Task {
            do {
                let stopsAhead = Array(guidanceStops.dropFirst(current.legsDone))
                let routes = try await api.navigationRoutes(
                    stops: [fix.point] + stopsAhead + [current.destination.point],
                    mode: current.mode,
                    // Standing still, a phone's heading is only noise.
                    heading: (fix.speed ?? 0) > 1 ? fix.bearing : nil,
                    options: guidanceOptions
                )
                if Task.isCancelled { return }
                guidanceStops = stopsAhead
                arrivalKey = nil
                let next = guidanceSession.onRerouted(routes[0])
                guidance = next
                if let next { maybeUpdateArrival(next) }
            } catch let error as WaylineError {
                if !Task.isCancelled {
                    guidance = guidanceSession.onRerouteFailed()
                    if firstTry { message = error.message }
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
        onSpeak?(text)
    }

    private func planTrip(_ next: Directions, refreshTimes: Bool) {
        routeTask?.cancel()
        var trip = next
        trip.focus = nil
        guard offlineManager.isOnline() else {
            trip.journeys = []
            trip.loading = false
            trip.error = "Directions need an internet connection."
            directions = trip
            return
        }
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

    // MARK: - OpenStreetMap contributions

    func setOsmUseTestServer(_ enabled: Bool) {
        guard osmUseTestServer != enabled else { return }
        osmUseTestServer = enabled
        osmSessionStore.saveUseTestServer(enabled)
        osmSession = osmSessionStore.loadSession().flatMap { $0.server == osmEndpoint.api ? $0 : nil }
        osmError = nil
    }

    /// Builds the system-browser PKCE authorization URL and persists the pending state + verifier.
    func beginOsmSignIn() -> URL? {
        let ep = osmEndpoint
        guard ep.loginAvailable else {
            message = "OpenStreetMap sign-in is not set up for this server."
            return nil
        }
        let state = OsmPkce.generateState()
        let verifier = OsmPkce.generateVerifier()
        let challenge = OsmPkce.codeChallenge(verifier: verifier)
        osmSessionStore.savePendingAuth(PendingOsmAuth(state: state, verifier: verifier, server: ep.api))
        return URL(string: OsmPkce.authorizeUrl(endpoint: ep, state: state, challenge: challenge))
    }

    func completeOsmSignIn(_ callbackUri: String) {
        guard let pending = osmSessionStore.loadPendingAuth() else { return }
        osmSessionStore.savePendingAuth(nil)
        let ep = osmEndpoint
        guard pending.server == ep.api else {
            message = "This sign-in link has expired. Start again from Wayline."
            return
        }
        switch OsmPkce.parseCallback(urlString: callbackUri, expectedState: pending.state) {
        case .cancelled:
            message = "Sign-in was cancelled."
        case .error(let text):
            message = text
        case .code(let code):
            osmBusy = true
            osmError = nil
            Task { @MainActor in
                defer { osmBusy = false }
                do {
                    let session = try await osmContribute.exchangeCode(endpoint: ep, code: code, verifier: pending.verifier)
                    osmSession = session
                    osmSessionStore.saveSession(session)
                    message = "Signed in to OpenStreetMap as \(session.userName)."
                } catch {
                    message = (error as? OsmContributeError)?.message ?? "The sign-in could not be completed."
                }
            }
        }
    }

    func signOutOsm() {
        let current = osmSession
        osmSession = nil
        osmSessionStore.saveSession(nil)
        if let current {
            let ep = osmEndpoint
            let client = osmContribute
            Task { await client.revokeToken(endpoint: ep, token: current.token) }
        }
    }

    func questionFor(_ place: Place) -> PlaceQuestion? {
        PlaceQuestionPicker.pick(place: place, config: contributionsConfig, handledOsmIds: handledOsmIds)
    }

    func nearbyQuestions(limit: Int = 5) -> [(place: Place, question: PlaceQuestion)] {
        Array(nearbyPlaces.compactMap { place in questionFor(place).map { (place: place, question: $0) } }.prefix(limit))
    }

    func dismissQuestion(_ question: PlaceQuestion) {
        osmSessionStore.markHandled(question.osmId)
        handledOsmIds = osmSessionStore.loadHandledOsmIds()
    }

    func answerQuestion(place: Place, question: PlaceQuestion, choice: PlaceQuestionChoice) {
        if choice.opensHoursEditor {
            openSuggestEdit(place, initialNote: "Opening hours: ")
            return
        }
        let session = osmSession
        let ep = osmEndpoint
        let today = PlaceQuestionPicker.todayIso()
        let locale = Locale.current.identifier
        osmBusy = true
        osmError = nil
        Task { @MainActor in
            defer { osmBusy = false }
            do {
                if let session, !choice.tagChanges.isEmpty, let comment = choice.comment {
                    let loaded = try await osmContribute.loadElement(endpoint: ep, osmId: question.osmId)
                    if let key = choice.onlyIfMissingKey, !(loaded.tags[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        dismissQuestion(question)
                        message = "Someone already added this. Thanks!"
                    } else {
                        let res = try await osmContribute.saveTags(
                            endpoint: ep, token: session.token, loaded: loaded,
                            changes: choice.tagChanges, comment: comment, survey: true, locale: locale
                        )
                        dismissQuestion(question)
                        message = res != nil ? "Thanks. Your answer is on OpenStreetMap." : "Someone already added this. Thanks!"
                    }
                } else if let noteReport = choice.noteReport {
                    let text = PlaceQuestionPicker.formatNoteText(
                        placeName: place.name, osmId: question.osmId, report: noteReport, todayIso: today, osmWebsite: ep.website
                    )
                    _ = try await osmContribute.createNote(endpoint: ep, token: session?.token, point: place.point, text: text)
                    dismissQuestion(question)
                    message = "Thanks. Local mappers can now see your note."
                } else {
                    dismissQuestion(question)
                    message = "Sign in with OpenStreetMap to save that answer directly."
                }
            } catch let err as OsmContributeError {
                if err.status == 401 || err.status == 403 { signOutOsm() }
                message = err.message
            } catch {
                message = "Could not save your answer."
            }
        }
    }

    func openSuggestEdit(_ place: Place, initialNote: String = "") {
        suggestEditPlace = place
        suggestEditInitialNote = initialNote
        suggestEditLoaded = nil
        osmError = nil
        if osmSession != nil, let osmId = place.osmId, PlaceQuestionPicker.isValidOsmId(osmId) {
            suggestEditLoading = true
            let ep = osmEndpoint
            Task { @MainActor in
                defer { suggestEditLoading = false }
                do {
                    suggestEditLoaded = try await osmContribute.loadElement(endpoint: ep, osmId: osmId)
                } catch let err as OsmContributeError {
                    osmError = err.message
                } catch {
                    osmError = "Could not load this place from OpenStreetMap."
                }
            }
        } else {
            suggestEditLoading = false
        }
    }

    func closeSuggestEdit() {
        suggestEditPlace = nil
        suggestEditLoaded = nil
        suggestEditLoading = false
        suggestEditInitialNote = ""
        osmError = nil
    }

    func savePlaceEdit(_ draft: PlaceEditDraft) {
        guard let session = osmSession, let loaded = suggestEditLoaded else { return }
        let ep = osmEndpoint
        let changes = OsmEditRules.buildEditTagChanges(currentTags: loaded.tags, draft: draft)
        guard !changes.isEmpty else {
            closeSuggestEdit()
            return
        }
        osmBusy = true
        osmError = nil
        Task { @MainActor in
            defer { osmBusy = false }
            do {
                _ = try await osmContribute.saveTags(
                    endpoint: ep, token: session.token, loaded: loaded,
                    changes: changes, comment: draft.comment, survey: draft.survey, locale: Locale.current.identifier
                )
                closeSuggestEdit()
                message = "Saved your edit to OpenStreetMap."
            } catch let err as OsmContributeError {
                if err.status == 401 || err.status == 403 { signOutOsm() }
                osmError = err.message
            } catch {
                osmError = "Could not save your edit."
            }
        }
    }

    func sendPlaceNote(place: Place, report: String) {
        let ep = osmEndpoint
        let today = PlaceQuestionPicker.todayIso()
        let text = PlaceQuestionPicker.formatNoteText(
            placeName: place.name, osmId: place.osmId, report: report, todayIso: today, osmWebsite: ep.website
        )
        osmBusy = true
        osmError = nil
        Task { @MainActor in
            defer { osmBusy = false }
            do {
                _ = try await osmContribute.createNote(endpoint: ep, token: osmSession?.token, point: place.point, text: text)
                closeSuggestEdit()
                message = "Thanks. Local mappers can now see your note."
            } catch let err as OsmContributeError {
                osmError = err.message
            } catch {
                osmError = "Could not send note."
            }
        }
    }

    func beginAddMissingPlace(at point: LonLat? = nil) {
        osmError = nil
        if let point {
            pickingNewPlacePin = false
            openNewPlaceSheet(at: point)
        } else {
            selected = nil
            directions = nil
            currentZoom = cameraZoom()
            pickingNewPlacePin = true
            syncHomeOverlays()
        }
    }

    func cancelAddMissingPlace() {
        pickingNewPlacePin = false
        newPlacePoint = nil
        nearbyOsmDuplicates = []
        osmError = nil
    }

    func confirmNewPlacePin() {
        pickingNewPlacePin = false
        openNewPlaceSheet(at: cameraCenter())
    }

    private func openNewPlaceSheet(at point: LonLat) {
        newPlacePoint = point
        nearbyOsmDuplicates = []
        loadingOsmDuplicates = true
        let ep = osmEndpoint
        Task { @MainActor in
            defer { loadingOsmDuplicates = false }
            do {
                nearbyOsmDuplicates = try await osmContribute.featuresNear(endpoint: ep, point: point, metres: 60)
            } catch {
                nearbyOsmDuplicates = []
            }
        }
    }

    func createMissingPlace(
        category: MissingPlaceCategory,
        name: String,
        hours: String,
        phone: String,
        website: String,
        wheelchair: String,
        comment: String,
        survey: Bool
    ) {
        guard let point = newPlacePoint, let session = osmSession else { return }
        let ep = osmEndpoint
        var tags = category.tags
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let h = hours.trimmingCharacters(in: .whitespacesAndNewlines)
        let p = phone.trimmingCharacters(in: .whitespacesAndNewlines)
        let w = website.trimmingCharacters(in: .whitespacesAndNewlines)
        if !n.isEmpty { tags["name"] = n }
        if !h.isEmpty { tags["opening_hours"] = h }
        if !p.isEmpty { tags["phone"] = p }
        if !w.isEmpty { tags["website"] = w }
        if !wheelchair.isEmpty { tags["wheelchair"] = wheelchair }
        osmBusy = true
        osmError = nil
        Task { @MainActor in
            defer { osmBusy = false }
            do {
                _ = try await osmContribute.createPlace(
                    endpoint: ep, token: session.token, point: point,
                    tags: tags, comment: comment, survey: survey, locale: Locale.current.identifier
                )
                cancelAddMissingPlace()
                message = "Added to OpenStreetMap."
            } catch let err as OsmContributeError {
                if err.status == 401 || err.status == 403 { signOutOsm() }
                osmError = err.message
            } catch {
                osmError = "Could not add this place."
            }
        }
    }

    func sendMissingPlaceNote(report: String) {
        guard let point = newPlacePoint else { return }
        let ep = osmEndpoint
        let today = PlaceQuestionPicker.todayIso()
        let text = PlaceQuestionPicker.formatNoteText(placeName: nil, osmId: nil, report: report, todayIso: today, osmWebsite: ep.website)
        osmBusy = true
        osmError = nil
        Task { @MainActor in
            defer { osmBusy = false }
            do {
                _ = try await osmContribute.createNote(endpoint: ep, token: osmSession?.token, point: point, text: text)
                cancelAddMissingPlace()
                message = "Thanks. Local mappers can now see your note."
            } catch let err as OsmContributeError {
                osmError = err.message
            } catch {
                osmError = "Could not send note."
            }
        }
    }

    func openPublicNote() {
        publicNoteOpen = true
        osmError = nil
    }

    func closePublicNote() {
        publicNoteOpen = false
    }

    func sendStandaloneNote(report: String) {
        let point = cameraCenter()
        let ep = osmEndpoint
        let today = PlaceQuestionPicker.todayIso()
        let text = PlaceQuestionPicker.formatNoteText(placeName: nil, osmId: nil, report: report, todayIso: today, osmWebsite: ep.website)
        osmBusy = true
        Task { @MainActor in
            defer { osmBusy = false }
            do {
                _ = try await osmContribute.createNote(endpoint: ep, token: osmSession?.token, point: point, text: text)
                publicNoteOpen = false
                message = "Thanks. Local mappers can now see your note."
            } catch let err as OsmContributeError {
                message = err.message
            } catch {
                message = "Could not send note."
            }
        }
    }
}

/// Bus stops keep their icon but drop their name, as on the web map. Done in the style itself, because changing the
/// label expression on the loaded map makes MapLibre crash.
private func hidingStopNames(_ json: String) -> String {
    guard let data = json.data(using: .utf8),
          var style = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          var layers = style["layers"] as? [[String: Any]],
          let index = layers.firstIndex(where: { $0["id"] as? String == "pois" }),
          var layout = layers[index]["layout"] as? [String: Any],
          let name = layout["text-field"]
    else { return json }
    layout["text-field"] = ["case", ["==", ["get", "kind"], "bus_stop"], "", name] as [Any]
    layers[index]["layout"] = layout
    style["layers"] = layers
    guard let out = try? JSONSerialization.data(withJSONObject: style),
          let text = String(data: out, encoding: .utf8)
    else { return json }
    return text
}
