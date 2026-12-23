import CoreLocation
import WaylineCore

/// Follows the device's position with Core Location, and asks for permission when the person first wants it.
@MainActor
final class LocationUpdates: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private let onLocation: (LonLat) -> Void
    private let onLocationFix: ((LocationFix) -> Void)?
    private let onAuthorization: (Bool) -> Void

    init(
        onLocation: @escaping (LonLat) -> Void,
        onLocationFix: ((LocationFix) -> Void)? = nil,
        onAuthorization: @escaping (Bool) -> Void
    ) {
        self.onLocation = onLocation
        self.onLocationFix = onLocationFix
        self.onAuthorization = onAuthorization
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = 5
    }

    var granted: Bool {
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: return true
        default: return false
        }
    }

    /// The last position the system knows, if location is allowed.
    var lastKnown: LonLat? {
        guard granted, let location = manager.location else { return nil }
        return LonLat(location.coordinate.longitude, location.coordinate.latitude)
    }

    func start() {
        if granted { manager.startUpdatingLocation() }
    }

    func setNavigationMode(_ active: Bool, mode: TravelMode? = nil) {
        manager.allowsBackgroundLocationUpdates = active
        manager.pausesLocationUpdatesAutomatically = !active
        if active {
            switch mode {
            case .walk, .bike:
                manager.activityType = .fitness
            case .car, .transit, nil:
                manager.activityType = .automotiveNavigation
            }
        } else {
            manager.activityType = .other
        }
        manager.distanceFilter = active ? 2 : 5
        if active && granted {
            manager.startUpdatingLocation()
        }
    }

    func request() {
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        } else {
            start()
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            onAuthorization(granted)
            start()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else { return }
        let point = LonLat(location.coordinate.longitude, location.coordinate.latitude)
        let accuracy = location.horizontalAccuracy >= 0 ? location.horizontalAccuracy : 10
        let bearing = location.course >= 0 ? location.course : nil
        let speed = location.speed >= 0 ? location.speed : nil
        let timestampMs = Int64(location.timestamp.timeIntervalSince1970 * 1000)
        let fix = LocationFix(point: point, accuracy: accuracy, bearing: bearing, speed: speed, timestampMs: timestampMs)
        Task { @MainActor in
            onLocation(point)
            onLocationFix?(fix)
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
