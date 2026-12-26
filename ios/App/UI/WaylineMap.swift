import MapLibre
import SwiftUI
import UIKit
import WaylineCore

private let routeSource = "wayline-route"
private let arrivalAreaSource = "wayline-arrival-areas"
private let arrivalPointSource = "wayline-arrival-points"
private let resultsSource = "wayline-results"
private let resultsLayer = "wayline-results"
private let savedSource = "wayline-saved"
private let savedLayer = "wayline-saved"
private let pinSource = "wayline-pin"
private let pinImage = "wayline-pin"
private let pinLayer = "wayline-pin"
// Places and the map's own names: neighbourhoods, cities, provinces, states and countries can all be tapped.
private let tappableLabels: Set<String> = ["pois", "places_subplace", "places_locality", "places_region", "places_country"]
// These are only ever a name on the map, never a pin, even when selected.
private let nameOnlyKinds: Set<String> = [
    "country", "region", "state", "province", "locality", "city", "town", "village", "hamlet",
    "suburb", "neighbourhood", "quarter", "macrohood", "aboriginal_lands",
]
// Images that the map style's traffic light, parking and restroom layers name (src/map-details.ts).
private let trafficSignalImage = "wayline-traffic-signal"
private let parkingHatchImage = "wayline-parking-hatch"
private let restroomImage = "wayline-restroom"

/// What the rest of the app needs to ask the map.
@MainActor
final class MapController {
    fileprivate weak var view: MLNMapView?

    fileprivate init(view: MLNMapView) {
        self.view = view
    }

    var center: LonLat {
        guard let view else { return LonLat(0, 0) }
        return LonLat(view.centerCoordinate.longitude, view.centerCoordinate.latitude)
    }

    var zoom: Double {
        view?.zoomLevel ?? 13
    }

    var size: CGSize { view?.bounds.size ?? .zero }

    var visibleBounds: Bounds? {
        guard let view else { return nil }
        let box = view.visibleCoordinateBounds
        return Bounds(
            west: box.sw.longitude,
            south: box.sw.latitude,
            east: box.ne.longitude,
            north: box.ne.latitude
        )
    }

    func jumpTo(_ bounds: Bounds) {
        guard let view else { return }
        let camera = view.cameraThatFitsCoordinateBounds(
            coordinateBounds(bounds),
            edgePadding: UIEdgeInsets(top: 48, left: 48, bottom: 48, right: 48)
        )
        view.setCamera(camera, withDuration: 0.5, animationTimingFunction: CAMediaTimingFunction(name: .easeInEaseOut))
    }

    /// Converts a normalized [0..1] screen rectangle into geographic bounds using the map projection.
    func boundsForNormalizedRect(left: Double, top: Double, right: Double, bottom: Double) -> Bounds? {
        guard let view, view.bounds.width > 0, view.bounds.height > 0 else { return visibleBounds }
        let w = view.bounds.width
        let h = view.bounds.height
        let nw = view.convert(CGPoint(x: w * left, y: h * top), toCoordinateFrom: view)
        let se = view.convert(CGPoint(x: w * right, y: h * bottom), toCoordinateFrom: view)
        return Bounds(
            west: max(-180.0, min(180.0, nw.longitude)),
            south: max(-85.0, min(85.0, min(nw.latitude, se.latitude))),
            east: max(-180.0, min(180.0, se.longitude)),
            north: max(-85.0, min(85.0, max(nw.latitude, se.latitude)))
        )
    }

    func followLocation() {
        guard let view, view.showsUserLocation else { return }
        // From far away, go straight there first, so following doesn't rush across the map.
        if let location = view.userLocation?.location {
            moveToLocation(view, LonLat(location.coordinate.longitude, location.coordinate.latitude), zoom: 15)
        }
        view.setUserTrackingMode(.follow, animated: true, completionHandler: nil)
    }
}

/// Space the map should keep clear when it frames a place or a route, in points.
struct MapInsets: Equatable {
    var top: CGFloat
    var bottom: CGFloat
    var side: CGFloat

    var edgeInsets: UIEdgeInsets { UIEdgeInsets(top: top, left: side, bottom: bottom, right: side) }
}

/// The MapLibre map, as in the Android app's WaylineMap: the web style, the selected pin, routes and location.
struct WaylineMap: UIViewRepresentable {
    let region: Region
    let styleURL: URL?
    let selected: Place?
    var searchResults: [Place] = []
    /// Places on lists shown on the map, in their list's colour.
    var savedPins: [SavedPin] = []
    let journeys: [Journey]
    let selectedJourney: Int
    var guidance: GuidanceState? = nil
    let locationGranted: Bool
    let myLocation: LonLat?
    let insets: MapInsets
    var offlineBounds: [Bounds] = []
    let onReady: (MapController) -> Void
    let onLongPress: (LonLat) -> Void
    let onLabelTap: (Place) -> Void
    var onCameraIdle: (LonLat) -> Void = { _ in }
    /// A point to show up close, such as a step picked in the step list.
    var focus: LonLat? = nil
    var onRouteTap: (Int) -> Void = { _ in }
    var onGuidanceMapPan: () -> Void = {}
    let catalog: LayerCatalog
    let layers: MapLayerState
    let air: AirMap
    /// Called with a street photo's id.
    let onStreetPhoto: (String) -> Void
    var onMapLoadFailed: () -> Void = {}

    func makeCoordinator() -> Coordinator { Coordinator(region: region) }

    func makeUIView(context: Context) -> MLNMapView {
        let view = MLNMapView(frame: .zero)
        let coordinator = context.coordinator
        coordinator.map = self
        coordinator.setAllowedBounds(effectiveBounds(base: region.mapBounds, extras: offlineBounds))
        view.delegate = coordinator
        view.logoView.isHidden = true
        view.attributionButton.isHidden = true
        view.compassViewPosition = .topRight
        view.minimumZoomLevel = region.config.minZoom
        // Open where the person is, or where they left the map, not on a default view that then rushes in.
        let start = startView(region: region, locationGranted: locationGranted)
        view.setCenter(CLLocationCoordinate2D(latitude: start.center.lat, longitude: start.center.lon), zoomLevel: start.zoom, animated: false)

        let longPress = UILongPressGestureRecognizer(target: coordinator, action: #selector(Coordinator.longPressed(_:)))
        view.addGestureRecognizer(longPress)
        let tap = UITapGestureRecognizer(target: coordinator, action: #selector(Coordinator.tapped(_:)))
        for recognizer in view.gestureRecognizers ?? [] {
            if let other = recognizer as? UITapGestureRecognizer, other.numberOfTapsRequired == 2 { tap.require(toFail: other) }
        }
        view.addGestureRecognizer(tap)
        let controller = MapController(view: view)
        DispatchQueue.main.async { onReady(controller) }
        return view
    }

    func updateUIView(_ view: MLNMapView, context: Context) {
        context.coordinator.map = self
        context.coordinator.update(view)
    }

    @MainActor
    final class Coordinator: NSObject, MLNMapViewDelegate {
        nonisolated let region: Region
        nonisolated private let boundsLock = NSLock()
        nonisolated(unsafe) private var _allowedBounds: Bounds
        var map: WaylineMap?
        private var loadedStyleURL: URL?
        private var style: MLNStyle?
        // Once the person pans or zooms, the map no longer moves to them on its own.
        private var userMoved = false
        private var centeredOnLocation = false
        private var shownPin: LonLat?
        private var pinStyle: MLNStyle?
        private var pinAnimation: PinAnimation?
        private var framedPlaceId: String?
        private var shownFocus: LonLat?
        private var framedRoute: (journeys: [Journey], selected: Int, insets: MapInsets)?
        private var drawnRoute: (journeys: [Journey], selected: Int)?
        private var drawnResults: (places: [Place], selectedId: String?)?
        private var drawnSaved: (pins: [SavedPin], selectedId: String?)?
        private var drawnGuidanceTrip: NavTrip?
        private var drawnArrival: ArrivalGuidance?
        private var drawnLayers: MapLayerState?
        private var drawnAir: AirMap?
        private var namePaint: [String: NamePaint] = [:]
        private var lastGuidanceCamera: (snapped: LonLat, bearing: Double, overview: Bool, recenterNeeded: Bool, trip: NavTrip, insets: MapInsets)?

        init(region: Region) {
            self.region = region
            self._allowedBounds = region.mapBounds
        }

        nonisolated func setAllowedBounds(_ bounds: Bounds) {
            boundsLock.lock()
            _allowedBounds = bounds
            boundsLock.unlock()
        }

        nonisolated private func currentAllowedBounds() -> Bounds {
            boundsLock.lock()
            defer { boundsLock.unlock() }
            return _allowedBounds
        }

        func update(_ view: MLNMapView) {
            guard let map else { return }
            setAllowedBounds(effectiveBounds(base: region.mapBounds, extras: map.offlineBounds))
            if let url = map.styleURL, url != loadedStyleURL {
                loadedStyleURL = url
                style = nil
                view.styleURL = url
            }
            if map.locationGranted && !view.showsUserLocation { view.showsUserLocation = true }
            let margins = CGPoint(x: map.insets.side, y: map.insets.top)
            if view.compassViewMargins != margins { view.compassViewMargins = margins }
            guard let style else { return }
            updateLayers(style)
            updatePin(style)
            updateSaved(style)
            updateResults(style)
            updateRoutes(style)
            updateArrival(style)
            frame(view)
        }

        // MARK: Map events
        // MapLibre calls these on the main thread.

        nonisolated func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            MainActor.assumeIsolated {
                addWaylineLayers(style, dark: mapView.traitCollection.userInterfaceStyle == .dark)
                self.style = style
                drawnRoute = nil
                drawnResults = nil
                drawnSaved = nil
                drawnGuidanceTrip = nil
                drawnArrival = nil
                drawnLayers = nil
                drawnAir = nil
                namePaint = [:]
                update(mapView)
            }
        }

        nonisolated func mapViewDidFailLoadingMap(_ mapView: MLNMapView, withError error: Error) {
            MainActor.assumeIsolated {
                map?.onMapLoadFailed()
            }
        }

        nonisolated func mapView(_ mapView: MLNMapView, regionWillChangeWith reason: MLNCameraChangeReason, animated: Bool) {
            let gestures: MLNCameraChangeReason = [.gesturePan, .gesturePinch, .gestureRotate, .gestureZoomIn, .gestureZoomOut, .gestureOneFingerZoom, .gestureTilt]
            guard !reason.intersection(gestures).isEmpty else { return }
            MainActor.assumeIsolated {
                userMoved = true
                if map?.guidance != nil { map?.onGuidanceMapPan() }
            }
        }

        nonisolated func mapView(_ mapView: MLNMapView, regionDidChangeAnimated animated: Bool) {
            MainActor.assumeIsolated {
                let center = LonLat(mapView.centerCoordinate.longitude, mapView.centerCoordinate.latitude)
                saveView(center: center, zoom: mapView.zoomLevel)
                map?.onCameraIdle(center)
            }
        }

        /// Keeps the map's centre over the region or downloaded offline areas, as the web and Android maps do.
        nonisolated func mapView(_ mapView: MLNMapView, shouldChangeFrom oldCamera: MLNMapCamera, to newCamera: MLNMapCamera) -> Bool {
            let center = newCamera.centerCoordinate
            return currentAllowedBounds().contains(LonLat(center.longitude, center.latitude))
        }

        nonisolated func mapView(_ mapView: MLNMapView, didUpdate userLocation: MLNUserLocation?) {
            guard let location = userLocation?.location else { return }
            let point = LonLat(location.coordinate.longitude, location.coordinate.latitude)
            MainActor.assumeIsolated {
                // When the first position arrives, move to it once: a short ease when close, straight there when far.
                guard let map, !centeredOnLocation, !userMoved, map.selected == nil, map.journeys.isEmpty, map.guidance == nil,
                      region.onMap(point)
                else { return }
                centeredOnLocation = true
                moveToLocation(mapView, point)
            }
        }

        @objc func longPressed(_ recognizer: UILongPressGestureRecognizer) {
            guard recognizer.state == .began, let view = recognizer.view as? MLNMapView else { return }
            let coordinate = view.convert(recognizer.location(in: view), toCoordinateFrom: view)
            map?.onLongPress(LonLat(coordinate.longitude, coordinate.latitude))
        }

        @objc func tapped(_ recognizer: UITapGestureRecognizer) {
            guard let view = recognizer.view as? MLNMapView, style != nil else { return }
            let point = recognizer.location(in: view)
            let slop: CGFloat = 12
            let rect = CGRect(x: point.x - slop, y: point.y - slop, width: slop * 2, height: slop * 2)
            if let route = view.visibleFeatures(in: rect, styleLayerIdentifiers: ["wayline-route-other"]).first,
               let index = route.attribute(forKey: "journey") as? Int {
                map?.onRouteTap(index)
                return
            }
            if let photo = view.visibleFeatures(in: rect, styleLayerIdentifiers: [LayerCatalog.photoPoints]).first,
               let id = photo.attribute(forKey: "id") as? String {
                map?.onStreetPhoto(id)
                return
            }
            if !view.visibleFeatures(in: rect, styleLayerIdentifiers: [LayerCatalog.photoLines]).isEmpty {
                // A line of photos seen from further out: go closer, where each one can be picked.
                view.setCenter(view.convert(point, toCoordinateFrom: view), zoomLevel: max(view.zoomLevel + 2, 16), animated: true)
                return
            }
            let hitLayers = tappableLabels.union([resultsLayer, savedLayer])
            let hit = view.visibleFeatures(in: rect, styleLayerIdentifiers: hitLayers).lazy.compactMap(placeFrom).first
            if let hit { map?.onLabelTap(hit) }
        }

        // MARK: Pin, routes and framing

        // The red pin grows out of the place when it is picked and shrinks back into it when it is let go, as on the
        // web map. With Reduce Motion on it simply appears and goes.
        private func updatePin(_ style: MLNStyle) {
            guard let source = style.source(withIdentifier: pinSource) as? MLNShapeSource,
                  let layer = style.layer(withIdentifier: pinLayer) as? MLNSymbolStyleLayer
            else { return }
            let next = map?.selected.flatMap { nameOnlyKinds.contains($0.kind) ? nil : $0.point }
            let sameStyle = pinStyle === style
            if sameStyle && next == shownPin { return }
            pinStyle = style
            pinAnimation?.stop()
            let animate = sameStyle && !UIAccessibility.isReduceMotionEnabled
            func setPin(_ point: LonLat?) {
                if let point {
                    let feature = MLNPointFeature()
                    feature.coordinate = CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)
                    source.shape = feature
                } else {
                    source.shape = nil
                }
                shownPin = point
            }
            func setSize(_ size: Float, _ opacity: Float) {
                layer.iconScale = NSExpression(forConstantValue: size)
                layer.iconOpacity = NSExpression(forConstantValue: opacity)
            }
            guard animate else {
                setPin(next)
                setSize(1, 1)
                return
            }
            let grow = {
                setPin(next)
                guard next != nil else { return }
                setSize(0, 0)
                self.pinAnimation = PinAnimation(durationMs: SelectedPinMotion.growMs) { fraction in
                    setSize(SelectedPinMotion.growScale(fraction), SelectedPinMotion.growOpacity(fraction))
                }
            }
            if shownPin != nil {
                pinAnimation = PinAnimation(durationMs: SelectedPinMotion.shrinkMs, frame: { fraction in
                    let size = SelectedPinMotion.shrinkScale(fraction)
                    setSize(size, size)
                }, done: grow)
            } else {
                grow()
            }
        }

        private func updateSaved(_ style: MLNStyle) {
            guard let map, let source = style.source(withIdentifier: savedSource) as? MLNShapeSource else { return }
            let selectedId = map.selected?.id
            if let drawn = drawnSaved, drawn.pins == map.savedPins, drawn.selectedId == selectedId { return }
            drawnSaved = (map.savedPins, selectedId)
            let features: [MLNPointFeature] = map.savedPins
                .filter { $0.place.id != selectedId }
                .map { pin in
                    let feature = MLNPointFeature()
                    feature.coordinate = CLLocationCoordinate2D(latitude: pin.place.point.lat, longitude: pin.place.point.lon)
                    var attributes: [String: Any] = ["placeId": pin.place.id, "name": pin.place.name, "kind": pin.place.kind, "color": pin.color]
                    if let osm = pin.place.osmId { attributes["osm"] = osm }
                    if let address = pin.place.address { attributes["address"] = address }
                    if let area = pin.place.area { attributes["area"] = area }
                    feature.attributes = attributes
                    return feature
                }
            source.shape = MLNShapeCollectionFeature(shapes: features)
        }

        /// Shows what the layers sheet has on. Names turn white with a dark edge over satellite pictures, as on the web,
        /// and `namePaint` keeps the paint they had.
        private func updateLayers(_ style: MLNStyle) {
            guard let map else { return }
            if drawnLayers != map.layers {
                drawnLayers = map.layers
                for (id, visible) in map.catalog.visibility(map.layers) { style.layer(withIdentifier: id)?.isVisible = visible }
                let satellite = map.layers.type == LayerCatalog.satellite
                if satellite || !namePaint.isEmpty {
                    for id in map.catalog.names {
                        guard let layer = style.layer(withIdentifier: id) as? MLNSymbolStyleLayer else { continue }
                        let original = namePaint[id] ?? NamePaint(color: layer.textColor, halo: layer.textHaloColor, width: layer.textHaloWidth)
                        namePaint[id] = original
                        layer.textColor = satellite ? NSExpression(forConstantValue: UIColor.white) : original.color
                        layer.textHaloColor = satellite ? NSExpression(forConstantValue: UIColor(white: 0, alpha: 0.8)) : original.halo
                        layer.textHaloWidth = satellite ? NSExpression(forConstantValue: 1.4) : original.width
                    }
                }
            }
            if drawnAir != map.air, let source = style.source(withIdentifier: LayerCatalog.airSource) as? MLNShapeSource {
                drawnAir = map.air
                let features: [MLNPointFeature] = map.air.readings.map { reading in
                    let feature = MLNPointFeature()
                    feature.coordinate = CLLocationCoordinate2D(latitude: reading.point.lat, longitude: reading.point.lon)
                    feature.attributes = ["aqi": reading.aqi, "color": reading.color, "radius": map.air.radius]
                    return feature
                }
                source.shape = MLNShapeCollectionFeature(shapes: features)
            }
        }

        private func updateResults(_ style: MLNStyle) {
            guard let map, let source = style.source(withIdentifier: resultsSource) as? MLNShapeSource else { return }
            let selectedId = map.selected?.id
            if let drawn = drawnResults, drawn.places == map.searchResults, drawn.selectedId == selectedId { return }
            drawnResults = (map.searchResults, selectedId)
            let features: [MLNPointFeature] = map.searchResults
                .filter { $0.id != selectedId }
                .map { place in
                    let feature = MLNPointFeature()
                    feature.coordinate = CLLocationCoordinate2D(latitude: place.point.lat, longitude: place.point.lon)
                    feature.identifier = place.id
                    var attributes: [String: Any] = ["placeId": place.id, "name": place.name, "kind": place.kind]
                    if let osm = place.osmId { attributes["osm"] = osm }
                    if let address = place.address { attributes["address"] = address }
                    if let area = place.area { attributes["area"] = area }
                    feature.attributes = attributes
                    return feature
                }
            source.shape = MLNShapeCollectionFeature(shapes: features)
        }

        private func updateRoutes(_ style: MLNStyle) {
            guard let map, let source = style.source(withIdentifier: routeSource) as? MLNShapeSource else { return }
            if let activeGuidance = map.guidance {
                if drawnGuidanceTrip == activeGuidance.trip { return }
                drawnGuidanceTrip = activeGuidance.trip
                drawnRoute = nil
                source.shape = guidanceRouteFeature(activeGuidance)
                return
            }
            drawnGuidanceTrip = nil
            if let drawn = drawnRoute, drawn.journeys == map.journeys, drawn.selected == map.selectedJourney { return }
            drawnRoute = (map.journeys, map.selectedJourney)
            source.shape = routeFeatures(map.journeys, selected: map.selectedJourney)
        }

        private func updateArrival(_ style: MLNStyle) {
            guard let map,
                  let areaSource = style.source(withIdentifier: arrivalAreaSource) as? MLNShapeSource,
                  let pointSource = style.source(withIdentifier: arrivalPointSource) as? MLNShapeSource
            else { return }
            let arrival = map.guidance?.arrival
            if arrival == drawnArrival { return }
            drawnArrival = arrival
            guard let arrival else {
                areaSource.shape = MLNShapeCollectionFeature(shapes: [])
                pointSource.shape = MLNShapeCollectionFeature(shapes: [])
                return
            }
            var areas: [MLNShape & MLNFeature] = []
            var points: [MLNShape & MLNFeature] = []
            if let building = arrival.building, building.count >= 4 {
                var coords = building.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
                let poly = MLNPolygonFeature(coordinates: &coords, count: UInt(coords.count))
                poly.attributes = ["kind": "building"]
                areas.append(poly)
            }
            for entrance in arrival.entrances {
                let pt = MLNPointFeature()
                pt.coordinate = CLLocationCoordinate2D(latitude: entrance.point.lat, longitude: entrance.point.lon)
                pt.attributes = ["kind": entrance.kind == .main ? "entrance-main" : "entrance-secondary"]
                points.append(pt)
            }
            for lot in arrival.parking {
                if let ring = lot.polygon, ring.count >= 4 {
                    var coords = ring.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
                    let poly = MLNPolygonFeature(coordinates: &coords, count: UInt(coords.count))
                    poly.attributes = ["kind": "parking"]
                    areas.append(poly)
                }
                let pt = MLNPointFeature()
                pt.coordinate = CLLocationCoordinate2D(latitude: lot.point.lat, longitude: lot.point.lon)
                pt.attributes = ["kind": "parking"]
                points.append(pt)
            }
            areaSource.shape = MLNShapeCollectionFeature(shapes: areas)
            pointSource.shape = MLNShapeCollectionFeature(shapes: points)
        }

        private func frame(_ view: MLNMapView) {
            guard let map else { return }
            if let focus = map.focus {
                if focus != shownFocus {
                    shownFocus = focus
                    view.setCenter(CLLocationCoordinate2D(latitude: focus.lat, longitude: focus.lon), zoomLevel: max(view.zoomLevel, 16), animated: true)
                }
                return
            }
            shownFocus = nil
            if let active = map.guidance {
                if active.recenterNeeded {
                    lastGuidanceCamera = nil
                    return
                }
                let targetPoint = map.myLocation ?? active.progress.snapped
                if let last = lastGuidanceCamera,
                   last.snapped == targetPoint,
                   last.bearing == active.progress.bearing,
                   last.overview == active.overview,
                   last.recenterNeeded == active.recenterNeeded,
                   last.trip == active.trip,
                   last.insets == map.insets {
                    return
                }
                lastGuidanceCamera = (targetPoint, active.progress.bearing, active.overview, active.recenterNeeded, active.trip, map.insets)
                if active.overview, let bounds = active.trip.bounds {
                    view.setVisibleCoordinateBounds(coordinateBounds(bounds), edgePadding: map.insets.edgeInsets, animated: true, completionHandler: nil)
                } else {
                    let coordinate = CLLocationCoordinate2D(latitude: targetPoint.lat, longitude: targetPoint.lon)
                    let camera = MLNMapCamera(
                        lookingAtCenter: coordinate,
                        altitude: 420,
                        pitch: 45,
                        heading: active.progress.bearing
                    )
                    view.setCamera(camera, withDuration: 0.5, animationTimingFunction: CAMediaTimingFunction(name: .easeInEaseOut))
                }
                return
            }
            lastGuidanceCamera = nil
            // Frame the chosen route above the sheet.
            if let bounds = map.journeys.indices.contains(map.selectedJourney) ? map.journeys[map.selectedJourney].bounds : nil {
                if let framed = framedRoute, framed.journeys == map.journeys, framed.selected == map.selectedJourney, framed.insets == map.insets { return }
                framedRoute = (map.journeys, map.selectedJourney, map.insets)
                view.setVisibleCoordinateBounds(coordinateBounds(bounds), edgePadding: map.insets.edgeInsets, animated: true) { [weak view] in
                    }
                return
            }
            framedRoute = nil
            // Frame the selected place in the visible map area above the sheet, unless it is already cleanly in view.
            guard let place = map.selected else {
                framedPlaceId = nil
                return
            }
            guard framedPlaceId != place.id else { return }
            framedPlaceId = place.id
            let coordinate = CLLocationCoordinate2D(latitude: place.point.lat, longitude: place.point.lon)
            let effectiveBottom = max(
                map.insets.bottom,
                view.bounds.height * CGFloat(SheetDetent.half.fraction) + map.insets.side
            )
            if view.bounds.width > 0 && view.bounds.height > 0 && view.zoomLevel >= 13 {
                let screenPt = view.convert(coordinate, toPointTo: view)
                let safeBottom = view.bounds.height - effectiveBottom
                if screenPt.x >= map.insets.side && screenPt.x <= view.bounds.width - map.insets.side &&
                    screenPt.y >= map.insets.top && screenPt.y <= safeBottom {
                    return
                }
            }
            let frameBounds = PlaceFrame.pinFrameBounds(point: place.point)
            let padding = UIEdgeInsets(top: map.insets.top, left: map.insets.side, bottom: effectiveBottom, right: map.insets.side)
            view.setVisibleCoordinateBounds(coordinateBounds(frameBounds), edgePadding: padding, animated: true, completionHandler: nil)
        }
    }
}

/// Moves the camera to the person: a short ease when they're close, and straight there when they're far, as if the
/// map had opened there, rather than rushing across the map.
@MainActor
func moveToLocation(_ view: MLNMapView, _ point: LonLat, zoom: Double = StartViews.locationZoom) {
    let target = CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)
    let from = view.convert(view.centerCoordinate, toPointTo: view)
    let to = view.convert(target, toPointTo: view)
    let distance = hypot(Double(to.x - from.x), Double(to.y - from.y))
    let nextZoom = max(view.zoomLevel, zoom)
    let viewport = Double(max(view.bounds.width, view.bounds.height))
    let far = StartViews.tooFarToAnimate(distancePx: distance, viewportPx: viewport, zoomChange: nextZoom - view.zoomLevel)
    view.setCenter(target, zoomLevel: nextZoom, animated: !far)
}

private func coordinateBounds(_ bounds: Bounds) -> MLNCoordinateBounds {
    let pad = bounds.west == bounds.east || bounds.south == bounds.north ? 0.002 : 0
    return MLNCoordinateBoundsMake(
        CLLocationCoordinate2D(latitude: bounds.south - pad, longitude: bounds.west - pad),
        CLLocationCoordinate2D(latitude: bounds.north + pad, longitude: bounds.east + pad)
    )
}

private func effectiveBounds(base: Bounds, extras: [Bounds]) -> Bounds {
    guard !extras.isEmpty else { return base }
    if base.west > base.east || extras.contains(where: { $0.west > $0.east }) {
        return Bounds(west: -180.0, south: -85.0, east: 180.0, north: 85.0)
    }
    var west = base.west
    var south = base.south
    var east = base.east
    var north = base.north
    for box in extras {
        west = min(west, box.west)
        south = min(south, box.south)
        east = max(east, box.east)
        north = max(north, box.north)
    }
    return Bounds(
        west: max(-180.0, west),
        south: max(-85.0, south),
        east: min(180.0, east),
        north: min(85.0, north)
    )
}

private func placeFrom(_ feature: MLNFeature) -> Place? {
    let attributes = feature.attributes
    // A saved place or a search result keeps its own id and details, so it opens as it was found.
    if let id = attributes["placeId"] as? String, let name = attributes["name"] as? String {
        return Place(
            id: id, name: name, point: LonLat(feature.coordinate.longitude, feature.coordinate.latitude),
            kind: attributes["kind"] as? String ?? "place", area: attributes["area"] as? String,
            address: attributes["address"] as? String, osmId: attributes["osm"] as? String
        )
    }
    guard let name = (attributes["name:en"] as? String) ?? (attributes["name"] as? String) else { return nil }
    let coordinate = feature.coordinate
    let id = feature.identifier.map { "\($0)" } ?? "\(name):\(coordinate.longitude):\(coordinate.latitude)"
    return Place(
        id: "map:" + id,
        name: name,
        point: LonLat(coordinate.longitude, coordinate.latitude),
        kind: attributes["kind"] as? String ?? "place"
    )
}

private func routeColor(_ mode: String, _ routeColor: String?) -> UIColor {
    if let color = UIColor.fromHex(routeColor) { return color }
    switch mode {
    case "WALK": return WaylineColors.walk
    case "BIKE", "BIKE_RENTAL": return WaylineColors.bike
    case "CAR", "CAR_PARKING": return WaylineColors.car
    default: return WaylineColors.transit
    }
}

private func colorHex(_ color: UIColor) -> String {
    var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
    color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
    return String(format: "#%02X%02X%02X", Int(red * 255), Int(green * 255), Int(blue * 255))
}

/// Every leg of every journey; the chosen one is marked so it draws on top in colour.
private func routeFeatures(_ journeys: [Journey], selected: Int) -> MLNShapeCollectionFeature {
    let ordered = journeys.enumerated().sorted { ($0.offset == selected ? 1 : 0) < ($1.offset == selected ? 1 : 0) }
    var features: [MLNShape & MLNFeature] = []
    for (index, journey) in ordered {
        for leg in journey.legs {
            let line = leg.line
            guard line.count >= 2 else { continue }
            var coordinates = line.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
            let feature = MLNPolylineFeature(coordinates: &coordinates, count: UInt(coordinates.count))
            feature.attributes = ["selected": index == selected, "journey": index, "color": colorHex(routeColor(leg.mode, leg.routeColor))]
            features.append(feature)
        }
    }
    return MLNShapeCollectionFeature(shapes: features)
}

private func guidanceRouteFeature(_ guidance: GuidanceState) -> MLNShapeCollectionFeature {
    let line = guidance.trip.points
    guard line.count >= 2 else { return MLNShapeCollectionFeature(shapes: []) }
    var coordinates = line.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
    let feature = MLNPolylineFeature(coordinates: &coordinates, count: UInt(coordinates.count))
    feature.attributes = ["selected": true, "color": colorHex(routeColor(guidance.mode.rawValue, nil))]
    return MLNShapeCollectionFeature(shapes: [feature])
}

/// Calls `frame` once a screen refresh with how far through `durationMs` it is, ending on 1, then `done`.
@MainActor
private final class PinAnimation: NSObject {
    private var link: CADisplayLink?
    private let start = CACurrentMediaTime()
    private let duration: Double
    private let frame: (Float) -> Void
    private let done: () -> Void

    init(durationMs: Int, frame: @escaping (Float) -> Void, done: @escaping () -> Void = {}) {
        duration = Double(durationMs) / 1000
        self.frame = frame
        self.done = done
        super.init()
        frame(0)
        let link = CADisplayLink(target: self, selector: #selector(step))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @objc private func step() {
        let fraction = Float(min(1, (CACurrentMediaTime() - start) / duration))
        frame(fraction)
        if fraction >= 1 {
            stop()
            done()
        }
    }

    func stop() {
        link?.invalidate()
        link = nil
    }
}

private struct NamePaint {
    let color: NSExpression?
    let halo: NSExpression?
    let width: NSExpression?
}

private func firstLabelLayer(_ style: MLNStyle) -> MLNStyleLayer? {
    style.layers.first { $0 is MLNSymbolStyleLayer }
}

private func addWaylineLayers(_ style: MLNStyle, dark: Bool) {
    style.setImage(selectedPinImage(), forName: pinImage)
    style.setImage(trafficSignalImageFor(dark: dark), forName: trafficSignalImage)
    style.setImage(parkingHatchImageFor(dark: dark), forName: parkingHatchImage)
    style.setImage(restroomImageFor(dark: dark), forName: restroomImage)
    let routes = MLNShapeSource(identifier: routeSource, shape: nil, options: nil)
    let arrivalAreas = MLNShapeSource(identifier: arrivalAreaSource, shape: nil, options: nil)
    let arrivalPoints = MLNShapeSource(identifier: arrivalPointSource, shape: nil, options: nil)
    let results = MLNShapeSource(identifier: resultsSource, shape: nil, options: nil)
    let saved = MLNShapeSource(identifier: savedSource, shape: nil, options: nil)
    let pins = MLNShapeSource(identifier: pinSource, shape: nil, options: nil)
    style.addSource(routes)
    style.addSource(arrivalAreas)
    style.addSource(arrivalPoints)
    style.addSource(saved)
    style.addSource(results)
    style.addSource(pins)

    func line(_ id: String, selected: Bool) -> MLNLineStyleLayer {
        let layer = MLNLineStyleLayer(identifier: id, source: routes)
        layer.predicate = NSPredicate(format: "selected == %@", NSNumber(value: selected))
        layer.lineCap = NSExpression(forConstantValue: "round")
        layer.lineJoin = NSExpression(forConstantValue: "round")
        return layer
    }
    let other = line("wayline-route-other", selected: false)
    other.lineColor = NSExpression(forConstantValue: UIColor(hex: 0x78849D))
    other.lineWidth = NSExpression(forConstantValue: 6)
    other.lineOpacity = NSExpression(forConstantValue: 0.8)
    let casing = line("wayline-route-casing", selected: true)
    casing.lineColor = NSExpression(forConstantValue: UIColor.white)
    casing.lineWidth = NSExpression(forConstantValue: 9)
    casing.lineOpacity = NSExpression(forConstantValue: 0.92)
    let route = line("wayline-route", selected: true)
    route.lineColor = NSExpression(format: "CAST(color, 'UIColor')")
    route.lineWidth = NSExpression(forConstantValue: 5)

    let buildingFill = MLNFillStyleLayer(identifier: "wayline-arrival-building-fill", source: arrivalAreas)
    buildingFill.predicate = NSPredicate(format: "kind == %@", "building")
    buildingFill.fillColor = NSExpression(forConstantValue: UIColor(hex: 0x0F766E))
    buildingFill.fillOpacity = NSExpression(forConstantValue: 0.22)

    let buildingLine = MLNLineStyleLayer(identifier: "wayline-arrival-building-line", source: arrivalAreas)
    buildingLine.predicate = NSPredicate(format: "kind == %@", "building")
    buildingLine.lineColor = NSExpression(forConstantValue: UIColor(hex: 0x0F766E))
    buildingLine.lineWidth = NSExpression(forConstantValue: 2.5)

    let parkingFill = MLNFillStyleLayer(identifier: "wayline-arrival-parking-fill", source: arrivalAreas)
    parkingFill.predicate = NSPredicate(format: "kind == %@", "parking")
    parkingFill.fillColor = NSExpression(forConstantValue: UIColor(hex: 0x2563EB))
    parkingFill.fillOpacity = NSExpression(forConstantValue: 0.18)

    let parkingLine = MLNLineStyleLayer(identifier: "wayline-arrival-parking-line", source: arrivalAreas)
    parkingLine.predicate = NSPredicate(format: "kind == %@", "parking")
    parkingLine.lineColor = NSExpression(forConstantValue: UIColor(hex: 0x2563EB))
    parkingLine.lineWidth = NSExpression(forConstantValue: 2)

    let parkingPoint = MLNCircleStyleLayer(identifier: "wayline-arrival-parking-point", source: arrivalPoints)
    parkingPoint.predicate = NSPredicate(format: "kind == %@", "parking")
    parkingPoint.circleRadius = NSExpression(forConstantValue: 6)
    parkingPoint.circleColor = NSExpression(forConstantValue: UIColor(hex: 0x2563EB))
    parkingPoint.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
    parkingPoint.circleStrokeWidth = NSExpression(forConstantValue: 2)

    let secondaryEntrance = MLNCircleStyleLayer(identifier: "wayline-arrival-entrance-secondary", source: arrivalPoints)
    secondaryEntrance.predicate = NSPredicate(format: "kind == %@", "entrance-secondary")
    secondaryEntrance.circleRadius = NSExpression(forConstantValue: 5.5)
    secondaryEntrance.circleColor = NSExpression(forConstantValue: UIColor(hex: 0x0F766E))
    secondaryEntrance.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
    secondaryEntrance.circleStrokeWidth = NSExpression(forConstantValue: 2)

    let mainEntrance = MLNCircleStyleLayer(identifier: "wayline-arrival-entrance-main", source: arrivalPoints)
    mainEntrance.predicate = NSPredicate(format: "kind == %@", "entrance-main")
    mainEntrance.circleRadius = NSExpression(forConstantValue: 8)
    mainEntrance.circleColor = NSExpression(forConstantValue: UIColor(hex: 0x0D9488))
    mainEntrance.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
    mainEntrance.circleStrokeWidth = NSExpression(forConstantValue: 2.5)

    // Routes and arrival highlights draw under map labels so street names never overlap.
    let below = firstLabelLayer(style)
    let belowLayers: [MLNStyleLayer] = [
        buildingFill, buildingLine, parkingFill, parkingLine, parkingPoint, secondaryEntrance, mainEntrance,
        other, casing, route,
    ]
    for layer in belowLayers {
        if let below { style.insertLayer(layer, below: below) } else { style.addLayer(layer) }
    }
    // Saved places show in their list's colour from the zoom where other place pins start, as on the web map, and
    // below search results.
    let savedPins = MLNCircleStyleLayer(identifier: savedLayer, source: saved)
    savedPins.circleRadius = NSExpression(forConstantValue: 7)
    savedPins.circleColor = NSExpression(mglJSONObject: ["to-color", ["get", "color"]])
    savedPins.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
    savedPins.circleStrokeWidth = NSExpression(forConstantValue: 2)
    savedPins.minimumZoomLevel = Float(SavedListRules.pinMinZoom)
    style.addLayer(savedPins)
    // Search result pins draw above routes and below the selected place pin.
    let resultPins = MLNCircleStyleLayer(identifier: resultsLayer, source: results)
    resultPins.circleRadius = NSExpression(forConstantValue: 7)
    resultPins.circleColor = NSExpression(forConstantValue: UIColor(hex: 0xD93025))
    resultPins.circleStrokeColor = NSExpression(forConstantValue: UIColor.white)
    resultPins.circleStrokeWidth = NSExpression(forConstantValue: 2)
    style.addLayer(resultPins)
    // The pin always shows, and map labels under it are hidden rather than drawn beneath it, as on the web map.
    let pin = MLNSymbolStyleLayer(identifier: pinLayer, source: pins)
    pin.iconImageName = NSExpression(forConstantValue: pinImage)
    pin.iconAnchor = NSExpression(forConstantValue: "bottom")
    pin.iconAllowsOverlap = NSExpression(forConstantValue: true)
    pin.iconIgnoresPlacement = NSExpression(forConstantValue: false)
    style.addLayer(pin)
}

private func image(width: CGFloat, height: CGFloat, draw: (CGContext) -> Void) -> UIImage {
    UIGraphicsImageRenderer(size: CGSize(width: width, height: height)).image { context in draw(context.cgContext) }
}

/// The selected place's pin, as on the web map: a red map pin with a dark red dot and no icon, drawn in the web
/// pins' 30 by 36 frame at their 26 point size, with the tip touching the place.
private func selectedPinImage() -> UIImage {
    let scale: CGFloat = 26 / 30
    return image(width: 30 * scale, height: 36 * scale) { context in
        context.scaleBy(x: scale, y: scale)
        let path = UIBezierPath()
        path.move(to: CGPoint(x: 15, y: 34.5))
        path.addCurve(to: CGPoint(x: 4, y: 12.5), controlPoint1: CGPoint(x: 14, y: 30), controlPoint2: CGPoint(x: 4, y: 21.6))
        path.addArc(withCenter: CGPoint(x: 15, y: 12.5), radius: 11, startAngle: .pi, endAngle: 0, clockwise: true)
        path.addCurve(to: CGPoint(x: 15, y: 34.5), controlPoint1: CGPoint(x: 26, y: 21.6), controlPoint2: CGPoint(x: 16, y: 30))
        path.close()
        UIColor(white: 0, alpha: 0.2).setFill()
        UIBezierPath(ovalIn: CGRect(x: 11.4, y: 33.4, width: 7.2, height: 2.4)).fill()
        UIColor(hex: 0xEA4335).setFill()
        path.fill()
        UIColor(hex: 0xB31412).setStroke()
        path.lineWidth = 1
        path.lineJoinStyle = .round
        path.stroke()
        UIColor(hex: 0xA50E0E).setFill()
        UIBezierPath(ovalIn: CGRect(x: 11, y: 8.5, width: 8, height: 8)).fill()
    }
}

/// A small traffic light, as on the web map: a dark housing with red, yellow and green lights and a light edge.
private func trafficSignalImageFor(dark: Bool) -> UIImage {
    let width: CGFloat = 7
    let height: CGFloat = 15
    return image(width: width, height: height) { _ in
        (dark ? UIColor(hex: 0xF1F3F4) : UIColor.white).setFill()
        UIBezierPath(roundedRect: CGRect(x: 0.25, y: 0.25, width: width - 0.5, height: height - 0.5), cornerRadius: (width - 0.5) / 2).fill()
        UIColor(hex: 0x3C4043).setFill()
        UIBezierPath(roundedRect: CGRect(x: 1.25, y: 1.25, width: width - 2.5, height: height - 2.5), cornerRadius: (width - 2.5) / 2).fill()
        for (index, color) in [UInt32(0xEA4335), 0xFBBC04, 0x34A853].enumerated() {
            UIColor(hex: color).setFill()
            let y = 4 + CGFloat(index) * 3.5
            UIBezierPath(ovalIn: CGRect(x: width / 2 - 1.3, y: y - 1.3, width: 2.6, height: 2.6)).fill()
        }
    }
}

/// The round restroom sign, as on the web map: a woman and a man on the services colour, with a white edge.
private func restroomImageFor(dark: Bool) -> UIImage {
    let size: CGFloat = 15
    let middle = size / 2
    return image(width: size, height: size) { _ in
        UIColor.white.setFill()
        UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: size, height: size)).fill()
        (dark ? UIColor(hex: 0x7D8A99) : UIColor(hex: 0x5F6B78)).setFill()
        UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: size - 2, height: size - 2)).fill()
        UIColor.white.setFill()
        UIBezierPath(ovalIn: CGRect(x: middle - 2.6 - 1.15, y: 4.4 - 1.15, width: 2.3, height: 2.3)).fill()
        UIBezierPath(ovalIn: CGRect(x: middle + 2.6 - 1.15, y: 4.4 - 1.15, width: 2.3, height: 2.3)).fill()
        let dress = UIBezierPath()
        dress.move(to: CGPoint(x: middle - 3.6, y: 6.3))
        dress.addLine(to: CGPoint(x: middle - 1.6, y: 6.3))
        dress.addLine(to: CGPoint(x: middle - 0.9, y: 10.2))
        dress.addLine(to: CGPoint(x: middle - 4.3, y: 10.2))
        dress.close()
        dress.fill()
        UIBezierPath(roundedRect: CGRect(x: middle + 1.6, y: 6.3, width: 2, height: 4.8), cornerRadius: 0.6).fill()
    }
}

/// One tile of the faint diagonal stripes on parking lots, as on the web map.
private func parkingHatchImageFor(dark: Bool) -> UIImage {
    let size: CGFloat = 6
    return image(width: size, height: size) { _ in
        let stripes = UIBezierPath()
        for offset in [-size, 0, size] {
            stripes.move(to: CGPoint(x: offset, y: size))
            stripes.addLine(to: CGPoint(x: offset + size, y: 0))
        }
        (dark ? UIColor(white: 1, alpha: 9 / 255) : UIColor(hex: 0xEFF1F4)).setStroke()
        stripes.lineWidth = 1.2
        stripes.lineCapStyle = .square
        stripes.stroke()
    }
}
