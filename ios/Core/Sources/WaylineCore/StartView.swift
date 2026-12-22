/// Where the map first opens. Zoom is in MapLibre levels, as on the web.
public struct StartView: Equatable, Sendable {
    public var center: LonLat
    public var zoom: Double

    public init(center: LonLat, zoom: Double) {
        self.center = center
        self.zoom = zoom
    }
}

public enum StartViews {
    /// The zoom the map opens at, and moves to, for the person's own location.
    public static let locationZoom = 14.5

    /// The zoom the map opens at when nothing is known yet.
    public static let defaultZoom = 11.0

    /// Where to open the map, as Google Maps does: at the person's last known position when location is allowed,
    /// otherwise where they last left the map, otherwise the region's own centre. Points off the map are skipped.
    public static func choose(region: Region, lastLocation: LonLat?, savedView: StartView?) -> StartView {
        if let lastLocation, region.onMap(lastLocation) { return StartView(center: lastLocation, zoom: locationZoom) }
        if let savedView, region.onMap(savedView.center) { return savedView }
        return StartView(center: region.center, zoom: defaultZoom)
    }

    /// Whether a camera move is too far to animate. A long fly, or a zoom from far out down to streets, reads as a
    /// jarring rush, so far moves jump straight there instead. distancePx is how far the target is from the view's
    /// centre, in screen points at the current zoom.
    public static func tooFarToAnimate(distancePx: Double, viewportPx: Double, zoomChange: Double) -> Bool {
        abs(zoomChange) > 3 || distancePx > viewportPx * 1.5
    }
}
