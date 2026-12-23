import Foundation
import XCTest
@testable import WaylineCore

final class TripsTests: XCTestCase {
    private let a = TripStop(name: "Start", point: LonLat(0, 0))
    private let b = TripStop(name: "Stop", point: LonLat(0.01, 0))
    private let c = TripStop(name: "End", point: LonLat(0.02, 0))

    private func step(_ from: LonLat, _ to: LonLat, type: String = "turn", instruction: String? = "Turn left onto Main Street.") -> OsrmStep {
        OsrmStep(
            geometry: Polyline.encode([from, to], precision: 6),
            maneuver: OsrmManeuver(type: type, location: [from.lon, from.lat], instruction: instruction),
            name: "Main Street",
            distance: 100,
            duration: 60
        )
    }

    func testStreetRouteBecomesOneLegPerStopWithSteps() throws {
        let route = OsrmRoute(distance: 200, duration: 120, legs: [
            OsrmLeg(steps: [step(a.point, b.point), step(b.point, b.point, type: "arrive", instruction: nil)], distance: 100, duration: 60),
            OsrmLeg(steps: [step(b.point, c.point)], distance: 100, duration: 60),
        ])
        let arrive = try XCTUnwrap(parseInstant("2026-12-23T12:00:00Z"))
        let journey = routeToJourney(route, stops: [a, b, c], mode: .car, timing: .arriveBy(arrive))
        XCTAssertEqual(2, journey.legs.count)
        XCTAssertEqual("Stop", journey.legs[0].to.name)
        XCTAssertEqual("End", journey.legs[1].to.name)
        XCTAssertEqual(parseInstant("2026-12-23T11:58:00Z"), parseInstant(journey.startTime))
        XCTAssertEqual(["Turn left onto Main Street"], journey.legs[0].steps.map(\.instruction))
        XCTAssertEqual(route, journey.navigationRoute)
        XCTAssertEqual(2, journey.legs[0].line.count)
    }

    func testSegmentsJoinIntoOneTripAnchoredAtTheDepartureTime() throws {
        let leg = Leg(mode: "WALK", duration: 60, distance: 100, startTime: "2026-12-23T09:00:00Z", endTime: "2026-12-23T09:01:00Z",
                      from: a, to: b, points: [])
        var later = leg
        later.startTime = "2026-12-23T10:00:00Z"
        later.endTime = "2026-12-23T10:01:00Z"
        let first = Journey(duration: 60, startTime: "2026-12-23T09:00:00Z", endTime: "2026-12-23T09:01:00Z", legs: [leg])
        let second = Journey(duration: 60, startTime: "2026-12-23T10:00:00Z", endTime: "2026-12-23T10:01:00Z", legs: [later])
        let start = try XCTUnwrap(parseInstant("2026-12-23T12:00:00Z"))
        let joined = try XCTUnwrap(joinSegments([first, second], timing: .departAt(start)))
        XCTAssertEqual(120, joined.duration)
        XCTAssertEqual(start, parseInstant(joined.startTime))
        XCTAssertEqual(parseInstant("2026-12-23T12:01:00Z"), parseInstant(joined.legs[1].startTime))
    }

    func testMotisStepsReadAsInstructions() {
        XCTAssertEqual("Turn left onto Main Street", stepInstruction(direction: "LEFT", street: "Main Street"))
        XCTAssertEqual("Head along 5 Avenue", stepInstruction(direction: "DEPART", street: "5 Avenue"))
        XCTAssertEqual("Continue", stepInstruction(direction: nil, street: ""))
    }
}

final class PlaceMediaTests: XCTestCase {
    private func place(_ id: String, osmId: String? = nil) -> Place {
        Place(id: id, name: "Cafe", point: LonLat(1, 2), kind: "cafe", osmId: osmId)
    }

    func testServerIdsComeFromTheOpenStreetMapObject() {
        XCTAssertEqual("osm:node:7", serverPlaceId(place("osm:node:7")))
        XCTAssertEqual("osm:way:45", serverPlaceId(place("map:x", osmId: "way/45")))
        XCTAssertNil(serverPlaceId(place("map:x")))
        XCTAssertNil(serverPlaceId(place("map:x", osmId: "area/1")))
    }

    func testServiceKindsFollowTheWebOrder() {
        XCTAssertEqual(.rail, ServiceKind.of(mode: "REGIONAL_RAIL"))
        XCTAssertEqual(.lightRail, ServiceKind.of(mode: "TRAM"))
        XCTAssertEqual(.bus, ServiceKind.of(mode: "COACH"))
        XCTAssertEqual(.other, ServiceKind.of(mode: "SOMETHING"))
        XCTAssertEqual(ServiceKind.allCases.first, .rail)
    }
}
