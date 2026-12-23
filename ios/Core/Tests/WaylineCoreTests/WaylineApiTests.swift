import Foundation
import XCTest
@testable import WaylineCore

final class WaylineApiTests: XCTestCase {
    private var api: WaylineApi!

    override func setUp() {
        api = WaylineApi(serverBase: "https://wayline.test/wayline", session: StubServer.session())
    }

    func testSearchUsesTheWebAppsGeocoder() async throws {
        StubServer.enqueue("""
        [
          {"id":"stop1","name":"City Hall","lat":51.0466,"lon":-114.0577,"type":"STOP","modes":["TRAM"],"areas":[{"name":"Downtown"}]},
          {"id":"a1","name":"Central Library","lat":51.045,"lon":-114.056,"type":"PLACE","category":"library","street":"3 St SE","houseNumber":"800"},
          {"id":"bad","name":"","lat":1,"lon":1,"type":"PLACE"}
        ]
        """)
        let places = try await api.geocode("city", near: LonLat(-114.07, 51.05))
        let request = StubServer.takeRequest()
        XCTAssertEqual("/wayline/api/v1/geocode", request.path)
        XCTAssertEqual("51.050000,-114.070000", request.query("place"))
        XCTAssertEqual("city", request.query("text"))
        XCTAssertEqual(2, places.count)
        XCTAssertEqual("station", places[0].kind)
        XCTAssertEqual(["stop1"], places[0].stopIds)
        XCTAssertEqual("Downtown", places[0].area)
        XCTAssertEqual("library", places[1].kind)
        XCTAssertEqual("800 3 St SE", places[1].address)
    }

    func testSearchTextKeepsPlusAndAmpersand() async throws {
        StubServer.enqueue("[]")
        _ = try await api.geocode("A&W + Tim", near: LonLat(0, 0))
        XCTAssertEqual("A&W + Tim", StubServer.takeRequest().query("text"))
    }

    func testNearbyAddressIgnoresFarMatches() async throws {
        StubServer.enqueue(#"[{"name":"x","lat":51.0,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]"#)
        let near = try await api.nearbyAddress(LonLat(-114.0003, 51.0))
        XCTAssertEqual("12 Main St", near)
        StubServer.enqueue(#"[{"name":"x","lat":51.01,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]"#)
        let far = try await api.nearbyAddress(LonLat(-114.0, 51.0))
        XCTAssertNil(far)
    }

    func testPlansStreetAndTransitTrips() async throws {
        let leg = """
        {"mode":"WALK","duration":300,"distance":400,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z",
         "from":{"name":"A","lat":38.5,"lon":-120.2},"to":{"name":"B","lat":40.7,"lon":-120.95},
         "legGeometry":{"points":"_p~iF~ps|U_ulLnnqC","precision":5,"length":2}}
        """
        let bus = leg.replacingOccurrences(of: "\"WALK\"", with: "\"BUS\"").replacingOccurrences(of: "\"distance\":400,", with: "\"routeShortName\":\"201\",")
        StubServer.enqueue(#"{"direct":[{"duration":300,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z","legs":[\#(leg)]}],"itineraries":[]}"#)
        let walks = try await api.plan(from: LonLat(-120.2, 38.5), to: LonLat(-120.95, 40.7), mode: .walk)
        let walkRequest = StubServer.takeRequest()
        XCTAssertEqual("WALK", walkRequest.query("directModes"))
        XCTAssertEqual("", walkRequest.query("transitModes"))
        XCTAssertEqual(1, walks.count)
        XCTAssertEqual(400, walks[0].distanceMeters)
        XCTAssertNil(walks[0].transitSummary)
        XCTAssertEqual(-120.95, try XCTUnwrap(walks[0].bounds).west, accuracy: 1e-9)

        StubServer.enqueue(#"{"direct":[],"itineraries":[{"duration":900,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:15:00Z","transfers":0,"legs":[\#(leg),\#(bus)]}]}"#)
        let trips = try await api.plan(from: LonLat(-120.2, 38.5), to: LonLat(-120.95, 40.7), mode: .transit)
        XCTAssertEqual("TRANSIT", StubServer.takeRequest().query("transitModes"))
        XCTAssertEqual(1, trips.count)
        XCTAssertEqual("201", trips.first?.transitSummary)
    }

    func testExplainsServerFailures() async {
        StubServer.enqueue("Bad gateway", status: 502, contentType: "text/plain")
        do {
            _ = try await api.plan(from: LonLat(0, 0), to: LonLat(1, 1), mode: .car)
            XCTFail("Expected an error")
        } catch {
            XCTAssertEqual(WaylineError("Directions are unavailable right now."), error as? WaylineError)
        }
        StubServer.enqueue("<html>", contentType: "text/html")
        do {
            _ = try await api.geocode("x", near: LonLat(0, 0))
            XCTFail("Expected an error")
        } catch {
            XCTAssertTrue(error is WaylineError)
        }
    }

    func testFindsTheVersionedMapArchive() async {
        StubServer.enqueue(#"{"version":"1","files":["index.html","maps/fonts/a.pbf","maps/calgary.0123abcd.pmtiles"]}"#)
        let listed = await api.mapArchiveUrl(fallbackArchive: "calgary.pmtiles")
        XCTAssertEqual("https://wayline.test/wayline/maps/calgary.0123abcd.pmtiles", listed)
        StubServer.enqueue("", status: 404, contentType: nil)
        let fallback = await api.mapArchiveUrl(fallbackArchive: "calgary.pmtiles")
        XCTAssertEqual("https://wayline.test/wayline/maps/calgary.pmtiles", fallback)
    }

    func testLoadsNearbyPlacesFromV1PlacesEndpoint() async throws {
        StubServer.enqueue(#"""
        {"source":{"id":"local","name":"Local"},"more":false,"attribution":[],"places":[
            {"id":"osm:node:1","name":"Harbour Cafe","kind":"cafe","lat":49.28,"lon":-123.12},
            {"id":"osm:node:2","name":"harbour cafe","kind":"cafe","lat":49.281,"lon":-123.121},
            {"id":"osm:node:3","name":"City Park","kind":"park","lat":49.29,"lon":-123.13,"area":"West End"}
        ]}
        """#)
        let places = try await api.nearbyPlaces(near: LonLat(-123.12, 49.28), limit: 5)
        let req = StubServer.takeRequest()
        XCTAssertEqual("/wayline/api/wayline/v1/places", req.path)
        XCTAssertEqual("5", req.query("limit"))
        XCTAssertEqual(2, places.count)
        XCTAssertEqual("Harbour Cafe", places[0].name)
        XCTAssertEqual("cafe", places[0].kind)
        XCTAssertEqual("City Park", places[1].name)
        XCTAssertEqual("West End", places[1].area)
    }

    func testFallsBackToReverseGeocodeWhenV1PlacesReturns404() async throws {
        StubServer.enqueue("", status: 404, contentType: nil)
        StubServer.enqueue(#"""
        [
            {"id":"s1","name":"Market Square","lat":51.5,"lon":-0.12,"type":"PLACE","category":"marketplace"},
            {"id":"s2","name":"market square","lat":51.5,"lon":-0.12,"type":"PLACE"},
            {"id":"s3","name":"River Walk","lat":51.501,"lon":-0.119,"type":"PLACE","category":"park"}
        ]
        """#)
        let places = try await api.nearbyPlaces(near: LonLat(-0.12, 51.5), limit: 10)
        XCTAssertEqual("/wayline/api/wayline/v1/places", StubServer.takeRequest().path)
        let fallbackReq = StubServer.takeRequest()
        XCTAssertEqual("/wayline/api/v1/reverse-geocode", fallbackReq.path)
        XCTAssertEqual(2, places.count)
        XCTAssertEqual("Market Square", places[0].name)
        XCTAssertEqual("River Walk", places[1].name)
    }
}
