import Foundation
import XCTest
@testable import WaylineCore

final class DeparturesTests: XCTestCase {
    private var api: WaylineApi!

    override func setUp() {
        api = WaylineApi(serverBase: "https://wayline.test/", session: StubServer.session(), userAgent: "Wayline-Test")
    }

    func testAsksForAllOfAStationsStopsAtOnce() async throws {
        StubServer.enqueue(Self.board)
        let departures = try await api.departures(
            Place(id: "stop", name: "Central", point: LonLat(2.35, 48.85), kind: "station", stopIds: ["a_1", "a_2"])
        )
        let request = StubServer.takeRequest()
        XCTAssertEqual("/api/wayline/v1/transit/departures", request.url?.path)
        let items = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(["a_1", "a_2"], items.filter { $0.name == "stop" }.map(\.value))
        XCTAssertNil(request.query("lat"))

        XCTAssertEqual(["1", "7"], departures.map(\.lineName))
        let tram = departures[0]
        XCTAssertEqual("Harbour", tram.headsign)
        XCTAssertEqual("Platform 3", tram.platform?.label)
        XCTAssertEqual("#0055aa", tram.colors?.background)
        XCTAssertEqual("Europe/Paris", tram.timeZone)
        XCTAssertTrue(tram.realTime)
        XCTAssertFalse(tram.isCancelled)
        XCTAssertEqual("2026-12-14T18:05:00Z", tram.time)
    }

    func testShowsWhenACancelledDepartureWasDue() async throws {
        StubServer.enqueue(Self.board)
        let bus = try await api.departures(
            Place(id: "stop", name: "Central", point: LonLat(2.35, 48.85), kind: "station", stopIds: ["a_1"])
        )[1]
        XCTAssertTrue(bus.isCancelled)
        XCTAssertEqual("2026-12-14T18:10:00Z", bus.time)
        XCTAssertNil(bus.platform)
    }

    func testAsksAroundThePlaceWhenStopIdsAreMissing() async throws {
        StubServer.enqueue(#"{"departures": []}"#)
        let result = try await api.departures(Place(id: "map:stop", name: "Central Stop", point: LonLat(2.35, 48.85), kind: "bus_stop"))
        XCTAssertTrue(result.isEmpty)
        let request = StubServer.takeRequest()
        XCTAssertEqual("48.850000", request.query("lat"))
        XCTAssertEqual("2.350000", request.query("lon"))
        XCTAssertEqual("bus", request.query("kind"))
        XCTAssertNil(request.query("stop"))
    }

    func testExplainsAMissingBoard() async throws {
        StubServer.enqueue("", status: 503)
        do {
            _ = try await api.departures(Place(id: "map:stop", name: "Central Stop", point: LonLat(2.35, 48.85), kind: "station"))
            XCTFail("Expected an error")
        } catch let error as WaylineError {
            XCTAssertEqual("Transit departures are unavailable right now.", error.message)
        }
    }

    private static let board = """
    {
      "stop_ids": ["a_1", "a_2"], "time_zone": "Europe/Paris", "has_real_time": true, "line_groups": [],
      "departures": [
        {
          "trip_id": "t1", "mode": "TRAM", "kind": "light-rail", "line_id": "1", "line_name": "1", "headsign": "Harbour",
          "stop_name": "Central", "departure": "2026-12-14T18:05:00Z", "scheduled_departure": "2026-12-14T18:01:00Z",
          "time_zone": "Europe/Paris", "real_time": true, "cancelled": false, "trip_cancelled": false,
          "platform": { "label": "Platform 3", "changed_from": "Platform 2" },
          "colors": { "background": "#0055aa", "text": "#ffffff" }
        },
        {
          "trip_id": "t2", "mode": "BUS", "kind": "bus", "line_id": "7", "line_name": "7", "headsign": "",
          "stop_name": "Central", "departure": "2026-12-14T18:12:00Z", "scheduled_departure": "2026-12-14T18:10:00Z",
          "real_time": true, "cancelled": false, "trip_cancelled": true
        }
      ]
    }
    """
}
