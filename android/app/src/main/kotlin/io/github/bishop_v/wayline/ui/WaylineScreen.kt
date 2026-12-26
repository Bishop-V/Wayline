package io.github.bishop_v.wayline.ui

import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Directions
import androidx.compose.material.icons.filled.LocationSearching
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.viewmodel.compose.viewModel
import io.github.bishop_v.wayline.core.Format
import io.github.bishop_v.wayline.core.GuidanceSound
import io.github.bishop_v.wayline.core.HomeTab
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.SavedListRules
import io.github.bishop_v.wayline.core.SheetDetent
import io.github.bishop_v.wayline.core.recentPlaces
import io.github.bishop_v.wayline.navigation.NavigationService
import java.time.Instant
import java.util.Locale

@Composable
fun WaylineScreen(vm: MapViewModel = viewModel()) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val density = LocalDensity.current
    val uriHandler = LocalUriHandler.current
    val dark = isSystemInDarkTheme()
    val snackbar = remember { SnackbarHostState() }

    var locationGranted by remember { mutableStateOf(hasLocationPermission(context)) }
    var controller by remember { mutableStateOf<MapController?>(null) }
    var topHeight by remember { mutableIntStateOf(0) }
    var sheetHeight by remember { mutableIntStateOf(0) }
    var followAfterGrant by remember { mutableStateOf(false) }
    var tripOptionsShown by remember { mutableStateOf(false) }
    var layersShown by remember { mutableStateOf(false) }

    val guidance = vm.guidance
    val guidanceActive = guidance != null
    val announcer = remember(context) { VoiceAnnouncer(context) }
    DisposableEffect(announcer) {
        vm.onSpeak = announcer::speak
        onDispose {
            vm.onSpeak = null
            announcer.shutdown()
        }
    }
    val view = LocalView.current
    DisposableEffect(guidanceActive && guidance?.arrived != true) {
        view.keepScreenOn = guidanceActive && guidance?.arrived != true
        onDispose { view.keepScreenOn = false }
    }

    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        locationGranted = result.values.any { it }
        if (!locationGranted) followAfterGrant = false
    }
    // Guidance works without it, but then has no notification with the next turn on the lock screen.
    var notificationsAsked by rememberSaveable { mutableStateOf(false) }
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    fun requestLocation(follow: Boolean) {
        followAfterGrant = follow
        permissions.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION))
    }

    LocationUpdates(
        granted = locationGranted,
        navigationMode = guidanceActive,
        onFix = { fix -> if (vm.guidance != null) vm.onGuidanceLocation(fix) },
    ) { point -> vm.onLocation(point) }

    LaunchedEffect(Unit) {
        NavigationService.stopRequests.collect {
            vm.stopGuidance()
        }
    }
    LaunchedEffect(Unit) {
        io.github.bishop_v.wayline.OsmAuthCallback.uris.collect { uri ->
            vm.completeOsmSignIn(uri)
        }
    }
    LaunchedEffect(guidanceActive, locationGranted) {
        if (guidanceActive && locationGranted) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !notificationsAsked &&
                ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                notificationsAsked = true
                notifications.launch(android.Manifest.permission.POST_NOTIFICATIONS)
            }
            NavigationService.start(context, "Starting route", "Wayline turn-by-turn guidance active")
        } else {
            if (!guidanceActive) announcer.stop()
            NavigationService.stop(context)
        }
    }
    // A flow, because the screen isn't redrawn while the phone is locked, and that's when the notification matters.
    LaunchedEffect(locationGranted) {
        if (!locationGranted) return@LaunchedEffect
        snapshotFlow {
            vm.guidance?.let { active ->
                active.progress.instruction.text to if (active.arrived) {
                    "Arrived at ${active.destination.name}"
                } else {
                    "${Format.duration(active.progress.remainingDuration)} · ${Format.distance(active.progress.remainingDistance)}"
                }
            }
        }.collect { text -> if (text != null) NavigationService.update(context, text.first, text.second) }
    }
    LaunchedEffect(guidance?.sound) {
        if (guidance != null && guidance.sound != GuidanceSound.ALL) announcer.stop()
    }

    LaunchedEffect(Unit) { vm.loadNearbyPlaces(vm.region.center) }
    LaunchedEffect(locationGranted, controller, vm.myLocation != null) {
        if (followAfterGrant && locationGranted && vm.myLocation != null) {
            controller?.followLocation()
            followAfterGrant = false
        }
    }

    val message = vm.message
    LaunchedEffect(message) {
        if (message != null) {
            snackbar.showSnackbar(message)
            vm.messageShown()
        }
    }

    fun loadAirQuality() {
        val map = controller ?: return
        val (width, height) = map.size
        if (width > 0 && height > 0) vm.loadAirQuality(map.visibleBounds, width, height)
    }
    val shownLayers = vm.shownLayers
    LaunchedEffect(shownLayers.details, controller) { loadAirQuality() }

    val directions = vm.directions
    val selected = vm.selected
    val home = vm.homeState
    BackHandler(enabled = home.canGoBack || vm.pickingNewPlacePin || guidance?.powerSaving == true || vm.guidanceStepsOpen) {
        focus.clearFocus()
        vm.handleBack()
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val screenHeight = maxHeight
        val side = with(density) { 24.dp.roundToPx() }
        val filteredResults = vm.filteredSearchResults
        WaylineMap(
            region = vm.region,
            styleJson = vm.style(dark),
            selected = guidance?.destination ?: directions?.destination ?: selected,
            searchResults = when {
                guidance != null || directions != null -> emptyList()
                home.showsTabSheet && home.tab == HomeTab.YOU -> vm.openList?.let { SavedListRules.places(it) }.orEmpty()
                else -> filteredResults
            },
            savedPins = if (guidance == null) SavedListRules.shownPins(vm.savedLists) else emptyList(),
            journeys = directions?.journeys.orEmpty(),
            selectedJourney = directions?.selected ?: 0,
            guidance = guidance,
            locationGranted = locationGranted,
            myLocation = vm.myLocation,
            insets = MapInsets(top = topHeight + side, bottom = sheetHeight + side, side = side),
            offlineBounds = vm.offlineAreas.map { it.bounds },
            onReady = { map ->
                controller = map
                vm.cameraCenter = { map.center }
                vm.cameraZoom = { map.zoom }
            },
            onLongPress = { point -> if (directions == null && guidance == null) { focus.clearFocus(); vm.dropPin(point) } },
            onLabelTap = { place -> if (directions == null && guidance == null) { focus.clearFocus(); vm.selectMapPlace(place) } },
            onCameraIdle = { center ->
                loadAirQuality()
                if (vm.selectingOfflineArea) {
                    val b = vm.selectionBox
                    controller?.boundsForNormalizedRect(b.left, b.top, b.right, b.bottom)?.let(vm::updateOfflineSelectionBounds)
                } else if (guidance == null) {
                    vm.loadNearbyPlaces(center)
                    vm.onMapViewportChanged(center, controller?.zoom)
                }
            },
            focus = vm.guidanceFocus ?: directions?.focus,
            onRouteTap = vm::selectJourney,
            onGuidanceMapPan = vm::onGuidanceMapPan,
            catalog = vm.layerCatalog,
            layers = shownLayers,
            air = vm.airMap,
            onStreetPhoto = { id -> vm.layerCatalog.streetPhotoLink(id)?.let(uriHandler::openUri) },
            onMapLoadFailed = vm::onMapLoadFailed,
            modifier = Modifier.fillMaxSize(),
        )

        if (vm.searchOpen) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
                SearchResults(
                    query = vm.query,
                    results = vm.results,
                    recentSearches = if (vm.searchTarget == SearchTarget.PLACE) vm.recentSearches else emptyList(),
                    searching = vm.searching,
                    error = vm.searchError,
                    offerMyLocation = vm.searchTarget == SearchTarget.ORIGIN,
                    onChoose = { place -> focus.clearFocus(); vm.choose(place) },
                    onChooseRecent = { recent -> focus.clearFocus(); vm.chooseRecentSearch(recent) },
                    onRemoveRecent = vm::removeRecentSearch,
                    onClearRecents = vm::clearRecentSearches,
                    onChooseMyLocation = {
                        focus.clearFocus()
                        vm.chooseMyLocationAsOrigin()
                        if (!locationGranted) requestLocation(follow = false)
                    },
                    modifier = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars).padding(top = 68.dp),
                )
            }
        }

        // Top: the guidance banner, the trip planner, or the search bar.
        Box(
            Modifier.fillMaxWidth().align(Alignment.TopCenter).onSizeChanged { topHeight = it.height },
        ) {
            if (guidance != null) {
                GuidanceTopBanner(
                    guidance = guidance,
                    onOpenSteps = vm::openGuidanceSteps,
                    modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars),
                )
            } else if (directions != null && !vm.searchOpen) {
                DirectionsPanel(
                    directions = directions,
                    onBack = { vm.handleBack() },
                    onChooseOrigin = { vm.openSearch(SearchTarget.ORIGIN) },
                    onChooseDestination = { vm.openSearch(SearchTarget.DESTINATION) },
                    onSwap = vm::swapEnds,
                    onAddStop = vm::addStop,
                    onEditStop = vm::editStop,
                    onRemoveStop = vm::removeStop,
                    onMoveStopUp = vm::moveStopUp,
                    onMode = vm::setMode,
                    onOptions = { tripOptionsShown = true },
                    modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars),
                )
            } else if (home.showsTopSearchChrome) {
                val placeholder = when (vm.searchTarget) {
                    SearchTarget.ORIGIN -> "Choose a starting point"
                    SearchTarget.DESTINATION -> "Choose a destination"
                    SearchTarget.STOP -> "Add a stop"
                    SearchTarget.PLACE -> "Search Wayline"
                }
                Column(
                    Modifier
                        .fillMaxWidth()
                        .windowInsetsPadding(WindowInsets.statusBars)
                        .padding(top = 8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    SearchBar(
                        query = vm.query,
                        open = vm.searchOpen,
                        showBack = home.searchBarShowsBack,
                        placeholder = placeholder,
                        onQueryChange = vm::updateQuery,
                        onOpen = { vm.openSearch() },
                        onBack = { focus.clearFocus(); vm.handleBack() },
                        onClear = vm::clearSearch,
                        onSubmit = { focus.clearFocus(); vm.submitSearch() },
                        onAccountClick = { focus.clearFocus(); vm.openAccount() },
                        modifier = Modifier.padding(horizontal = 12.dp),
                    )
                    if (!vm.searchOpen) {
                        if (home.showsCategoryChips) {
                            Spacer(Modifier.height(6.dp))
                            CategoryChips(
                                activeCategoryId = vm.activeCategoryId,
                                onSelect = { category ->
                                    focus.clearFocus()
                                    vm.selectCategory(category)
                                },
                            )
                        }
                        Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
                            if (vm.showSearchThisArea && directions == null && guidance == null) {
                                SearchThisAreaButton(onClick = vm::searchThisArea, modifier = Modifier.align(Alignment.Center))
                            }
                            LayersButton(onClick = { focus.clearFocus(); layersShown = true }, modifier = Modifier.align(Alignment.CenterEnd))
                        }
                    } else {
                        Spacer(Modifier.height(8.dp))
                    }
                }
            }
        }

        // Bottom: active guidance, the place, the routes, or the persistent tab sheet and bottom bar.
        if (!vm.searchOpen) {
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth()) {
                if (home.showsMapFabs) {
                    Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
                        MapCredits(vm.layerCatalog.shown(shownLayers), Modifier.align(Alignment.BottomStart).padding(bottom = 4.dp))
                        Column(
                            modifier = Modifier.align(Alignment.BottomEnd),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            SmallFloatingActionButton(
                                onClick = {
                                    if (locationGranted) controller?.followLocation() else requestLocation(follow = true)
                                },
                                containerColor = MaterialTheme.colorScheme.surface,
                                contentColor = MaterialTheme.colorScheme.primary,
                            ) {
                                Icon(
                                    if (vm.myLocation != null) Icons.Filled.MyLocation else Icons.Filled.LocationSearching,
                                    contentDescription = "Show my location",
                                )
                            }
                            if (directions == null && selected == null) {
                                FloatingActionButton(
                                    onClick = { focus.clearFocus(); vm.openDirectionsSearch() },
                                    containerColor = MaterialTheme.colorScheme.primary,
                                    contentColor = MaterialTheme.colorScheme.onPrimary,
                                ) {
                                    Icon(Icons.Filled.Directions, contentDescription = "Directions")
                                }
                            }
                        }
                    }
                }
                if (guidance != null && (guidance.drive != null || guidance.recenterNeeded || guidance.overview)) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        guidance.drive?.let { SpeedPanel(it) }
                        Spacer(Modifier.weight(1f))
                        if ((guidance.recenterNeeded || guidance.overview) && !guidance.powerSaving) {
                            androidx.compose.material3.ElevatedButton(
                                onClick = vm::recenterGuidance,
                                shape = androidx.compose.foundation.shape.CircleShape,
                            ) {
                                Icon(Icons.Filled.MyLocation, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Recenter")
                            }
                        }
                    }
                }
                val overlaySheetHeight = (screenHeight - 48.dp).coerceAtLeast(260.dp)
                val directionsSheetHeight = (screenHeight - with(density) { topHeight.toDp() } - 16.dp).coerceAtLeast(220.dp)
                when {
                    guidance != null -> GuidanceBottomBar(
                        guidance = guidance,
                        zone = vm.region.zoneAt(Instant.now()),
                        onNextSound = vm::nextGuidanceSound,
                        onToggleOverview = vm::toggleGuidanceOverview,
                        onTogglePowerSaving = vm::toggleGuidancePowerSaving,
                        onWalkFromHere = vm::walkFromHere,
                        onEnd = vm::stopGuidance,
                        modifier = Modifier
                            .onSizeChanged { sheetHeight = it.height }
                            .windowInsetsPadding(WindowInsets.navigationBars),
                    )
                    directions != null -> RouteList(
                        directions = directions,
                        region = vm.region,
                        detent = home.directionsDetent,
                        availableHeight = directionsSheetHeight,
                        onDetentChange = vm::setDirectionsDetent,
                        onSelect = vm::selectJourney,
                        onPreviewStep = vm::previewStep,
                        onStartGuidance = {
                            if (!locationGranted) requestLocation(follow = false)
                            vm.startGuidance()
                        },
                        onRetry = vm::retryDirections,
                        onUseMyLocation = if (!locationGranted) ({ requestLocation(follow = false) }) else null,
                        modifier = Modifier
                            .onSizeChanged { sheetHeight = it.height }
                            .windowInsetsPadding(WindowInsets.navigationBars),
                    )
                    selected != null -> Box(
                        modifier = Modifier.fillMaxWidth().onSizeChanged { sheetHeight = it.height },
                    ) {
                        PlaceSheet(
                            place = selected,
                            detent = home.placeDetent,
                            availableHeight = overlaySheetHeight,
                            onDetentChange = vm::setPlaceDetent,
                            detailsLoading = vm.detailsLoading,
                            departures = vm.departures,
                            departuresLoading = vm.departuresLoading,
                            departuresError = vm.departuresError,
                            photos = vm.photos,
                            reviews = vm.reviews,
                            reviewsError = vm.reviewsError,
                            hourZone = vm.hourZoneFor(selected.point),
                            use24Hour = DateFormat.is24HourFormat(context),
                            canStart = locationGranted && vm.canStartGuidance(selected),
                            onDirections = {
                                if (!locationGranted) requestLocation(follow = false)
                                vm.startDirections(selected)
                            },
                            onStart = { vm.startGuidance(selected) },
                            onShare = { share(context, selected) },
                            savedIn = vm.savedListNames(selected),
                            onSave = vm::openSavePicker,
                            placeQuestion = vm.questionFor(selected),
                            osmSignedIn = vm.osmSession != null,
                            osmBusy = vm.osmBusy,
                            onAnswerQuestion = { q, c -> vm.answerQuestion(selected, q, c) },
                            onDismissQuestion = vm::dismissQuestion,
                            onSuggestEdit = { vm.openSuggestEdit(selected) },
                            onAddMissingPlaceHere = { vm.beginAddMissingPlace(selected.point) },
                            onClose = { vm.handleBack() },
                        )
                        if (vm.savePickerOpen) {
                            SavePickerDialog(
                                place = selected,
                                lists = vm.savedLists,
                                onToggle = vm::toggleSaved,
                                onNewList = vm::newList,
                                onDismiss = vm::closeSavePicker,
                            )
                        }
                    }
                    home.hasSearchResults -> SearchResultsSheet(
                        title = vm.searchResultsTitle.ifBlank { vm.query },
                        allResults = vm.searchResultPlaces,
                        filteredResults = filteredResults,
                        filter = vm.searchFilter,
                        loading = vm.searchResultsLoading,
                        error = vm.searchResultsError,
                        detent = home.resultsDetent,
                        availableHeight = overlaySheetHeight,
                        onDetentChange = vm::setResultsDetent,
                        onToggleOpenNow = vm::toggleOpenNowFilter,
                        onCycleRating = vm::cycleRatingFilter,
                        onCyclePrice = vm::cyclePriceFilter,
                        onToggleCategory = vm::toggleCategoryFilter,
                        onClearFilters = vm::clearSearchFilters,
                        onChoose = { place -> focus.clearFocus(); vm.choose(place) },
                        onClose = vm::clearSearchResults,
                        modifier = Modifier
                            .onSizeChanged { sheetHeight = it.height }
                            .windowInsetsPadding(WindowInsets.navigationBars),
                    )
                    home.showsTabSheet -> Column(
                        modifier = Modifier.fillMaxWidth().onSizeChanged { sheetHeight = it.height },
                    ) {
                        DraggableHomeSheet(
                            tab = home.tab,
                            detent = home.detent,
                            nearbyPlaces = vm.nearbyPlaces,
                            nearbyLoading = vm.nearbyLoading,
                            nearbyError = vm.nearbyError,
                            onDetentChange = vm::setSheetDetent,
                            onSelectPlace = { place ->
                                focus.clearFocus()
                                vm.selectMapPlace(place)
                            },
                            onRetryNearby = { vm.loadNearbyPlaces(vm.cameraCenter(), force = true) },
                            availableHeight = (screenHeight - 110.dp).coerceAtLeast(240.dp),
                            youContent = {
                                YouTabContent(
                                    lists = vm.savedLists,
                                    openList = vm.openList,
                                    recentPlaces = recentPlaces(vm.recentSearches),
                                    referencePoint = vm.myLocation ?: vm.cameraCenter(),
                                    syncMode = if (vm.deviceSignIn == null) ListSyncMode.OFF else vm.listSyncMode,
                                    expanded = home.detent != SheetDetent.SMALL,
                                    onOpenList = { id ->
                                        vm.openSavedList(id)
                                        val places = id?.let { SavedListRules.listById(vm.savedLists, it) }?.let { SavedListRules.places(it) }.orEmpty()
                                        placesBounds(places)?.let { bounds -> controller?.jumpTo(bounds) }
                                    },
                                    onNewList = { name, description, icon, color -> vm.newList(name, description, icon, color) },
                                    onEditList = vm::editSavedList,
                                    onSetShown = vm::setListShown,
                                    onDeleteList = vm::deleteSavedList,
                                    onRemovePlace = vm::removeSavedPlace,
                                    onSelectPlace = { place -> focus.clearFocus(); vm.choose(place) },
                                    onChooseRecent = { recent -> focus.clearFocus(); vm.chooseRecentSearch(recent) },
                                    onClearRecents = vm::clearRecentSearches,
                                )
                            },
                            contributeContent = {
                                ContributeTabContent(
                                    session = vm.osmSession,
                                    useTestServer = vm.osmUseTestServer,
                                    loginAvailable = vm.osmEndpoint.loginAvailable,
                                    busy = vm.osmBusy,
                                    nearbyQuestions = vm.nearbyQuestions(),
                                    expanded = home.detent != SheetDetent.SMALL,
                                    onSignIn = { vm.beginOsmSignIn()?.let(uriHandler::openUri) },
                                    onSignOut = vm::signOutOsm,
                                    onToggleTestServer = vm::updateOsmUseTestServer,
                                    onAddPlace = { vm.beginAddMissingPlace() },
                                    onLeaveNote = vm::openPublicNote,
                                    onAnswerChoice = vm::answerQuestion,
                                    onDismissQuestion = vm::dismissQuestion,
                                    onOpenPlace = { place -> focus.clearFocus(); vm.selectMapPlace(place) },
                                )
                            },
                        )
                        HomeBottomBar(
                            selected = home.tab,
                            onSelect = { tab ->
                                focus.clearFocus()
                                vm.selectTab(tab)
                            },
                        )
                    }
                }
            }
        }

        if (layersShown) {
            LayersSheet(
                catalog = vm.layerCatalog,
                state = shownLayers,
                online = vm.isOnline,
                aqiScale = vm.layerCatalog.aqiScale(vm.cameraCenter()),
                onType = vm::chooseMapType,
                onDetail = vm::toggleMapDetail,
                onClose = { layersShown = false },
            )
        }

        val trip = directions
        if (tripOptionsShown && trip != null) {
            TripOptionsDialog(
                mode = trip.mode,
                timing = trip.timing,
                options = trip.options,
                zone = vm.region.zoneAt(java.time.Instant.now()),
                onDismiss = { tripOptionsShown = false },
                onDone = { timing, options ->
                    tripOptionsShown = false
                    vm.setTripOptions(timing, options)
                },
            )
        }

        if (home.accountOpen) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clickable { vm.closeAccount() },
                contentAlignment = Alignment.BottomCenter,
            ) {
                AccountInfoSheet(
                    serverUrl = vm.serverBase,
                    regionName = vm.region.name,
                    offlineAreaCount = vm.offlineAreas.size,
                    onOpenOfflineAreas = {
                        focus.clearFocus()
                        vm.openOfflineAreas(controller?.visibleBounds)
                    },
                    onClose = { vm.closeAccount() },
                    accountContent = {
                        AccountSyncSection(
                            signedIn = vm.deviceSignIn,
                            mode = vm.listSyncMode,
                            busy = vm.accountBusy,
                            error = vm.accountError,
                            onSignIn = vm::signIn,
                            onSignOut = vm::signOut,
                        )
                    },
                )
            }
        }

        if (vm.offlineScreenOpen) {
            OfflineAreasScreen(
                areas = vm.offlineAreas,
                suggestedName = vm.offlineSuggestedName,
                isOnline = vm.isOnline,
                onUnmeteredWifi = vm.isOnUnmeteredWifi(),
                allowMobileData = vm.allowMobileData,
                estimate = vm.offlineEstimate,
                estimating = vm.offlineEstimating,
                downloading = vm.offlineDownloading,
                downloadProgress = vm.offlineProgress,
                pendingResumeName = vm.pendingResumeName,
                error = vm.offlineError,
                onBack = vm::closeOfflineAreas,
                onToggleMobileData = vm::updateAllowMobileData,
                onAdjustAreaOnMap = {
                    vm.beginSelectingOfflineArea { box ->
                        controller?.boundsForNormalizedRect(box.left, box.top, box.right, box.bottom) ?: vm.region.mapBounds
                    }
                },
                onDownload = vm::startOfflineDownload,
                onCancelDownload = vm::cancelOfflineDownload,
                onResumeDownload = vm::resumeOfflineDownload,
                onDiscardPendingDownload = vm::discardPendingOfflineDownload,
                onOpenArea = { area ->
                    vm.openOfflineAreaOnMap(area) { bounds -> controller?.jumpTo(bounds) }
                },
                onRenameArea = vm::renameOfflineArea,
                onDeleteArea = vm::deleteOfflineArea,
            )
        }

        if (vm.selectingOfflineArea) {
            OfflineAreaPickerOverlay(
                box = vm.selectionBox,
                estimate = vm.offlineEstimate,
                estimating = vm.offlineEstimating,
                error = vm.offlineError,
                onDrag = { handle, dx, dy ->
                    vm.updateOfflineSelectionBox(handle, dx, dy) { b ->
                        controller?.boundsForNormalizedRect(b.left, b.top, b.right, b.bottom) ?: vm.region.mapBounds
                    }
                },
                onConfirm = {
                    val b = vm.selectionBox
                    val bounds = controller?.boundsForNormalizedRect(b.left, b.top, b.right, b.bottom) ?: vm.region.mapBounds
                    vm.confirmOfflineSelection(bounds)
                },
                onCancel = vm::cancelOfflineSelection,
            )
        }

        if (vm.pickingNewPlacePin) {
            AddPlacePinOverlay(
                zoom = vm.currentZoom,
                onUseSpot = vm::confirmNewPlacePin,
                onCancel = vm::cancelAddMissingPlace,
            )
        }

        vm.suggestEditPlace?.let { editPlace ->
            SuggestEditSheet(
                place = editPlace,
                session = vm.osmSession,
                loaded = vm.suggestEditLoaded,
                loading = vm.suggestEditLoading,
                saving = vm.osmBusy,
                error = vm.osmError,
                loginAvailable = vm.osmEndpoint.loginAvailable,
                initialNoteText = vm.suggestEditInitialNote,
                useTestServer = vm.osmUseTestServer,
                onSignIn = { vm.beginOsmSignIn()?.let(uriHandler::openUri) },
                onSaveEdit = vm::savePlaceEdit,
                onSendNote = { report -> vm.sendPlaceNote(editPlace, report) },
                onDismiss = vm::closeSuggestEdit,
            )
        }

        vm.newPlacePoint?.let { pt ->
            AddMissingPlaceSheet(
                point = pt,
                session = vm.osmSession,
                nearbyDuplicates = vm.nearbyOsmDuplicates,
                loadingDuplicates = vm.loadingOsmDuplicates,
                saving = vm.osmBusy,
                error = vm.osmError,
                useTestServer = vm.osmUseTestServer,
                onOpenDuplicate = { dup ->
                    vm.cancelAddMissingPlace()
                    vm.selectMapPlace(
                        Place(
                            id = dup.osmId,
                            name = dup.name,
                            point = dup.point,
                            kind = dup.tags["amenity"] ?: dup.tags["shop"] ?: dup.tags["leisure"] ?: "place",
                            osmId = dup.osmId,
                        ),
                    )
                },
                onCreatePlace = vm::createMissingPlace,
                onSendNote = vm::sendMissingPlaceNote,
                onDismiss = vm::cancelAddMissingPlace,
            )
        }

        if (vm.publicNoteOpen) {
            PublicNoteDialog(
                point = vm.cameraCenter(),
                saving = vm.osmBusy,
                useTestServer = vm.osmUseTestServer,
                onSend = vm::sendStandaloneNote,
                onDismiss = vm::closePublicNote,
            )
        }

        if (guidance != null && vm.guidanceStepsOpen) {
            GuidanceStepsSheet(
                guidance = guidance,
                onPreviewStep = vm::previewGuidanceStep,
                onDismiss = vm::closeGuidanceSteps,
            )
        }

        if (guidance != null && guidance.powerSaving) {
            PowerSavingGuidanceOverlay(
                guidance = guidance,
                zone = vm.region.zoneAt(Instant.now()),
                onExit = { vm.setGuidancePowerSaving(false) },
                modifier = Modifier.fillMaxSize(),
            )
        }

        SnackbarHost(
            snackbar,
            Modifier.align(Alignment.BottomCenter).windowInsetsPadding(WindowInsets.navigationBars).padding(bottom = 84.dp),
        )
    }
}

/** Shares a place as text with an OpenStreetMap link, which every phone and browser can open. */
private fun share(context: android.content.Context, place: Place) {
    val lat = String.format(Locale.ROOT, "%.6f", place.point.lat)
    val lon = String.format(Locale.ROOT, "%.6f", place.point.lon)
    val link = "https://www.openstreetmap.org/?mlat=$lat&mlon=$lon#map=18/$lat/$lon"
    val text = listOfNotNull(place.name, place.address, link).joinToString("\n")
    val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    context.startActivity(Intent.createChooser(intent, "Share place"))
}

/** The area that holds these places, with a little room round a single one. */
private fun placesBounds(places: List<io.github.bishop_v.wayline.core.Place>): io.github.bishop_v.wayline.core.Bounds? {
    if (places.isEmpty()) return null
    val pad = 0.005
    return io.github.bishop_v.wayline.core.Bounds(
        west = places.minOf { it.point.lon } - pad,
        south = places.minOf { it.point.lat } - pad,
        east = places.maxOf { it.point.lon } + pad,
        north = places.maxOf { it.point.lat } + pad,
    )
}
