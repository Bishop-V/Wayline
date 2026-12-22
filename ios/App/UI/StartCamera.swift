import CoreLocation
import Foundation
import WaylineCore

private let savedLon = "wayline-map.lon"
private let savedLat = "wayline-map.lat"
private let savedZoom = "wayline-map.zoom"

/// Where to open the map: the last known position when location is allowed, else where it was left.
func startView(region: Region, locationGranted: Bool) -> StartView {
    var lastLocation: LonLat?
    if locationGranted, let location = CLLocationManager().location {
        lastLocation = LonLat(location.coordinate.longitude, location.coordinate.latitude)
    }
    return StartViews.choose(region: region, lastLocation: lastLocation, savedView: savedView())
}

/// Keeps where the person left the map, on this device only, so it opens there next time.
func saveView(center: LonLat, zoom: Double) {
    let defaults = UserDefaults.standard
    defaults.set(center.lon, forKey: savedLon)
    defaults.set(center.lat, forKey: savedLat)
    defaults.set(zoom, forKey: savedZoom)
}

private func savedView() -> StartView? {
    let defaults = UserDefaults.standard
    guard defaults.object(forKey: savedZoom) != nil else { return nil }
    return StartView(
        center: LonLat(defaults.double(forKey: savedLon), defaults.double(forKey: savedLat)),
        zoom: defaults.double(forKey: savedZoom)
    )
}
