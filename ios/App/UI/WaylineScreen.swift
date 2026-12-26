import SwiftUI
import UIKit
import WaylineCore

private extension View {
    /// Reports this view's height, so the map can keep clear of it when it frames a place or a route.
    func reportHeight(_ height: Binding<CGFloat>) -> some View {
        onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height.wrappedValue = $0 }
    }
}

/// The app's one screen, laid out as in the Android app's WaylineScreen: the map, the search bar or trip planner on
/// top, and the place, routes, or persistent tab sheet and bottom bar below.
struct WaylineScreen: View {
    var vm: MapViewModel
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL
    @State private var locationGranted = false
    @State private var controller: MapController?
    @State private var topHeight: CGFloat = 0
    @State private var sheetHeight: CGFloat = 0
    @State private var followAfterGrant = false
    @State private var location: LocationUpdates?
    @State private var announcer = VoiceAnnouncer()
    @State private var shownMessage: String?
    @State private var tripOptionsShown = false
    @State private var layersShown = false

    var body: some View {
        let guidance = vm.guidance
        let directions = vm.directions
        let selected = vm.selected
        let home = vm.homeState
        let filteredResults = vm.filteredSearchResults
        GeometryReader { proxy in
            let availableSheetHeight = max(240, proxy.size.height - 110)
            ZStack {
                WaylineMap(
                    region: vm.region,
                    styleURL: vm.style(dark: colorScheme == .dark),
                    selected: guidance?.destination ?? directions?.destination ?? selected,
                    searchResults: guidance != nil || directions != nil ? []
                        : home.showsTabSheet && home.tab == .you ? vm.openList.map(SavedListRules.places) ?? []
                        : filteredResults,
                    savedPins: guidance == nil ? SavedListRules.shownPins(vm.savedLists) : [],
                    journeys: directions?.journeys ?? [],
                    selectedJourney: directions?.selected ?? 0,
                    guidance: guidance,
                    locationGranted: locationGranted,
                    myLocation: vm.myLocation,
                    insets: MapInsets(top: topHeight + 24, bottom: sheetHeight + 24, side: 24),
                    offlineBounds: vm.offlineAreas.map(\.bounds),
                    onReady: { map in
                        controller = map
                        vm.cameraCenter = { [weak map] in map?.center ?? vm.region.center }
                        vm.cameraZoom = { [weak map] in map?.zoom ?? 13 }
                    },
                    onLongPress: { point in if vm.directions == nil && vm.guidance == nil { vm.dropPin(point) } },
                    onLabelTap: { place in if vm.directions == nil && vm.guidance == nil { vm.selectMapPlace(place) } },
                    onCameraIdle: { center in
                        loadAirQuality()
                        if vm.selectingOfflineArea {
                            let b = vm.selectionBox
                            if let bounds = controller?.boundsForNormalizedRect(left: b.left, top: b.top, right: b.right, bottom: b.bottom) {
                                vm.updateOfflineSelectionBounds(bounds)
                            }
                        } else if vm.guidance == nil {
                            vm.loadNearbyPlaces(near: center)
                            vm.onMapViewportChanged(center: center, zoom: controller?.zoom)
                        }
                    },
                    focus: vm.guidanceFocus ?? directions?.focus,
                    onRouteTap: { vm.selectJourney($0) },
                    onGuidanceMapPan: { vm.onGuidanceMapPan() },
                    catalog: vm.layerCatalog,
                    layers: vm.shownLayers,
                    air: vm.airMap,
                    onStreetPhoto: { id in
                        if let link = vm.layerCatalog.streetPhotoLink(id), let url = URL(string: link) { openURL(url) }
                    },
                    onMapLoadFailed: { vm.onMapLoadFailed() }
                )
                .ignoresSafeArea()

                if vm.searchOpen {
                    WaylineColors.surface
                        .ignoresSafeArea()
                    SearchResults(
                        query: vm.query,
                        results: vm.results,
                        recentSearches: vm.searchTarget == .place ? vm.recentSearches : [],
                        searching: vm.searching,
                        error: vm.searchError,
                        offerMyLocation: vm.searchTarget == .origin,
                        onChoose: { vm.choose($0) },
                        onChooseRecent: { vm.chooseRecentSearch($0) },
                        onRemoveRecent: { vm.removeRecentSearch($0) },
                        onClearRecents: { vm.clearRecentSearches() },
                        onChooseMyLocation: {
                            vm.chooseMyLocationAsOrigin()
                            if !locationGranted { requestLocation(follow: false) }
                        }
                    )
                    .padding(.top, 68)
                }

                VStack(spacing: 0) {
                    top(guidance: guidance, directions: directions)
                        .reportHeight($topHeight)
                    Spacer(minLength: 0)
                    if !vm.searchOpen {
                        bottom(
                            guidance: guidance,
                            directions: directions,
                            selected: selected,
                            home: home,
                            filteredResults: filteredResults,
                            availableSheetHeight: availableSheetHeight,
                            screenHeight: proxy.size.height
                        )
                    }
                }

                if let shownMessage {
                    VStack {
                        Spacer()
                        Text(shownMessage)
                            .font(.subheadline)
                            .foregroundStyle(.white)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                            .background(Color.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 8))
                            .padding(.bottom, 84)
                    }
                    .transition(.opacity)
                }

                if vm.selectingOfflineArea {
                    OfflineAreaPickerOverlay(
                        box: vm.selectionBox,
                        estimate: vm.offlineEstimate,
                        estimating: vm.offlineEstimating,
                        error: vm.offlineError,
                        onDrag: { handle, dx, dy in
                            vm.updateOfflineSelectionBox(handle: handle, dx: dx, dy: dy) { b in
                                controller?.boundsForNormalizedRect(left: b.left, top: b.top, right: b.right, bottom: b.bottom)
                                    ?? vm.region.mapBounds
                            }
                        },
                        onConfirm: {
                            let b = vm.selectionBox
                            let bounds = controller?.boundsForNormalizedRect(left: b.left, top: b.top, right: b.right, bottom: b.bottom)
                                ?? vm.region.mapBounds
                            vm.confirmOfflineSelection(bounds)
                        },
                        onCancel: { vm.cancelOfflineSelection() }
                    )
                }

                if vm.pickingNewPlacePin {
                    AddPlacePinOverlay(
                        zoom: vm.currentZoom,
                        onUseSpot: { vm.confirmNewPlacePin() },
                        onCancel: { vm.cancelAddMissingPlace() }
                    )
                }

                if let guidance, guidance.powerSaving {
                    PowerSavingGuidanceOverlay(
                        guidance: guidance,
                        zone: vm.region.zoneAt(Date()),
                        onExit: { vm.setGuidancePowerSaving(false) }
                    )
                }
            }
            .fullScreenCover(isPresented: Binding(
                get: { vm.offlineScreenOpen },
                set: { open in if !open { vm.closeOfflineAreas() } }
            )) {
                OfflineAreasScreen(
                    areas: vm.offlineAreas,
                    suggestedName: vm.offlineSuggestedName,
                    isOnline: vm.isOnline,
                    onUnmeteredWifi: vm.isOnUnmeteredWifi(),
                    allowMobileData: vm.allowMobileData,
                    estimate: vm.offlineEstimate,
                    estimating: vm.offlineEstimating,
                    downloading: vm.offlineDownloading,
                    downloadProgress: vm.offlineProgress,
                    pendingResumeName: vm.pendingResumeName,
                    error: vm.offlineError,
                    onBack: { vm.closeOfflineAreas() },
                    onToggleMobileData: { vm.updateAllowMobileData($0) },
                    onAdjustAreaOnMap: {
                        vm.beginSelectingOfflineArea { box in
                            controller?.boundsForNormalizedRect(left: box.left, top: box.top, right: box.right, bottom: box.bottom)
                                ?? vm.region.mapBounds
                        }
                    },
                    onDownload: { vm.startOfflineDownload(areaName: $0) },
                    onCancelDownload: { vm.cancelOfflineDownload() },
                    onResumeDownload: { vm.resumeOfflineDownload() },
                    onDiscardPendingDownload: { vm.discardPendingOfflineDownload() },
                    onOpenArea: { area in
                        vm.openOfflineAreaOnMap(area) { bounds in controller?.jumpTo(bounds) }
                    },
                    onRenameArea: { vm.renameOfflineArea(id: $0, newName: $1) },
                    onDeleteArea: { vm.deleteOfflineArea(id: $0) }
                )
            }
        }
        .sheet(isPresented: Binding(
            get: { vm.homeState.accountOpen },
            set: { open in if !open { vm.closeAccount() } }
        )) {
            AccountInfoSheet(
                serverUrl: vm.serverBase,
                regionName: vm.region.name,
                offlineAreaCount: vm.offlineAreas.count,
                onOpenOfflineAreas: { vm.openOfflineAreas(visibleBounds: controller?.visibleBounds) },
                onClose: { vm.handleBack() },
                accountContent: AnyView(AccountSyncSection(
                    signedIn: vm.deviceSignIn,
                    mode: vm.listSyncMode,
                    busy: vm.accountBusy,
                    error: vm.accountError,
                    onSignIn: { vm.signIn(username: $0, password: $1) },
                    onSignOut: { vm.signOut() }
                ))
            )
        }
        .sheet(isPresented: Binding(
            get: { vm.savePickerOpen && vm.selected != nil },
            set: { open in if !open { vm.savePickerOpen = false } }
        )) {
            if let selected = vm.selected {
                SavePickerSheet(
                    place: selected,
                    lists: vm.savedLists,
                    onToggle: { vm.toggleSaved(listId: $0) },
                    onNewList: { vm.newList(name: $0) },
                    onDone: { vm.savePickerOpen = false }
                )
                .presentationDetents([.medium, .large])
            }
        }
        .sheet(isPresented: $layersShown) {
            LayersSheet(
                catalog: vm.layerCatalog,
                state: vm.shownLayers,
                online: vm.isOnline,
                aqiScale: vm.layerCatalog.aqiScale(vm.cameraCenter()),
                onType: { vm.chooseMapType($0) },
                onDetail: { vm.toggleMapDetail($0) }
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .onChange(of: vm.shownLayers.details) { _, _ in loadAirQuality() }
        .sheet(isPresented: $tripOptionsShown) {
            if let directions = vm.directions {
                TripOptionsSheet(mode: directions.mode, timing: directions.timing, options: directions.options) { timing, options in
                    tripOptionsShown = false
                    vm.setTripOptions(timing: timing, options: options)
                }
                .presentationDetents([.medium, .large])
            }
        }
        .sheet(isPresented: Binding(
            get: { vm.suggestEditPlace != nil },
            set: { open in if !open { vm.closeSuggestEdit() } }
        )) {
            if let editPlace = vm.suggestEditPlace {
                SuggestEditSheet(
                    place: editPlace,
                    session: vm.osmSession,
                    loaded: vm.suggestEditLoaded,
                    loading: vm.suggestEditLoading,
                    saving: vm.osmBusy,
                    error: vm.osmError,
                    loginAvailable: vm.osmEndpoint.loginAvailable,
                    initialNoteText: vm.suggestEditInitialNote,
                    useTestServer: vm.osmUseTestServer,
                    onSignIn: { if let url = vm.beginOsmSignIn() { openURL(url) } },
                    onSaveEdit: { vm.savePlaceEdit($0) },
                    onSendNote: { vm.sendPlaceNote(place: editPlace, report: $0) },
                    onDismiss: { vm.closeSuggestEdit() }
                )
            }
        }
        .sheet(isPresented: Binding(
            get: { vm.newPlacePoint != nil },
            set: { open in if !open { vm.cancelAddMissingPlace() } }
        )) {
            if let pt = vm.newPlacePoint {
                AddMissingPlaceSheet(
                    point: pt,
                    session: vm.osmSession,
                    nearbyDuplicates: vm.nearbyOsmDuplicates,
                    loadingDuplicates: vm.loadingOsmDuplicates,
                    saving: vm.osmBusy,
                    error: vm.osmError,
                    useTestServer: vm.osmUseTestServer,
                    onOpenDuplicate: { dup in
                        vm.cancelAddMissingPlace()
                        vm.selectMapPlace(
                            Place(
                                id: dup.osmId,
                                name: dup.name,
                                point: dup.point,
                                kind: dup.tags["amenity"] ?? dup.tags["shop"] ?? dup.tags["leisure"] ?? "place",
                                osmId: dup.osmId
                            )
                        )
                    },
                    onCreatePlace: { category, name, hours, phone, website, wheelchair, comment, survey in
                        vm.createMissingPlace(
                            category: category, name: name, hours: hours, phone: phone,
                            website: website, wheelchair: wheelchair, comment: comment, survey: survey
                        )
                    },
                    onSendNote: { vm.sendMissingPlaceNote(report: $0) },
                    onDismiss: { vm.cancelAddMissingPlace() }
                )
            }
        }
        .sheet(isPresented: Binding(
            get: { vm.publicNoteOpen },
            set: { open in if !open { vm.closePublicNote() } }
        )) {
            PublicNoteSheet(
                point: vm.cameraCenter(),
                saving: vm.osmBusy,
                useTestServer: vm.osmUseTestServer,
                onSend: { vm.sendStandaloneNote(report: $0) },
                onDismiss: { vm.closePublicNote() }
            )
        }
        .sheet(isPresented: Binding(
            get: { vm.guidanceStepsOpen && vm.guidance != nil },
            set: { open in if !open { vm.closeGuidanceSteps() } }
        )) {
            if let guidance = vm.guidance {
                GuidanceStepsSheet(
                    guidance: guidance,
                    onPreviewStep: { vm.previewGuidanceStep($0) },
                    onDismiss: { vm.closeGuidanceSteps() }
                )
            }
        }
        .onAppear {
            vm.onSpeak = { [announcer] in announcer.speak($0) }
            startLocation()
            vm.loadNearbyPlaces(near: vm.region.center)
        }
        .onChange(of: vm.guidance != nil) { _, active in
            location?.setNavigationMode(active, mode: vm.guidance?.mode)
            if !active { announcer.stop() }
        }
        .onChange(of: vm.guidance.map { !$0.arrived } ?? false) { _, moving in
            UIApplication.shared.isIdleTimerDisabled = moving
        }
        .onChange(of: vm.guidance?.sound) { _, sound in
            if let sound, sound != .all { announcer.stop() }
        }
        .onChange(of: vm.message) { _, message in
            guard let message else { return }
            withAnimation { shownMessage = message }
            vm.messageShown()
            Task {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                withAnimation { if shownMessage == message { shownMessage = nil } }
            }
        }
        .onChange(of: vm.myLocation != nil) { _, hasLocation in
            if followAfterGrant && locationGranted && hasLocation {
                controller?.followLocation()
                followAfterGrant = false
            }
        }
    }

    private func loadAirQuality() {
        guard let controller, let bounds = controller.visibleBounds, controller.size.width > 0, controller.size.height > 0 else { return }
        vm.loadAirQuality(view: bounds, width: Double(controller.size.width), height: Double(controller.size.height))
    }

    @ViewBuilder
    private func top(guidance: GuidanceState?, directions: Directions?) -> some View {
        let home = vm.homeState
        if let guidance {
            GuidanceTopBanner(guidance: guidance, onOpenSteps: { vm.openGuidanceSteps() })
        } else if let directions, !vm.searchOpen {
            DirectionsPanel(
                directions: directions,
                onBack: { vm.handleBack() },
                onChooseOrigin: { vm.openSearch(.origin) },
                onChooseDestination: { vm.openSearch(.destination) },
                onSwap: { vm.swapEnds() },
                onAddStop: { vm.addStop() },
                onEditStop: { vm.editStop($0) },
                onRemoveStop: { vm.removeStop($0) },
                onMoveStopUp: { vm.moveStopUp($0) },
                onMode: { vm.setMode($0) },
                onOptions: { tripOptionsShown = true }
            )
        } else if home.showsTopSearchChrome {
            let placeholder: String = {
                switch vm.searchTarget {
                case .origin: return "Choose a starting point"
                case .destination: return "Choose a destination"
                case .stop: return "Add a stop"
                case .place: return "Search Wayline"
                }
            }()
            VStack(spacing: 6) {
                SearchBar(
                    query: vm.query,
                    open: vm.searchOpen,
                    placeholder: placeholder,
                    onQueryChange: { vm.updateQuery($0) },
                    onOpen: { vm.openSearch() },
                    onBack: { vm.handleBack() },
                    onClear: { vm.clearSearch() },
                    onSubmit: { vm.submitSearch() },
                    onAccount: { vm.openAccount() },
                    showBack: home.searchBarShowsBack
                )
                .padding(.horizontal, 12)
                if !vm.searchOpen {
                    if home.showsCategoryChips {
                        CategoryChips(activeCategoryId: vm.activeCategoryId, onSelect: { vm.selectCategory($0) })
                    }
                    ZStack {
                        if vm.showSearchThisArea && directions == nil && guidance == nil {
                            SearchThisAreaButton { vm.searchThisArea() }
                        }
                        HStack {
                            Spacer()
                            LayersButton { layersShown = true }
                        }
                        .padding(.horizontal, 12)
                    }
                }
            }
            .padding(.top, 8)
        }
    }

    @ViewBuilder
    private func bottom(
        guidance: GuidanceState?,
        directions: Directions?,
        selected: Place?,
        home: HomeNavigationState,
        filteredResults: [Place],
        availableSheetHeight: CGFloat,
        screenHeight: CGFloat
    ) -> some View {
        let overlaySheetHeight = max(260, screenHeight - 48)
        let directionsSheetHeight = max(220, screenHeight - topHeight - 16)
        VStack(spacing: 0) {
            if home.showsMapFabs {
                HStack(alignment: .bottom) {
                    MapCredits(layers: vm.layerCatalog.shown(vm.shownLayers))
                        .padding(.bottom, 4)
                    Spacer()
                    VStack(spacing: 10) {
                        Button {
                            if locationGranted { controller?.followLocation() } else { requestLocation(follow: true) }
                        } label: {
                            Image(systemName: vm.myLocation != nil ? "location.fill" : "location")
                                .font(.system(size: 18))
                                .foregroundStyle(WaylineColors.primary)
                                .frame(width: 44, height: 44)
                                .background(WaylineColors.surface, in: RoundedRectangle(cornerRadius: 12))
                                .shadow(color: .black.opacity(0.2), radius: 3, y: 1)
                        }
                        .accessibilityLabel("Show my location")

                        if directions == nil && selected == nil {
                            Button {
                                vm.openDirectionsSearch()
                            } label: {
                                Image(systemName: "arrow.triangle.turn.up.right.diamond.fill")
                                    .font(.system(size: 20))
                                    .foregroundStyle(.white)
                                    .frame(width: 52, height: 52)
                                    .background(WaylineColors.primary, in: RoundedRectangle(cornerRadius: 16))
                                    .shadow(color: .black.opacity(0.22), radius: 4, y: 2)
                            }
                            .accessibilityLabel("Directions")
                        }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }

            if let guidance, guidance.drive != nil || guidance.recenterNeeded || guidance.overview {
                HStack(alignment: .bottom) {
                    if let drive = guidance.drive {
                        SpeedPanel(drive: drive)
                    }
                    Spacer()
                    if (guidance.recenterNeeded || guidance.overview) && !guidance.powerSaving {
                        Button(action: { vm.recenterGuidance() }) {
                            Label("Recenter", systemImage: "location.north.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(WaylineColors.primary)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .background(WaylineColors.surface, in: Capsule())
                                .shadow(color: .black.opacity(0.2), radius: 3, y: 1)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }

            Group {
                if let guidance {
                    GuidanceBottomBar(
                        guidance: guidance,
                        zone: vm.region.zoneAt(Date()),
                        onNextSound: { vm.nextGuidanceSound() },
                        onToggleOverview: { vm.toggleGuidanceOverview() },
                        onTogglePowerSaving: { vm.toggleGuidancePowerSaving() },
                        onWalkFromHere: { vm.walkFromHere() },
                        onEnd: { vm.stopGuidance() }
                    )
                    .reportHeight($sheetHeight)
                } else if let directions {
                    RouteList(
                        directions: directions,
                        region: vm.region,
                        detent: home.directionsDetent,
                        availableHeight: directionsSheetHeight,
                        onDetentChange: { vm.setDirectionsDetent($0) },
                        onSelect: { vm.selectJourney($0) },
                        onPreviewStep: { vm.previewStep($0) },
                        onStartGuidance: {
                            if !locationGranted { requestLocation(follow: false) }
                            vm.startGuidance()
                        },
                        onRetry: { vm.retryDirections() },
                        onUseMyLocation: locationGranted ? nil : { requestLocation(follow: false) }
                    )
                    .reportHeight($sheetHeight)
                } else if let selected {
                    PlaceSheet(
                        place: selected,
                        detent: home.placeDetent,
                        availableHeight: overlaySheetHeight,
                        onDetentChange: { vm.setPlaceDetent($0) },
                        detailsLoading: vm.detailsLoading,
                        departures: vm.departures,
                        departuresLoading: vm.departuresLoading,
                        departuresError: vm.departuresError,
                        photos: vm.photos,
                        reviews: vm.reviews,
                        reviewsError: vm.reviewsError,
                        hourZone: vm.hourZone(for: selected.point),
                        use24Hour: uses24HourClock(),
                        canStart: locationGranted && vm.canStartGuidance(to: selected),
                        onDirections: {
                            if !locationGranted { requestLocation(follow: false) }
                            vm.startDirections(selected)
                        },
                        onStart: { vm.startGuidance(to: selected) },
                        savedIn: vm.savedListNames(selected),
                        onSave: { vm.openSavePicker() },
                        onClose: { vm.handleBack() }
                    )
                    .reportHeight($sheetHeight)
                } else if home.hasSearchResults {
                    SearchResultsSheet(
                        title: vm.searchResultsTitle.isEmpty ? vm.query : vm.searchResultsTitle,
                        allResults: vm.searchResultPlaces,
                        filteredResults: filteredResults,
                        filter: vm.searchFilter,
                        loading: vm.searchResultsLoading,
                        error: vm.searchResultsError,
                        detent: home.resultsDetent,
                        availableHeight: overlaySheetHeight,
                        onDetentChange: { vm.setResultsDetent($0) },
                        onToggleOpenNow: { vm.toggleOpenNowFilter() },
                        onCycleRating: { vm.cycleRatingFilter() },
                        onCyclePrice: { vm.cyclePriceFilter() },
                        onToggleCategory: { vm.toggleCategoryFilter($0) },
                        onClearFilters: { vm.clearSearchFilters() },
                        onChoose: { vm.choose($0) },
                        onClose: { vm.clearSearchResults() }
                    )
                    .reportHeight($sheetHeight)
                } else if home.showsTabSheet {
                    VStack(spacing: 0) {
                        DraggableHomeSheet(
                            tab: home.tab,
                            detent: home.detent,
                            nearbyPlaces: vm.nearbyPlaces,
                            nearbyLoading: vm.nearbyLoading,
                            nearbyError: vm.nearbyError,
                            availableHeight: availableSheetHeight,
                            onDetentChange: { vm.setSheetDetent($0) },
                            onSelectPlace: { vm.selectMapPlace($0) },
                            onRetryNearby: { vm.loadNearbyPlaces(near: vm.cameraCenter(), force: true) },
                            youContent: AnyView(YouTabContent(
                                lists: vm.savedLists,
                                openList: vm.openList,
                                recentPlaces: recentPlaces(vm.recentSearches),
                                referencePoint: vm.myLocation ?? vm.cameraCenter(),
                                syncMode: vm.deviceSignIn == nil ? .off : vm.listSyncMode,
                                expanded: home.detent != .small,
                                onOpenList: { id in
                                    vm.openSavedList(id)
                                    let places = id.flatMap { SavedListRules.listById(vm.savedLists, $0) }.map(SavedListRules.places) ?? []
                                    if let bounds = placesBounds(places) { controller?.jumpTo(bounds) }
                                },
                                onNewList: { name, description, icon, color in
                                    vm.newList(name: name, description: description, icon: icon, color: color)
                                },
                                onEditList: { id, name, description, icon, color in
                                    vm.editSavedList(id: id, name: name, description: description, icon: icon, color: color)
                                },
                                onSetShown: { vm.setListShown($0, shown: $1) },
                                onDeleteList: { vm.deleteSavedList($0) },
                                onRemovePlace: { vm.removeSavedPlace(listId: $0, place: $1) },
                                onSelectPlace: { vm.choose($0) },
                                onChooseRecent: { vm.chooseRecentSearch($0) },
                                onClearRecents: { vm.clearRecentSearches() }
                            )),
                            contributeContent: AnyView(ContributeTabContent(
                                session: vm.osmSession,
                                useTestServer: vm.osmUseTestServer,
                                loginAvailable: vm.osmEndpoint.loginAvailable,
                                busy: vm.osmBusy,
                                nearbyQuestions: vm.nearbyQuestions(),
                                expanded: home.detent != .small,
                                onSignIn: { if let url = vm.beginOsmSignIn() { openURL(url) } },
                                onSignOut: { vm.signOutOsm() },
                                onToggleTestServer: { vm.setOsmUseTestServer($0) },
                                onAddPlace: { vm.beginAddMissingPlace() },
                                onLeaveNote: { vm.openPublicNote() },
                                onAnswerChoice: { place, q, c in vm.answerQuestion(place: place, question: q, choice: c) },
                                onDismissQuestion: { vm.dismissQuestion($0) },
                                onOpenPlace: { vm.selectMapPlace($0) }
                            ))
                        )
                        HomeBottomBar(selected: home.tab) { vm.selectTab($0) }
                    }
                    .reportHeight($sheetHeight)
                }
            }
        }
    }

    private func startLocation() {
        guard location == nil else { return }
        let updates = LocationUpdates(
            onLocation: { vm.onLocation($0) },
            onLocationFix: { fix in if vm.guidance != nil { vm.onGuidanceLocation(fix) } },
            onAuthorization: { granted in
                locationGranted = granted
                if !granted { followAfterGrant = false }
            }
        )
        location = updates
        locationGranted = updates.granted
        updates.start()
    }

    private func requestLocation(follow: Bool) {
        followAfterGrant = follow
        location?.request()
    }
}

private extension View {
    /// The rounded sheet the place and the routes sit on.
    func sheetBackground() -> some View {
        frame(maxWidth: .infinity)
            .background(
                UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24)
                    .fill(WaylineColors.surface)
                    .shadow(color: .black.opacity(0.18), radius: 8)
                    .ignoresSafeArea(edges: .bottom)
            )
    }
}

/// Whether the person's clock shows 24-hour times.
private func uses24HourClock() -> Bool {
    let format = DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current) ?? ""
    return !format.contains("a")
}

/// The area that holds these places, with a little room round a single one.
private func placesBounds(_ places: [Place]) -> Bounds? {
    guard !places.isEmpty else { return nil }
    let pad = 0.005
    return Bounds(
        west: places.map(\.point.lon).min()! - pad,
        south: places.map(\.point.lat).min()! - pad,
        east: places.map(\.point.lon).max()! + pad,
        north: places.map(\.point.lat).max()! + pad
    )
}
