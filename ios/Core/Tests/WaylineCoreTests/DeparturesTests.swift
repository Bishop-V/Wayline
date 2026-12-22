import Foundation
import XCTest
@testable import WaylineCore

final class DeparturesTests: XCTestCase {
    private var api: WaylineApi!

    override func setUp() {
        api = WaylineApi(serverBase: "https://wayline.test/", session: StubServer.session(), userAgent: "Wayline-Test")
    }

    func testQueriesStopIdsDedupesAndSortsChronologically() async throws {
        StubServer.enqueue("""
        {
          "stopTimes": [
            {
              "place": { "name": "City Hall", "departure": "2026-12-14T18:15:00Z", "track": "2" },
              "mode": "TRAM",
              "realTime": true,
              "cancelled": false,
              "headsign": "Saddletowne",
              "routeShortName": "202",
              "routeColor": "0055AA",
              "tripId": "t2"
            },
            {
              "place": { "name": "City Hall", "scheduledDeparture": "2026-12-14T18:05:00Z" },
              "mode": "TRAM",
              "realTime": false,
              "headsign": "Tuscany",
              "routeShortName": "201",
              "tripId": "t1"
            }
          ]
        }
        """)
        StubServer.enqueue("""
        {
          "stopTimes": [
            {
              "place": { "name": "City Hall", "departure": "2026-12-14T18:15:00Z", "track": "2" },
              "mode": "TRAM",
              "realTime": true,
              "headsign": "Saddletowne",
              "routeShortName": "202",
              "tripId": "t2"
            }
          ]
        }
        """)
        let departures = try await api.departures(Place(
            id: "motis:stop", name: "City Hall", point: LonLat(-114.058, 51.046), kind: "station", stopIds: ["S1", "S2"]
        ))
        let first = StubServer.takeRequest()
        let second = StubServer.takeRequest()
        XCTAssertEqual("S1", first.query("stopId"))
        XCTAssertEqual("0", first.query("radius"))
        XCTAssertEqual("S2", second.query("stopId"))
        XCTAssertEqual(2, departures.count)
        XCTAssertEqual("201", departures[0].routeShortName)
        XCTAssertEqual("202", departures[1].routeShortName)
        XCTAssertTrue(departures[1].realTime)
        XCTAssertEqual("2", departures[1].place.platform)
    }

    func testFallsBackToCenterAnd100mRadiusWhenStopIdsMissing() async throws {
        StubServer.enqueue(#"{"stopTimes": []}"#)
        let result = try await api.departures(Place(id: "map:stop", name: "Central Stop", point: LonLat(2.35, 48.85), kind: "bus_stop"))
        XCTAssertTrue(result.isEmpty)
        let request = StubServer.takeRequest()
        XCTAssertEqual("48.850000,2.350000", request.query("center"))
        XCTAssertEqual("100", request.query("radius"))
    }
}
