package io.github.bishop_v.wayline.ui

import android.content.Intent
import android.text.format.DateFormat
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.LocationSearching
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import io.github.bishop_v.wayline.core.Place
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

    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        locationGranted = result.values.any { it }
        if (!locationGranted) followAfterGrant = false
    }
    fun requestLocation(follow: Boolean) {
        followAfterGrant = follow
        permissions.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION))
    }

    LocationUpdates(locationGranted) { point -> vm.onLocation(point) }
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

    val directions = vm.directions
    val selected = vm.selected
    BackHandler(enabled = vm.offlineScreenOpen || vm.searchOpen || directions != null || selected != null) {
        when {
            vm.offlineScreenOpen -> vm.closeOfflineAreas()
            vm.searchOpen -> { focus.clearFocus(); vm.closeSearch() }
            directions != null -> vm.closeDirections()
            else -> vm.dismissPlace()
        }
    }

    Box(Modifier.fillMaxSize()) {
        val side = with(density) { 24.dp.roundToPx() }
        WaylineMap(
            region = vm.region,
            styleJson = vm.style(dark),
            selected = directions?.destination ?: selected,
            journeys = directions?.journeys.orEmpty(),
            selectedJourney = directions?.selected ?: 0,
            locationGranted = locationGranted,
            myLocation = vm.myLocation,
            insets = MapInsets(top = topHeight + side, bottom = sheetHeight + side, side = side),
            offlineBounds = vm.offlineAreas.map { it.bounds },
            onReady = { map ->
                controller = map
                vm.cameraCenter = { map.center }
            },
            onLongPress = { point -> if (directions == null) { focus.clearFocus(); vm.dropPin(point) } },
            onLabelTap = { place -> if (directions == null) { focus.clearFocus(); vm.selectMapPlace(place) } },
            modifier = Modifier.fillMaxSize(),
        )

        if (vm.searchOpen) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
                SearchResults(
                    results = vm.results,
                    searching = vm.searching,
                    error = vm.searchError,
                    offerMyLocation = vm.searchTarget == SearchTarget.ORIGIN,
                    onChoose = { place -> focus.clearFocus(); vm.choose(place) },
                    onChooseMyLocation = {
                        focus.clearFocus()
                        vm.chooseMyLocationAsOrigin()
                        if (!locationGranted) requestLocation(follow = false)
                    },
                    modifier = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars).padding(top = 68.dp),
                )
            }
        }

        // Top: the search bar, or the trip planner.
        Box(
            Modifier.fillMaxWidth().align(Alignment.TopCenter).onSizeChanged { topHeight = it.height },
        ) {
            if (directions != null && !vm.searchOpen) {
                DirectionsPanel(
                    directions = directions,
                    onBack = vm::closeDirections,
                    onChooseOrigin = { vm.openSearch(SearchTarget.ORIGIN) },
                    onMode = vm::setMode,
                    modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars),
                )
            } else {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .windowInsetsPadding(WindowInsets.statusBars)
                        .padding(top = 8.dp),
                ) {
                    SearchBar(
                        query = vm.query,
                        open = vm.searchOpen,
                        placeholder = if (vm.searchTarget == SearchTarget.ORIGIN) "Choose a starting point" else "Search Wayline",
                        onQueryChange = vm::updateQuery,
                        onOpen = { vm.openSearch() },
                        onBack = { focus.clearFocus(); vm.closeSearch() },
                        onClear = vm::clearSearch,
                        onSubmit = { vm.results.firstOrNull()?.let { focus.clearFocus(); vm.choose(it) } },
                        onOpenOfflineAreas = if (vm.searchTarget == SearchTarget.PLACE) {
                            { focus.clearFocus(); vm.openOfflineAreas(controller?.visibleBounds) }
                        } else {
                            null
                        },
                        modifier = Modifier.padding(horizontal = 12.dp),
                    )
                    if (!vm.searchOpen) {
                        Spacer(Modifier.height(6.dp))
                        CategoryChips(
                            activeCategoryId = vm.activeCategoryId,
                            onSelect = { category ->
                                focus.clearFocus()
                                vm.selectCategory(category)
                            },
                        )
                    } else {
                        Spacer(Modifier.height(8.dp))
                    }
                }
            }
        }

        // Bottom: the place or the routes, with the location button and map credit just above.
        if (!vm.searchOpen) {
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth()) {
                Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
                    Text(
                        "© OpenStreetMap",
                        style = MaterialTheme.typography.labelSmall,
                        textDecoration = TextDecoration.Underline,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.align(Alignment.BottomStart)
                            .padding(bottom = 4.dp)
                            .clickable { uriHandler.openUri("https://www.openstreetmap.org/copyright") },
                    )
                    SmallFloatingActionButton(
                        onClick = {
                            if (locationGranted) controller?.followLocation() else requestLocation(follow = true)
                        },
                        modifier = Modifier.align(Alignment.BottomEnd),
                        containerColor = MaterialTheme.colorScheme.surface,
                        contentColor = MaterialTheme.colorScheme.primary,
                    ) {
                        Icon(
                            if (vm.myLocation != null) Icons.Filled.MyLocation else Icons.Filled.LocationSearching,
                            contentDescription = "Show my location",
                        )
                    }
                }
                val sheetShape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)
                when {
                    directions != null -> Surface(
                        shape = sheetShape, shadowElevation = 8.dp, color = MaterialTheme.colorScheme.surface,
                        modifier = Modifier.fillMaxWidth().onSizeChanged { sheetHeight = it.height },
                    ) {
                        RouteList(
                            directions = directions,
                            region = vm.region,
                            onSelect = vm::selectJourney,
                            onRetry = vm::retryDirections,
                            onUseMyLocation = if (!locationGranted) ({ requestLocation(follow = false) }) else null,
                            modifier = Modifier.windowInsetsPadding(WindowInsets.navigationBars),
                        )
                    }
                    selected != null -> Surface(
                        shape = sheetShape, shadowElevation = 8.dp, color = MaterialTheme.colorScheme.surface,
                        modifier = Modifier.fillMaxWidth().onSizeChanged { sheetHeight = it.height },
                    ) {
                        Box(Modifier.windowInsetsPadding(WindowInsets.navigationBars)) {
                            PlaceSheet(
                                place = selected,
                                detailsLoading = vm.detailsLoading,
                                departures = vm.departures,
                                departuresLoading = vm.departuresLoading,
                                departuresError = vm.departuresError,
                                hourZone = vm.hourZoneFor(selected.point),
                                use24Hour = DateFormat.is24HourFormat(context),
                                onDirections = {
                                    if (!locationGranted) requestLocation(follow = false)
                                    vm.startDirections(selected)
                                },
                                onShare = { share(context, selected) },
                                onClose = vm::dismissPlace,
                            )
                        }
                    }
                    else -> {
                        LaunchedEffect(Unit) { sheetHeight = 0 }
                        Box(Modifier.windowInsetsPadding(WindowInsets.navigationBars))
                    }
                }
            }
        }

        SnackbarHost(
            snackbar,
            Modifier.align(Alignment.BottomCenter).windowInsetsPadding(WindowInsets.navigationBars).padding(bottom = 72.dp),
        )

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
                error = vm.offlineError,
                onBack = vm::closeOfflineAreas,
                onToggleMobileData = vm::updateAllowMobileData,
                onDownload = vm::startOfflineDownload,
                onCancelDownload = vm::cancelOfflineDownload,
                onOpenArea = { area ->
                    vm.openOfflineAreaOnMap(area) { bounds -> controller?.jumpTo(bounds) }
                },
                onRenameArea = vm::renameOfflineArea,
                onDeleteArea = vm::deleteOfflineArea,
            )
        }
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
