package io.github.bishop_v.wayline.ui

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.bishop_v.wayline.core.AirMap
import io.github.bishop_v.wayline.core.Bounds
import io.github.bishop_v.wayline.core.GuidanceState
import io.github.bishop_v.wayline.core.Journey
import io.github.bishop_v.wayline.core.LayerCatalog
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.MapLayerState
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.Region
import io.github.bishop_v.wayline.core.SelectedPinMotion
import io.github.bishop_v.wayline.core.TravelMode
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.location.LocationComponentActivationOptions
import org.maplibre.android.location.modes.CameraMode
import org.maplibre.android.location.modes.RenderMode
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.CircleLayer
import io.github.bishop_v.wayline.core.SavedListRules
import io.github.bishop_v.wayline.core.SavedPin
import org.maplibre.android.style.layers.LineLayer
import org.maplibre.android.style.layers.Property
import org.maplibre.android.style.layers.PropertyFactory
import org.maplibre.android.style.layers.PropertyValue
import org.maplibre.android.style.layers.SymbolLayer
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.geojson.Feature
import org.maplibre.geojson.FeatureCollection
import org.maplibre.geojson.LineString
import org.maplibre.geojson.Point

private const val ROUTE_SOURCE = "wayline-route"
private const val ARRIVAL_AREA_SOURCE = "wayline-arrival-areas"
private const val ARRIVAL_POINT_SOURCE = "wayline-arrival-points"
private const val RESULTS_SOURCE = "wayline-results"
private const val RESULTS_LAYER = "wayline-results"
private const val SAVED_SOURCE = "wayline-saved"
private const val SAVED_LAYER = "wayline-saved"
private const val PIN_SOURCE = "wayline-pin"
private const val PIN_IMAGE = "wayline-pin"
private const val PIN_LAYER = "wayline-pin"
// Places and the map's own names: neighbourhoods, cities, provinces, states and countries can all be tapped.
private val TAPPABLE_LABELS = arrayOf("pois", "places_subplace", "places_locality", "places_region", "places_country")
// These are only ever a name on the map, never a pin, even when selected.
private val NAME_ONLY_KINDS = setOf(
    "country", "region", "state", "province", "locality", "city", "town", "village", "hamlet",
    "suburb", "neighbourhood", "quarter", "macrohood", "aboriginal_lands",
)
// Images that the map style's traffic light and parking layers name (src/map-details.ts).
private const val TRAFFIC_SIGNAL_IMAGE = "wayline-traffic-signal"
private const val PARKING_HATCH_IMAGE = "wayline-parking-hatch"
private const val RESTROOM_IMAGE = "wayline-restroom"

/** What the rest of the app needs to ask the map. */
class MapController internal constructor(private val map: MapLibreMap, private val view: MapView) {
    val center: LonLat
        get() = map.cameraPosition.target?.let { LonLat(it.longitude, it.latitude) } ?: LonLat(0.0, 0.0)

    val zoom: Double
        get() = map.cameraPosition.zoom

    /** The map view's size in dp. */
    val size: Pair<Double, Double>
        get() {
            val density = view.resources.displayMetrics.density.toDouble()
            return view.width / density to view.height / density
        }

    val visibleBounds: Bounds
        get() {
            val box = map.projection.visibleRegion.latLngBounds
            return Bounds(
                west = box.longitudeWest,
                south = box.latitudeSouth,
                east = box.longitudeEast,
                north = box.latitudeNorth,
            )
        }

    fun jumpTo(bounds: Bounds) {
        map.easeCamera(CameraUpdateFactory.newLatLngBounds(bounds.toLatLngBounds(), 48), 500)
    }

    /** Converts a normalized [0..1] screen rectangle into geographic bounds using the map projection. */
    fun boundsForNormalizedRect(left: Double, top: Double, right: Double, bottom: Double): Bounds {
        val w = view.width.toFloat().takeIf { it > 0f } ?: return visibleBounds
        val h = view.height.toFloat().takeIf { it > 0f } ?: return visibleBounds
        val nw = map.projection.fromScreenLocation(android.graphics.PointF((left * w).toFloat(), (top * h).toFloat()))
        val se = map.projection.fromScreenLocation(android.graphics.PointF((right * w).toFloat(), (bottom * h).toFloat()))
        return Bounds(
            west = nw.longitude.coerceIn(-180.0, 180.0),
            south = minOf(nw.latitude, se.latitude).coerceIn(-85.0, 85.0),
            east = se.longitude.coerceIn(-180.0, 180.0),
            north = maxOf(nw.latitude, se.latitude).coerceIn(-85.0, 85.0),
        )
    }

    fun followLocation() {
        runCatching {
            val component = map.locationComponent
            if (component.isLocationComponentActivated) {
                // From far away, go straight there first, so tracking doesn't rush across the map.
                component.lastKnownLocation?.let {
                    moveToLocation(map, maxOf(view.width, view.height).toDouble(), LonLat(it.longitude, it.latitude), 15.0)
                }
                component.cameraMode = CameraMode.TRACKING
                component.zoomWhileTracking(15.0)
            }
        }
    }
}

/** Space the map should keep clear when it frames a place or a route, in pixels. */
data class MapInsets(val top: Int, val bottom: Int, val side: Int)

@Composable
fun WaylineMap(
    region: Region,
    styleJson: String?,
    selected: Place?,
    searchResults: List<Place> = emptyList(),
    /** Places on lists shown on the map, in their list's colour. */
    savedPins: List<SavedPin> = emptyList(),
    journeys: List<Journey>,
    selectedJourney: Int,
    guidance: GuidanceState? = null,
    locationGranted: Boolean,
    myLocation: LonLat?,
    insets: MapInsets,
    offlineBounds: List<Bounds> = emptyList(),
    onReady: (MapController) -> Unit,
    onLongPress: (LonLat) -> Unit,
    onLabelTap: (Place) -> Unit,
    onCameraIdle: (LonLat) -> Unit = {},
    /** A point to show up close, such as a step picked in the step list. */
    focus: LonLat? = null,
    onRouteTap: (Int) -> Unit = {},
    onGuidanceMapPan: () -> Unit = {},
    catalog: LayerCatalog,
    layers: MapLayerState,
    air: AirMap,
    /** A street photo's id. */
    onStreetPhoto: (String) -> Unit,
    onMapLoadFailed: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val mapView = remember { MapView(context).apply { onCreate(null) } }
    var map by remember { mutableStateOf<MapLibreMap?>(null) }
    var style by remember { mutableStateOf<Style?>(null) }
    // Once the person pans or zooms, the map no longer moves to them on its own.
    var userMoved by remember { mutableStateOf(false) }
    var centeredOnLocation by remember { mutableStateOf(false) }
    var locationActive by remember { mutableStateOf(false) }
    val longPress by rememberUpdatedState(onLongPress)
    val labelTap by rememberUpdatedState(onLabelTap)
    val ready by rememberUpdatedState(onReady)
    val cameraIdle by rememberUpdatedState(onCameraIdle)
    val routeTap by rememberUpdatedState(onRouteTap)
    val guidanceMapPan by rememberUpdatedState(onGuidanceMapPan)
    val guidanceActive by rememberUpdatedState(guidance != null)
    val streetPhoto by rememberUpdatedState(onStreetPhoto)
    val mapLoadFailed by rememberUpdatedState(onMapLoadFailed)

    DisposableEffect(lifecycle, mapView) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> mapView.onStart()
                Lifecycle.Event.ON_RESUME -> mapView.onResume()
                Lifecycle.Event.ON_PAUSE -> mapView.onPause()
                Lifecycle.Event.ON_STOP -> mapView.onStop()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            mapView.onDestroy()
        }
    }

    LaunchedEffect(mapView) {
        mapView.addOnDidFailLoadingMapListener {
            mapLoadFailed()
        }
        mapView.getMapAsync { loaded ->
            val bounds = effectiveBounds(region.mapBounds, offlineBounds)
            loaded.setLatLngBoundsForCameraTarget(bounds.toLatLngBounds())
            loaded.setMinZoomPreference(region.config.minZoom)
            // Open where the person is, or where they left the map, as Google Maps does, not on a default view
            // that then rushes in once the location arrives.
            loaded.cameraPosition = startCamera(context, region, locationGranted)
            loaded.addOnCameraIdleListener {
                saveView(context, loaded.cameraPosition)
                loaded.cameraPosition.target?.let { target ->
                    cameraIdle(LonLat(target.longitude, target.latitude))
                }
            }
            loaded.addOnCameraMoveStartedListener { reason ->
                if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) {
                    userMoved = true
                    if (guidanceActive) guidanceMapPan()
                }
            }
            loaded.uiSettings.isLogoEnabled = false
            loaded.uiSettings.isAttributionEnabled = false
            loaded.uiSettings.isCompassEnabled = true
            loaded.addOnMapLongClickListener { point ->
                longPress(LonLat(point.longitude, point.latitude))
                true
            }
            loaded.addOnMapClickListener { point ->
                val screen = loaded.projection.toScreenLocation(point)
                val slop = 12 * context.resources.displayMetrics.density
                val hitRect = RectF(screen.x - slop, screen.y - slop, screen.x + slop, screen.y + slop)
                val route = loaded.queryRenderedFeatures(hitRect, "wayline-route-other").firstOrNull()
                    ?.getNumberProperty("journey")?.toInt()
                if (route != null) {
                    routeTap(route)
                    return@addOnMapClickListener true
                }
                val photo = loaded.queryRenderedFeatures(hitRect, LayerCatalog.PHOTO_POINTS).firstOrNull()
                if (photo?.hasProperty("id") == true) {
                    streetPhoto(photo.getStringProperty("id"))
                    return@addOnMapClickListener true
                }
                if (loaded.queryRenderedFeatures(hitRect, LayerCatalog.PHOTO_LINES).isNotEmpty()) {
                    // A line of photos seen from further out: go closer, where each one can be picked.
                    loaded.animateCamera(CameraUpdateFactory.newLatLngZoom(point, maxOf(loaded.cameraPosition.zoom + 2, 16.0)))
                    return@addOnMapClickListener true
                }
                val hit = loaded.queryRenderedFeatures(hitRect, RESULTS_LAYER, SAVED_LAYER, *TAPPABLE_LABELS)
                    .firstNotNullOfOrNull { it.toPlace() }
                if (hit != null) labelTap(hit)
                hit != null
            }
            map = loaded
            ready(MapController(loaded, mapView))
        }
    }

    LaunchedEffect(map, offlineBounds) {
        val loaded = map ?: return@LaunchedEffect
        val bounds = effectiveBounds(region.mapBounds, offlineBounds)
        loaded.setLatLngBoundsForCameraTarget(bounds.toLatLngBounds())
    }

    LaunchedEffect(map, styleJson) {
        val loaded = map ?: return@LaunchedEffect
        val json = styleJson ?: return@LaunchedEffect
        style = null
        loaded.setStyle(Style.Builder().fromJson(json)) { loadedStyle ->
            addWaylineLayers(context, loadedStyle)
            style = loadedStyle
        }
    }

    val namePaint = remember(style) { mutableMapOf<String, Array<PropertyValue<*>>>() }
    LaunchedEffect(style, layers) {
        style?.let { showLayers(it, catalog, layers, namePaint) }
    }

    LaunchedEffect(style, air) {
        val source = style?.getSourceAs<GeoJsonSource>(LayerCatalog.AIR_SOURCE) ?: return@LaunchedEffect
        val features = air.readings.map { reading ->
            Feature.fromGeometry(reading.point.toGeoPoint()).apply {
                addNumberProperty("aqi", reading.aqi)
                addStringProperty("color", reading.color)
                addNumberProperty("radius", air.radius)
            }
        }
        source.setGeoJson(FeatureCollection.fromFeatures(features))
    }

    LaunchedEffect(style, locationGranted) {
        val loadedStyle = style ?: return@LaunchedEffect
        val loaded = map ?: return@LaunchedEffect
        if (locationGranted && !locationActive) {
            enableLocation(context, loaded, loadedStyle)
            locationActive = true
        }
    }

    // The red pin grows out of the place when it is picked and shrinks back into it when it is let go, as on the web
    // map and in Google Maps. With the system's animations turned off it simply appears and goes.
    val shownPin = remember { ShownPin() }
    LaunchedEffect(style, selected) {
        val loadedStyle = style ?: return@LaunchedEffect
        val source = loadedStyle.getSourceAs<GeoJsonSource>(PIN_SOURCE) ?: return@LaunchedEffect
        val layer = loadedStyle.getLayerAs<SymbolLayer>(PIN_LAYER) ?: return@LaunchedEffect
        val next = selected?.takeIf { it.kind !in NAME_ONLY_KINDS }?.point
        // A new style (such as a theme change) redraws the pin as it was, without playing anything.
        val sameStyle = shownPin.style === loadedStyle
        shownPin.style = loadedStyle
        val animate = sameStyle && ValueAnimator.areAnimatorsEnabled()
        if (animate && next == shownPin.point) {
            layer.setProperties(PropertyFactory.iconSize(1f), PropertyFactory.iconOpacity(1f))
            return@LaunchedEffect
        }
        if (animate && shownPin.point != null) {
            animatePin(SelectedPinMotion.SHRINK_MS) { fraction ->
                val size = SelectedPinMotion.shrinkScale(fraction)
                layer.setProperties(PropertyFactory.iconSize(size), PropertyFactory.iconOpacity(size))
            }
        }
        if (animate && next != null) layer.setProperties(PropertyFactory.iconSize(0f), PropertyFactory.iconOpacity(0f))
        source.setGeoJson(FeatureCollection.fromFeatures(listOfNotNull(next?.let { Feature.fromGeometry(it.toGeoPoint()) })))
        shownPin.point = next
        if (animate && next != null) {
            animatePin(SelectedPinMotion.GROW_MS) { fraction ->
                layer.setProperties(
                    PropertyFactory.iconSize(SelectedPinMotion.growScale(fraction)),
                    PropertyFactory.iconOpacity(SelectedPinMotion.growOpacity(fraction)),
                )
            }
        }
        layer.setProperties(PropertyFactory.iconSize(1f), PropertyFactory.iconOpacity(1f))
    }

    LaunchedEffect(style, savedPins, selected?.id) {
        val source = style?.getSourceAs<GeoJsonSource>(SAVED_SOURCE) ?: return@LaunchedEffect
        val features = savedPins
            .filter { it.place.id != selected?.id }
            .map { pin ->
                Feature.fromGeometry(pin.place.point.toGeoPoint()).apply {
                    addStringProperty("placeId", pin.place.id)
                    addStringProperty("name", pin.place.name)
                    addStringProperty("kind", pin.place.kind)
                    pin.place.osmId?.let { addStringProperty("osm", it) }
                    pin.place.address?.let { addStringProperty("address", it) }
                    pin.place.area?.let { addStringProperty("area", it) }
                    addStringProperty("color", pin.color)
                }
            }
        source.setGeoJson(FeatureCollection.fromFeatures(features))
    }

    LaunchedEffect(style, searchResults, selected?.id) {
        val source = style?.getSourceAs<GeoJsonSource>(RESULTS_SOURCE) ?: return@LaunchedEffect
        val features = searchResults
            .filter { it.id != selected?.id }
            .map { place ->
                Feature.fromGeometry(place.point.toGeoPoint()).apply {
                    addStringProperty("id", place.id)
                    addStringProperty("placeId", place.id)
                    addStringProperty("name", place.name)
                    addStringProperty("kind", place.kind)
                    place.osmId?.let { addStringProperty("osm", it) }
                    place.address?.let { addStringProperty("address", it) }
                    place.area?.let { addStringProperty("area", it) }
                }
            }
        source.setGeoJson(FeatureCollection.fromFeatures(features))
    }

    LaunchedEffect(style, journeys, selectedJourney, guidance?.trip) {
        val source = style?.getSourceAs<GeoJsonSource>(ROUTE_SOURCE) ?: return@LaunchedEffect
        val activeGuidance = guidance
        if (activeGuidance != null) {
            source.setGeoJson(guidanceRouteFeature(activeGuidance))
        } else {
            source.setGeoJson(routeFeatures(journeys, selectedJourney))
        }
    }

    LaunchedEffect(style, guidance?.arrival) {
        val loadedStyle = style ?: return@LaunchedEffect
        val areas = loadedStyle.getSourceAs<GeoJsonSource>(ARRIVAL_AREA_SOURCE)
        val points = loadedStyle.getSourceAs<GeoJsonSource>(ARRIVAL_POINT_SOURCE)
        val arrival = guidance?.arrival
        val (areaFeatures, pointFeatures) = arrivalFeatures(arrival)
        areas?.setGeoJson(areaFeatures)
        points?.setGeoJson(pointFeatures)
    }

    LaunchedEffect(map, focus) {
        val loaded = map ?: return@LaunchedEffect
        val point = focus ?: return@LaunchedEffect
        loaded.animateCamera(
            CameraUpdateFactory.newLatLngZoom(LatLng(point.lat, point.lon), maxOf(loaded.cameraPosition.zoom, 16.0)),
        )
    }

    LaunchedEffect(map, insets) {
        map?.uiSettings?.setCompassMargins(0, insets.top, insets.side, 0)
    }

    // When the first position arrives, move to it once: a short ease when close, straight there when far.
    LaunchedEffect(map, myLocation != null) {
        val loaded = map ?: return@LaunchedEffect
        val point = myLocation ?: return@LaunchedEffect
        if (centeredOnLocation || userMoved || selected != null || journeys.isNotEmpty() || guidance != null || !region.onMap(point)) return@LaunchedEffect
        centeredOnLocation = true
        moveToLocation(loaded, maxOf(mapView.width, mapView.height).toDouble(), point)
    }

    // Frame the selected place in the visible map area above the sheet, unless it is already cleanly in view.
    LaunchedEffect(map, selected?.id) {
        val loaded = map ?: return@LaunchedEffect
        val place = selected ?: return@LaunchedEffect
        if (journeys.isNotEmpty() || guidance != null) return@LaunchedEffect
        val viewW = mapView.width
        val viewH = mapView.height
        val effectiveBottom = maxOf(
            insets.bottom,
            (viewH * io.github.bishop_v.wayline.core.SheetDetent.HALF.fraction).toInt() + insets.side,
        )
        val zoom = loaded.cameraPosition.zoom
        if (viewW > 0 && viewH > 0 && zoom >= 13) {
            val screenPt = loaded.projection.toScreenLocation(place.point.toLatLng())
            val safeBottom = viewH - effectiveBottom
            if (screenPt.x >= insets.side && screenPt.x <= viewW - insets.side &&
                screenPt.y >= insets.top && screenPt.y <= safeBottom
            ) {
                return@LaunchedEffect
            }
        }
        val frameBounds = io.github.bishop_v.wayline.core.PlaceFrame.pinFrameBounds(place.point)
        runCatching {
            loaded.easeCamera(
                CameraUpdateFactory.newLatLngBounds(
                    frameBounds.toLatLngBounds(),
                    insets.side,
                    insets.top,
                    insets.side,
                    effectiveBottom,
                ),
                600,
            )
        }.onFailure {
            loaded.easeCamera(CameraUpdateFactory.newLatLngZoom(place.point.toLatLng(), maxOf(zoom, 15.0)), 600)
        }
    }

    // Frame the chosen route above the sheet when planning.
    LaunchedEffect(map, journeys, selectedJourney, insets, guidance == null) {
        if (guidance != null) return@LaunchedEffect
        val loaded = map ?: return@LaunchedEffect
        val bounds = journeys.getOrNull(selectedJourney)?.bounds ?: return@LaunchedEffect
        val padding = with(insets) { intArrayOf(side, top, side, bottom) }
        loaded.easeCamera(
            CameraUpdateFactory.newLatLngBounds(bounds.toLatLngBounds(), padding[0], padding[1], padding[2], padding[3]),
            600,
        )
    }

    // During active guidance: follow the direction of travel with tilt, or zoom out to show the whole route in overview mode.
    LaunchedEffect(
        map,
        myLocation,
        guidance?.progress?.snapped,
        guidance?.progress?.bearing,
        guidance?.overview,
        guidance?.recenterNeeded,
        guidance?.trip,
        focus,
        insets,
    ) {
        val loaded = map ?: return@LaunchedEffect
        val active = guidance ?: return@LaunchedEffect
        if (focus != null || active.recenterNeeded) return@LaunchedEffect
        if (active.overview) {
            val bounds = active.trip.bounds ?: return@LaunchedEffect
            val padding = with(insets) { intArrayOf(side, top, side, bottom) }
            loaded.easeCamera(
                CameraUpdateFactory.newLatLngBounds(bounds.toLatLngBounds(), padding[0], padding[1], padding[2], padding[3]),
                500,
            )
        } else {
            val cameraTarget = myLocation ?: active.progress.snapped
            val camera = CameraPosition.Builder()
                .target(cameraTarget.toLatLng())
                .zoom(17.0)
                .bearing(active.progress.bearing)
                .tilt(45.0)
                .build()
            loaded.easeCamera(CameraUpdateFactory.newCameraPosition(camera), 500)
        }
    }

    AndroidView(factory = { mapView }, modifier = modifier)
}

private fun LonLat.toLatLng() = LatLng(lat, lon)
private fun LonLat.toGeoPoint(): Point = Point.fromLngLat(lon, lat)
private fun Bounds.toLatLngBounds(): LatLngBounds =
    if (west == east || south == north) {
        LatLngBounds.from(north + 0.002, east + 0.002, south - 0.002, west - 0.002)
    } else {
        LatLngBounds.from(north, east, south, west)
    }

private fun effectiveBounds(base: Bounds, extras: List<Bounds>): Bounds {
    if (extras.isEmpty()) return base
    if (base.west > base.east || extras.any { it.west > it.east }) {
        return Bounds(west = -180.0, south = -85.0, east = 180.0, north = 85.0)
    }
    var west = base.west
    var south = base.south
    var east = base.east
    var north = base.north
    for (box in extras) {
        west = minOf(west, box.west)
        south = minOf(south, box.south)
        east = maxOf(east, box.east)
        north = maxOf(north, box.north)
    }
    return Bounds(
        west = west.coerceAtLeast(-180.0),
        south = south.coerceAtLeast(-85.0),
        east = east.coerceAtMost(180.0),
        north = north.coerceAtMost(85.0),
    )
}

private fun Feature.toPlace(): Place? {
    // A saved place or a search result keeps its own id and details, so it opens as it was found.
    if (hasProperty("placeId")) {
        val point = geometry() as? Point ?: return null
        return Place(
            id = getStringProperty("placeId"),
            name = getStringProperty("name"),
            point = LonLat(point.longitude(), point.latitude()),
            kind = getStringProperty("kind"),
            osmId = if (hasProperty("osm")) getStringProperty("osm") else null,
            address = if (hasProperty("address")) getStringProperty("address") else null,
            area = if (hasProperty("area")) getStringProperty("area") else null,
        )
    }
    val name = (if (hasProperty("name:en")) getStringProperty("name:en") else null)
        ?: (if (hasProperty("name")) getStringProperty("name") else null)
        ?: return null
    val point = geometry() as? Point ?: return null
    val kind = if (hasProperty("kind")) getStringProperty("kind") else "place"
    return Place(
        id = "map:" + (id() ?: "$name:${point.longitude()}:${point.latitude()}"),
        name = name,
        point = LonLat(point.longitude(), point.latitude()),
        kind = kind,
    )
}

private fun routeColor(mode: String, routeColor: String?): Int {
    val hex = routeColor?.trim()?.removePrefix("#")
    if (hex != null && hex.length == 6 && hex.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) {
        return (0xFF000000 or hex.toLong(16)).toInt()
    }
    return when (mode) {
        "WALK" -> WaylineColors.walk
        "BIKE", "BIKE_RENTAL" -> WaylineColors.bike
        "CAR", "CAR_PARKING" -> WaylineColors.car
        else -> WaylineColors.transit
    }.toArgb()
}

private fun colorHex(color: Int) = String.format("#%06X", 0xFFFFFF and color)

/** Every leg of every journey; the chosen one is marked so it draws on top in colour. */
private fun routeFeatures(journeys: List<Journey>, selected: Int): FeatureCollection {
    val features = journeys.withIndex().sortedBy { it.index == selected }.flatMap { (index, journey) ->
        journey.legs.mapNotNull { leg ->
            val line = runCatching { leg.line }.getOrNull()?.takeIf { it.size >= 2 } ?: return@mapNotNull null
            Feature.fromGeometry(LineString.fromLngLats(line.map { it.toGeoPoint() })).apply {
                addBooleanProperty("selected", index == selected)
                addNumberProperty("journey", index)
                addStringProperty("color", colorHex(routeColor(leg.mode, leg.routeColor)))
            }
        }
    }
    return FeatureCollection.fromFeatures(features)
}

private fun guidanceRouteFeature(guidance: GuidanceState): FeatureCollection {
    val line = guidance.trip.points
    if (line.size < 2) return FeatureCollection.fromFeatures(emptyList())
    val modeKey = when (guidance.mode) {
        TravelMode.WALK -> "WALK"
        TravelMode.BIKE -> "BIKE"
        TravelMode.CAR -> "CAR"
        TravelMode.TRANSIT -> "TRANSIT"
    }
    val feature = Feature.fromGeometry(LineString.fromLngLats(line.map { it.toGeoPoint() })).apply {
        addBooleanProperty("selected", true)
        addStringProperty("color", colorHex(routeColor(modeKey, null)))
    }
    return FeatureCollection.fromFeature(feature)
}

/** The selected pin as last drawn, so a new selection knows what to shrink away first. */
private class ShownPin {
    var style: Style? = null
    var point: LonLat? = null
}

/** Calls [frame] once a frame with how far through [durationMs] it is, ending on 1. */
private suspend fun animatePin(durationMs: Long, frame: (Float) -> Unit) {
    val start = withFrameNanos { it }
    var fraction = 0f
    while (fraction < 1f) {
        frame(fraction)
        fraction = ((withFrameNanos { it } - start) / 1_000_000f / durationMs).coerceAtMost(1f)
    }
    frame(1f)
}

/**
 * Shows what the layers sheet has on. Names turn white with a dark edge over satellite pictures, as on the web, and
 * [namePaint] keeps the paint they had.
 */
private fun showLayers(style: Style, catalog: LayerCatalog, state: MapLayerState, namePaint: MutableMap<String, Array<PropertyValue<*>>>) {
    for ((id, visible) in catalog.visibility(state)) {
        style.getLayer(id)?.setProperties(PropertyFactory.visibility(if (visible) Property.VISIBLE else Property.NONE))
    }
    val satellite = state.type == LayerCatalog.SATELLITE
    if (!satellite && namePaint.isEmpty()) return
    for (id in catalog.names) {
        val layer = style.getLayerAs<SymbolLayer>(id) ?: continue
        val original = namePaint.getOrPut(id) { layer.namePaint() }
        if (satellite) {
            layer.setProperties(
                PropertyFactory.textColor("#FFFFFF"), PropertyFactory.textHaloColor("rgba(0, 0, 0, 0.8)"), PropertyFactory.textHaloWidth(1.4f),
            )
        } else {
            layer.setProperties(*original)
        }
    }
}

private fun SymbolLayer.namePaint(): Array<PropertyValue<*>> {
    val color = textColor
    val halo = textHaloColor
    val width = textHaloWidth
    return arrayOf(
        if (color.isExpression) PropertyFactory.textColor(color.expression) else PropertyFactory.textColor(color.value ?: "#000000"),
        if (halo.isExpression) PropertyFactory.textHaloColor(halo.expression) else PropertyFactory.textHaloColor(halo.value ?: "rgba(0, 0, 0, 0)"),
        if (width.isExpression) PropertyFactory.textHaloWidth(width.expression) else PropertyFactory.textHaloWidth(width.value ?: 0f),
    )
}

private fun firstLabelLayer(style: Style) = style.layers.firstOrNull { it is SymbolLayer }?.id

private fun addWaylineLayers(context: Context, style: Style) {
    hideStopNames(style)
    style.addImage(PIN_IMAGE, selectedPinBitmap(context))
    val dark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    style.addImage(TRAFFIC_SIGNAL_IMAGE, trafficSignalBitmap(context, dark))
    style.addImage(PARKING_HATCH_IMAGE, parkingHatchBitmap(context, dark))
    style.addImage(RESTROOM_IMAGE, restroomBitmap(context, dark))
    style.addSource(GeoJsonSource(ROUTE_SOURCE))
    style.addSource(GeoJsonSource(ARRIVAL_AREA_SOURCE))
    style.addSource(GeoJsonSource(ARRIVAL_POINT_SOURCE))
    style.addSource(GeoJsonSource(SAVED_SOURCE))
    style.addSource(GeoJsonSource(RESULTS_SOURCE))
    style.addSource(GeoJsonSource(PIN_SOURCE))
    val selected = Expression.eq(Expression.get("selected"), Expression.literal(true))
    val other = Expression.eq(Expression.get("selected"), Expression.literal(false))
    val routeLayers = listOf(
        LineLayer("wayline-route-other", ROUTE_SOURCE).withFilter(other).withProperties(
            PropertyFactory.lineColor("#78849D"), PropertyFactory.lineWidth(6f), PropertyFactory.lineOpacity(0.8f),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ),
        LineLayer("wayline-route-casing", ROUTE_SOURCE).withFilter(selected).withProperties(
            PropertyFactory.lineColor("#FFFFFF"), PropertyFactory.lineWidth(9f), PropertyFactory.lineOpacity(0.92f),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ),
        LineLayer("wayline-route", ROUTE_SOURCE).withFilter(selected).withProperties(
            PropertyFactory.lineColor(Expression.get("color")), PropertyFactory.lineWidth(5f),
            PropertyFactory.lineCap(Property.LINE_CAP_ROUND), PropertyFactory.lineJoin(Property.LINE_JOIN_ROUND),
        ),
    )
    val arrivalBuilding = Expression.eq(Expression.get("kind"), Expression.literal("building"))
    val arrivalParking = Expression.eq(Expression.get("kind"), Expression.literal("parking"))
    val arrivalMain = Expression.eq(Expression.get("kind"), Expression.literal("entrance-main"))
    val arrivalSecondary = Expression.eq(Expression.get("kind"), Expression.literal("entrance-secondary"))
    val arrivalLayers = listOf(
        org.maplibre.android.style.layers.FillLayer("wayline-arrival-building-fill", ARRIVAL_AREA_SOURCE).withFilter(arrivalBuilding).withProperties(
            PropertyFactory.fillColor("#0F766E"), PropertyFactory.fillOpacity(0.22f),
        ),
        LineLayer("wayline-arrival-building-line", ARRIVAL_AREA_SOURCE).withFilter(arrivalBuilding).withProperties(
            PropertyFactory.lineColor("#0F766E"), PropertyFactory.lineWidth(2.5f),
        ),
        org.maplibre.android.style.layers.FillLayer("wayline-arrival-parking-fill", ARRIVAL_AREA_SOURCE).withFilter(arrivalParking).withProperties(
            PropertyFactory.fillColor("#2563EB"), PropertyFactory.fillOpacity(0.18f),
        ),
        LineLayer("wayline-arrival-parking-line", ARRIVAL_AREA_SOURCE).withFilter(arrivalParking).withProperties(
            PropertyFactory.lineColor("#2563EB"), PropertyFactory.lineWidth(2f),
        ),
        CircleLayer("wayline-arrival-parking-point", ARRIVAL_POINT_SOURCE).withFilter(arrivalParking).withProperties(
            PropertyFactory.circleRadius(6f), PropertyFactory.circleColor("#2563EB"),
            PropertyFactory.circleStrokeColor("#FFFFFF"), PropertyFactory.circleStrokeWidth(2f),
        ),
        CircleLayer("wayline-arrival-entrance-secondary", ARRIVAL_POINT_SOURCE).withFilter(arrivalSecondary).withProperties(
            PropertyFactory.circleRadius(5.5f), PropertyFactory.circleColor("#0F766E"),
            PropertyFactory.circleStrokeColor("#FFFFFF"), PropertyFactory.circleStrokeWidth(2f),
        ),
        CircleLayer("wayline-arrival-entrance-main", ARRIVAL_POINT_SOURCE).withFilter(arrivalMain).withProperties(
            PropertyFactory.circleRadius(8f), PropertyFactory.circleColor("#0D9488"),
            PropertyFactory.circleStrokeColor("#FFFFFF"), PropertyFactory.circleStrokeWidth(2.5f),
        ),
    )
    // Routes and arrival highlights draw under map labels so street names never overlap.
    val below = firstLabelLayer(style)
    for (layer in arrivalLayers + routeLayers) if (below != null) style.addLayerBelow(layer, below) else style.addLayer(layer)
    // Saved places show in their list's colour from the zoom where other place pins start, as on the web map, and
    // below search results.
    style.addLayer(
        CircleLayer(SAVED_LAYER, SAVED_SOURCE).withProperties(
            PropertyFactory.circleRadius(7f),
            PropertyFactory.circleColor(Expression.get("color")),
            PropertyFactory.circleStrokeColor("#FFFFFF"),
            PropertyFactory.circleStrokeWidth(2f),
        ).apply { minZoom = SavedListRules.PIN_MIN_ZOOM.toFloat() },
    )
    // Search result pins draw above routes and below the selected place pin.
    style.addLayer(
        CircleLayer(RESULTS_LAYER, RESULTS_SOURCE).withProperties(
            PropertyFactory.circleRadius(7f),
            PropertyFactory.circleColor("#D93025"),
            PropertyFactory.circleStrokeColor("#FFFFFF"),
            PropertyFactory.circleStrokeWidth(2f),
        ),
    )
    // The pin always shows, and map labels under it are hidden rather than drawn beneath it, as on the web map.
    style.addLayer(
        SymbolLayer(PIN_LAYER, PIN_SOURCE).withProperties(
            PropertyFactory.iconImage(PIN_IMAGE),
            PropertyFactory.iconAnchor(Property.ICON_ANCHOR_BOTTOM),
            PropertyFactory.iconAllowOverlap(true),
            PropertyFactory.iconIgnorePlacement(false),
        ),
    )
}

private fun arrivalFeatures(
    arrival: io.github.bishop_v.wayline.core.ArrivalGuidance?,
): Pair<FeatureCollection, FeatureCollection> {
    if (arrival == null) {
        return FeatureCollection.fromFeatures(emptyList()) to FeatureCollection.fromFeatures(emptyList())
    }
    val areas = mutableListOf<Feature>()
    val points = mutableListOf<Feature>()
    arrival.building?.takeIf { it.size >= 4 }?.let { ring ->
        areas += Feature.fromGeometry(org.maplibre.geojson.Polygon.fromLngLats(listOf(ring.map { it.toGeoPoint() }))).apply {
            addStringProperty("kind", "building")
        }
    }
    for (entrance in arrival.entrances) {
        points += Feature.fromGeometry(entrance.point.toGeoPoint()).apply {
            addStringProperty(
                "kind",
                if (entrance.kind == io.github.bishop_v.wayline.core.ArrivalEntranceKind.MAIN) "entrance-main" else "entrance-secondary",
            )
        }
    }
    for (lot in arrival.parking) {
        lot.polygon?.takeIf { it.size >= 4 }?.let { ring ->
            areas += Feature.fromGeometry(org.maplibre.geojson.Polygon.fromLngLats(listOf(ring.map { it.toGeoPoint() }))).apply {
                addStringProperty("kind", "parking")
            }
        }
        points += Feature.fromGeometry(lot.point.toGeoPoint()).apply {
            addStringProperty("kind", "parking")
        }
    }
    return FeatureCollection.fromFeatures(areas) to FeatureCollection.fromFeatures(points)
}

/**
 * Bus stops show as icons alone, as on the web map where their names are off unless turned on in the Layers menu.
 * The app's layers sheet has no choice for them, so here they simply stay off.
 */
private fun hideStopNames(style: Style) {
    val layer = style.getLayerAs<SymbolLayer>("pois") ?: return
    val name = layer.textField.expression ?: return
    layer.setProperties(
        PropertyFactory.textField(
            Expression.switchCase(Expression.eq(Expression.get("kind"), Expression.literal("bus_stop")), Expression.literal(""), name),
        ),
    )
}

/**
 * The selected place's pin, as on the web map and in Google Maps: a red map pin with a dark red dot and no icon.
 * It is drawn in the web pins' 30 by 36 frame at their 26dp size, with the tip touching the place.
 */
private fun selectedPinBitmap(context: Context): Bitmap {
    val density = context.resources.displayMetrics.density
    val scale = 26 * density / 30f
    val bitmap = Bitmap.createBitmap((30 * scale).toInt(), (36 * scale).toInt(), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.scale(scale, scale)
    val path = Path().apply {
        moveTo(15f, 34.5f)
        cubicTo(14f, 30f, 4f, 21.6f, 4f, 12.5f)
        arcTo(RectF(4f, 1.5f, 26f, 23.5f), 180f, 180f, false)
        cubicTo(26f, 21.6f, 16f, 30f, 15f, 34.5f)
        close()
    }
    val shadow = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x33000000 }
    canvas.drawOval(RectF(11.4f, 33.4f, 18.6f, 35.8f), shadow)
    canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFEA4335.toInt(); style = Paint.Style.FILL })
    val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFFB31412.toInt()
        style = Paint.Style.STROKE
        strokeWidth = 1f
        strokeJoin = Paint.Join.ROUND
    }
    canvas.drawPath(path, edge)
    canvas.drawCircle(15f, 12.5f, 4f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFA50E0E.toInt() })
    return bitmap
}

/** A small traffic light, as on the web map: a dark housing with red, yellow and green lights and a light edge. */
private fun trafficSignalBitmap(context: Context, dark: Boolean): Bitmap {
    val density = context.resources.displayMetrics.density
    val width = 7f
    val height = 15f
    val bitmap = Bitmap.createBitmap((width * density).toInt(), (height * density).toInt(), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.scale(density, density)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = if (dark) 0xFFF1F3F4.toInt() else android.graphics.Color.WHITE
    canvas.drawRoundRect(RectF(0.25f, 0.25f, width - 0.25f, height - 0.25f), (width - 0.5f) / 2, (width - 0.5f) / 2, paint)
    paint.color = 0xFF3C4043.toInt()
    canvas.drawRoundRect(RectF(1.25f, 1.25f, width - 1.25f, height - 1.25f), (width - 2.5f) / 2, (width - 2.5f) / 2, paint)
    listOf(0xFFEA4335, 0xFFFBBC04, 0xFF34A853).forEachIndexed { index, color ->
        paint.color = color.toInt()
        canvas.drawCircle(width / 2, 4f + index * 3.5f, 1.3f, paint)
    }
    return bitmap
}

/** The round restroom sign, as on the web map: a woman and a man on the services colour, with a white edge. */
private fun restroomBitmap(context: Context, dark: Boolean): Bitmap {
    val density = context.resources.displayMetrics.density
    val size = 15f
    val middle = size / 2
    val bitmap = Bitmap.createBitmap((size * density).toInt(), (size * density).toInt(), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.scale(density, density)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = android.graphics.Color.WHITE
    canvas.drawCircle(middle, middle, middle, paint)
    paint.color = if (dark) 0xFF7D8A99.toInt() else 0xFF5F6B78.toInt()
    canvas.drawCircle(middle, middle, middle - 1f, paint)
    paint.color = android.graphics.Color.WHITE
    canvas.drawCircle(middle - 2.6f, 4.4f, 1.15f, paint)
    canvas.drawCircle(middle + 2.6f, 4.4f, 1.15f, paint)
    val dress = Path().apply {
        moveTo(middle - 3.6f, 6.3f)
        lineTo(middle - 1.6f, 6.3f)
        lineTo(middle - 0.9f, 10.2f)
        lineTo(middle - 4.3f, 10.2f)
        close()
    }
    canvas.drawPath(dress, paint)
    canvas.drawRoundRect(RectF(middle + 1.6f, 6.3f, middle + 3.6f, 11.1f), 0.6f, 0.6f, paint)
    return bitmap
}

/** One tile of the faint diagonal stripes on parking lots, as on the web map. */
private fun parkingHatchBitmap(context: Context, dark: Boolean): Bitmap {
    val density = context.resources.displayMetrics.density
    val size = 6f
    val bitmap = Bitmap.createBitmap((size * density).toInt(), (size * density).toInt(), Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.scale(density, density)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = if (dark) 0x09FFFFFF else 0xFFEFF1F4.toInt()
        style = Paint.Style.STROKE
        strokeWidth = 1.2f
        strokeCap = Paint.Cap.SQUARE
    }
    for (offset in listOf(-size, 0f, size)) canvas.drawLine(offset, size, offset + size, 0f, paint)
    return bitmap
}

@SuppressLint("MissingPermission") // Called only after the person grants location access.
private fun enableLocation(context: Context, map: MapLibreMap, style: Style) {
    val component = map.locationComponent
    if (!component.isLocationComponentActivated) {
        component.activateLocationComponent(
            LocationComponentActivationOptions.builder(context, style).useDefaultLocationEngine(true).build(),
        )
    }
    component.isLocationComponentEnabled = true
    component.renderMode = RenderMode.COMPASS
}
