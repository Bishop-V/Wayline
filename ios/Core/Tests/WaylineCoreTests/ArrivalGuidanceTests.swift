import XCTest
@testable import WaylineCore

final class ArrivalGuidanceTests: XCTestCase {
    private let dest = LonLat(0.0, 0.0)

    private func squareBuilding(id: Int64) -> [OsmElement] {
        [
            OsmElement(type: "node", id: 1, lat: -0.0001, lon: -0.0001),
            OsmElement(type: "node", id: 2, lat: -0.0001, lon: 0.0001, tags: ["entrance": "main", "name": "Front"]),
            OsmElement(type: "node", id: 3, lat: 0.0001, lon: 0.0001, tags: ["entrance": "yes"]),
            OsmElement(type: "node", id: 4, lat: 0.0001, lon: -0.0001, tags: ["entrance": "service"]),
            OsmElement(type: "way", id: id, nodes: [1, 2, 3, 4, 1], tags: ["building": "yes"]),
        ]
    }

    func testNearArrivalUsesHysteresis() {
        XCTAssertTrue(ArrivalGuidanceRules.nearArrival(remainingMetres: 350.0, showing: false))
        XCTAssertFalse(ArrivalGuidanceRules.nearArrival(remainingMetres: 351.0, showing: false))
        XCTAssertTrue(ArrivalGuidanceRules.nearArrival(remainingMetres: 440.0, showing: true))
        XCTAssertFalse(ArrivalGuidanceRules.nearArrival(remainingMetres: 451.0, showing: true))
    }

    func testIsPublicParkingFiltersRestrictedAccess() {
        XCTAssertTrue(ArrivalGuidanceRules.isPublicParking(["amenity": "parking"]))
        XCTAssertTrue(ArrivalGuidanceRules.isPublicParking(["amenity": "parking", "access": "yes"]))
        XCTAssertFalse(ArrivalGuidanceRules.isPublicParking(["amenity": "parking", "access": "private"]))
        XCTAssertFalse(ArrivalGuidanceRules.isPublicParking(["amenity": "parking", "access": "customers"]))
        XCTAssertFalse(ArrivalGuidanceRules.isPublicParking(["amenity": "cafe"]))
    }

    func testExtractFindsBuildingEntrancesAndCapsParking() {
        let parking = (1...7).map { i in
            OsmElement(
                type: "node",
                id: Int64(100 + i),
                lat: 0.0002 * Double(i),
                lon: 0.0,
                tags: ["amenity": "parking", "name": "Lot \(i)"]
            )
        }
        let elements = squareBuilding(id: 50) + parking

        let driving = ArrivalGuidanceRules.extract(elements: elements, destination: dest, includeParking: true)
        XCTAssertNotNil(driving)
        XCTAssertNotNil(driving?.building)
        XCTAssertEqual(2, driving?.entrances.count)
        XCTAssertEqual(.main, driving?.entrances.first?.kind)
        XCTAssertEqual("Front", driving?.entrances.first?.label)
        XCTAssertEqual(5, driving?.parking.count)
        XCTAssertEqual("Lot 1", driving?.parking.first?.name)
        XCTAssertEqual(driving?.entrances.first?.point, ArrivalGuidanceRules.bestWalkTarget(guidance: driving, fallback: dest))

        let walking = ArrivalGuidanceRules.extract(elements: elements, destination: dest, includeParking: false)
        XCTAssertNotNil(walking)
        XCTAssertTrue(walking?.parking.isEmpty == true)
        XCTAssertEqual(2, walking?.entrances.count)
    }

    func testExtractOmitsBuildingWithoutEntrances() {
        let elements = [
            OsmElement(type: "node", id: 1, lat: -0.0001, lon: -0.0001),
            OsmElement(type: "node", id: 2, lat: -0.0001, lon: 0.0001),
            OsmElement(type: "node", id: 3, lat: 0.0001, lon: 0.0001),
            OsmElement(type: "node", id: 4, lat: 0.0001, lon: -0.0001),
            OsmElement(type: "way", id: 50, nodes: [1, 2, 3, 4, 1], tags: ["building": "yes"]),
        ]
        XCTAssertNil(ArrivalGuidanceRules.extract(elements: elements, destination: dest, includeParking: false))
    }

    func testGuidanceSessionPowerSavingRecenterAndSteps() {
        let step1 = OsrmStep(
            geometry: Polyline.encode([LonLat(0.0, 0.0), LonLat(0.001, 0.0)]),
            maneuver: OsrmManeuver(type: "depart", location: [0.0, 0.0], instruction: "Head east on Main St"),
            distance: 111.0,
            duration: 10.0
        )
        let step2 = OsrmStep(
            geometry: Polyline.encode([LonLat(0.001, 0.0), LonLat(0.001, 0.001)]),
            maneuver: OsrmManeuver(type: "turn", modifier: "left", location: [0.001, 0.0], instruction: "Turn left onto 1st Ave"),
            distance: 111.0,
            duration: 10.0
        )
        let route = OsrmRoute(
            distance: 222.0,
            duration: 20.0,
            legs: [OsrmLeg(steps: [step1, step2], distance: 222.0, duration: 20.0)]
        )
        let place = Place(id: "p1", name: "Library", point: LonLat(0.001, 0.001), kind: "library")
        let session = GuidanceSession()
        let initial = session.start(route: route, destination: place, mode: .car)
        XCTAssertFalse(initial.powerSaving)
        XCTAssertFalse(initial.recenterNeeded)

        let steps = NavigationCore.upcomingSteps(trip: initial.trip, currentStepIndex: 0)
        XCTAssertEqual(2, steps.count)
        XCTAssertTrue(steps[0].isCurrent)
        XCTAssertFalse(steps[1].isCurrent)
        XCTAssertEqual("Head east on Main St", steps[0].text)

        let powered = session.togglePowerSaving()
        XCTAssertEqual(true, powered?.powerSaving)

        let panned = session.onUserPanMap()
        XCTAssertEqual(true, panned?.recenterNeeded)

        let recentered = session.recenter()
        XCTAssertEqual(false, recentered?.recenterNeeded)
        XCTAssertEqual(false, recentered?.overview)

        // Arriving turns Power Saving mode off so the full UI is restored.
        let arrived = session.onLocation(LocationFix(point: LonLat(0.001, 0.001), timestampMs: 1000))?.state
        XCTAssertEqual(true, arrived?.arrived)
        XCTAssertEqual(false, arrived?.powerSaving)
        XCTAssertEqual(false, session.setPowerSaving(true)?.powerSaving)
    }
}
