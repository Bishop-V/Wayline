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

    func testNearbyAddressComesFromTheServersOwnData() async throws {
        StubServer.enqueue(#"{"covered":true,"areas":["Porto"],"address":{"id":"osm:node:5","type":"address","name":"12 Rua Nova","lat":41.14,"lon":-8.61,"areas":[],"found_in":"local","distance_m":9}}"#)
        let found = try await api.nearbyAddress(LonLat(-8.612347, 41.143219))
        XCTAssertEqual("12 Rua Nova", found)
        let request = StubServer.takeRequest()
        XCTAssertEqual("/wayline/api/wayline/v1/reverse", request.path)
        XCTAssertEqual("41.14322", request.query("lat"))
        XCTAssertEqual("-8.61235", request.query("lon"))
        StubServer.enqueue(#"{"covered":true,"areas":[],"address":{"id":"x","type":"address","name":"14 Rua Nova","lat":41.14,"lon":-8.61,"areas":[],"found_in":"local","estimated":true,"distance_m":9}}"#)
        let estimated = try await api.nearbyAddress(LonLat(-8.61, 41.14))
        XCTAssertEqual("Near 14 Rua Nova", estimated)
        StubServer.enqueue(#"{"covered":true,"areas":[]}"#)
        let nothing = try await api.nearbyAddress(LonLat(-8.61, 41.14))
        XCTAssertNil(nothing)
    }

    func testNearbyAddressUsesTheOldLookupOnlyWithoutSearchData() async throws {
        StubServer.enqueue(#"{"covered":false,"areas":[]}"#)
        StubServer.enqueue(#"[{"name":"x","lat":51.0,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]"#)
        let found = try await api.nearbyAddress(LonLat(-114.0003, 51.0))
        XCTAssertEqual("12 Main St", found)
        _ = StubServer.takeRequest()
        XCTAssertEqual("/wayline/api/v1/reverse-geocode", StubServer.takeRequest().path)
        StubServer.enqueue("{}", status: 503)
        do {
            _ = try await api.nearbyAddress(LonLat(-114.0003, 51.0))
            XCTFail("a server in trouble is not a server without the module")
        } catch is WaylineError {}
    }

    func testPlaceDetailsComeFromTheServer() async throws {
        StubServer.enqueue(#"{"id":"osm:way:7","name":"Casa do Mar","kind":"restaurant","address":"3 Rua do Cais, Porto","tags":{"opening_hours":"Mo-Su 12:00-22:00","phone":"+351 1","wheelchair":"yes"}}"#)
        let place = Place(id: "osm:way:7", name: "Casa do Mar", point: LonLat(-8.61, 41.14), kind: "restaurant")
        let details = await api.placeDetails(place)
        XCTAssertEqual("/wayline/api/wayline/v1/places/osm:way:7", StubServer.takeRequest().path)
        XCTAssertEqual("way/7", details?.osmId)
        XCTAssertEqual("3 Rua do Cais, Porto", details?.address)
        XCTAssertEqual("Mo-Su 12:00-22:00", details?.openingHours)
        XCTAssertEqual("+351 1", details?.phone)
        StubServer.enqueue("", status: 404)
        let missing = await api.placeDetails(place)
        XCTAssertNil(missing)
    }

    func testATappedMapLabelIsFoundByNameCloseBy() async throws {
        let label = Place(id: "map:9", name: "Café Central", point: LonLat(-8.61, 41.14), kind: "cafe")
        StubServer.enqueue(#"""
        {"results":[
            {"id":"osm:node:1","type":"place","name":"Cafe Central","kind":"cafe","lat":41.2,"lon":-8.61,"areas":[],"found_in":"local"},
            {"id":"osm:node:2","type":"place","name":"Cafe Central","kind":"cafe","lat":41.1401,"lon":-8.61,"areas":[],"found_in":"local"},
            {"id":"osm:node:3","type":"place","name":"Central","kind":"bar","lat":41.14,"lon":-8.61,"areas":[],"found_in":"local"}
        ]}
        """#)
        StubServer.enqueue(#"{"id":"osm:node:2","tags":{"cuisine":"coffee_shop"}}"#)
        let details = await api.placeDetails(label)
        XCTAssertEqual("Café Central", StubServer.takeRequest().query("q"))
        XCTAssertEqual("/wayline/api/wayline/v1/places/osm:node:2", StubServer.takeRequest().path)
        XCTAssertEqual("node/2", details?.osmId)
        XCTAssertEqual("coffee_shop", details?.cuisine)
        StubServer.enqueue(#"{"results":[]}"#)
        let missing = await api.placeDetails(label)
        XCTAssertNil(missing)
    }

    func testNearbyAddressIgnoresFarMatches() async throws {
        StubServer.enqueue("", status: 404)
        StubServer.enqueue(#"[{"name":"x","lat":51.0,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]"#)
        let near = try await api.nearbyAddress(LonLat(-114.0003, 51.0))
        XCTAssertEqual("12 Main St", near)
        StubServer.enqueue("", status: 404)
        StubServer.enqueue(#"[{"name":"x","lat":51.01,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]"#)
        let far = try await api.nearbyAddress(LonLat(-114.0, 51.0))
        XCTAssertNil(far)
    }

    func testPlansStreetTrips() async throws {
        let leg = """
        {"mode":"WALK","duration":300,"distance":400,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z",
         "from":{"name":"A","lat":38.5,"lon":-120.2},"to":{"name":"B","lat":40.7,"lon":-120.95},
         "legGeometry":{"points":"_p~iF~ps|U_ulLnnqC","precision":5,"length":2}}
        """
        StubServer.enqueue(#"{"direct":[{"duration":300,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z","legs":[\#(leg)]}],"itineraries":[]}"#)
        let walks = try await api.plan(from: LonLat(-120.2, 38.5), to: LonLat(-120.95, 40.7), mode: .walk)
        let walkRequest = StubServer.takeRequest()
        XCTAssertEqual("WALK", walkRequest.query("directModes"))
        XCTAssertEqual("", walkRequest.query("transitModes"))
        XCTAssertEqual(1, walks.count)
        XCTAssertEqual(400, walks[0].distanceMeters)
        XCTAssertNil(walks[0].transitSummary)
        XCTAssertEqual(-120.95, try XCTUnwrap(walks[0].bounds).west, accuracy: 1e-9)
    }

    func testPlansTransitTripsThroughTheServer() async throws {
        StubServer.enqueue("""
        {"answered_by":"transitous","providers":[],"source":{"id":"x","name":"X"},"trips":[{
          "duration_s":900,"start_time":"2026-12-10T20:00:00Z","end_time":"2026-12-10T20:15:00Z","transfers":0,
          "start_time_zone":"Europe/London","end_time_zone":"Europe/Paris","legs":[
            {"mode":"WALK","duration_s":300,"distance_m":400,"start_time":"2026-12-10T20:00:00Z","end_time":"2026-12-10T20:05:00Z",
             "from":{"name":"A","location":[-120.2,38.5]},"to":{"name":"B","location":[-120.95,40.7]},"shape":"",
             "steps":[{"direction":"slightly-left","street_name":"Main St","distance_m":400,"location":[-120.2,38.5]}]},
            {"mode":"BUS","duration_s":600,"start_time":"2026-12-10T20:05:00Z","end_time":"2026-12-10T20:15:00Z","line_name":"201",
             "headsign":"Harbour","agency_name":"City Transit","colors":{"background":"#0055aa","text":"#ffffff"},
             "from":{"name":"B","location":[-120.95,40.7],"track":"4","time_zone":"Europe/London"},"to":{"name":"C","location":[-120.2,38.5]},
             "intermediate_stops":[{"name":"B2","location":[-120.5,39]}],"shape":"_izlhA~rlgdF_{geC~ywl@"}
          ]}]}
        """)
        let trips = try await api.plan(
            from: LonLat(-120.2, 38.5), to: LonLat(-120.95, 40.7), mode: .transit, departAt: parseInstant("2026-12-10T19:55:00Z")
        )
        let trip = try XCTUnwrap(trips.first)
        let request = StubServer.takeRequest()
        XCTAssertEqual("POST", request.httpMethod)
        XCTAssertEqual("/wayline/api/wayline/v1/trips", request.path)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.sentBody) as? NSDictionary)
        XCTAssertEqual([
            "from": [-120.2, 38.5], "to": [-120.95, 40.7], "timing": ["kind": "depart", "time": "2026-12-10T19:55:00Z"],
        ] as NSDictionary, body)
        XCTAssertEqual(1, trips.count)
        XCTAssertEqual("201", trip.transitSummary)
        XCTAssertEqual(900, trip.duration)
        XCTAssertEqual("Europe/London", trip.startTimeZone)
        XCTAssertEqual("Europe/Paris", trip.endTimeZone)
        XCTAssertTrue(trip.fromTransitous)
        XCTAssertEqual("City Transit", trip.legs[1].agencyName)
        XCTAssertEqual("#0055aa", trip.legs[1].routeColor)
        XCTAssertEqual(TripStop(name: "B", point: LonLat(-120.95, 40.7), track: "4", timeZone: "Europe/London"), trip.legs[1].from)
        XCTAssertEqual(2, trip.legs[1].stopCount)
        XCTAssertEqual([TripStep(instruction: "Bear left onto Main St", distance: 400, location: LonLat(-120.2, 38.5))], trip.legs[0].steps)
        XCTAssertEqual(2, trip.legs[1].line.count)

        StubServer.enqueue(#"{"answered_by":"local","trips":[]}"#)
        let arrive = TripTiming.arriveBy(try XCTUnwrap(parseInstant("2026-12-10T21:00:00Z")))
        let none = try await api.plan(
            from: LonLat(-120.2, 38.5), to: LonLat(-120.95, 40.7), mode: .transit, timing: arrive, options: TripOptions(wheelchair: true)
        )
        XCTAssertTrue(none.isEmpty)
        let arrival = try XCTUnwrap(JSONSerialization.jsonObject(with: StubServer.takeRequest().sentBody) as? NSDictionary)
        XCTAssertEqual([
            "from": [-120.2, 38.5], "to": [-120.95, 40.7], "timing": ["kind": "arrive", "time": "2026-12-10T21:00:00Z"],
            "preference": "accessible",
        ] as NSDictionary, arrival)
    }

    func testExplainsWhyThereAreNoTransitTrips() async {
        func message() async -> String? {
            do {
                _ = try await api.plan(from: LonLat(0, 0), to: LonLat(1, 1), mode: .transit)
                return nil
            } catch {
                return (error as? WaylineError)?.message
            }
        }
        StubServer.enqueue(#"{"title":"Too many requests","status":429,"detail":"Too many trips from here."}"#, status: 429)
        let limited = await message()
        XCTAssertEqual("Too many trips from here.", limited)
        StubServer.enqueue(#"{"title":"Bad request","status":400,"detail":"x"}"#, status: 400)
        let refused = await message()
        XCTAssertEqual("The server couldn't use these places.", refused)
        StubServer.enqueue("", status: 404, contentType: nil)
        let missing = await message()
        XCTAssertEqual("Transit directions are unavailable right now.", missing)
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

    func testNormalizesDeviceLanguageTags() {
        XCTAssertEqual("fr-CA", normalizeLanguageTag("fr-CA"))
        XCTAssertEqual("en-US", normalizeLanguageTag("en_US"))
        XCTAssertEqual("pt-PT", normalizeLanguageTag("pt-pt"))
        XCTAssertEqual("zh-Hant-TW", normalizeLanguageTag("zh_hant_tw"))
        XCTAssertEqual("en-US", normalizeLanguageTag("en_US@calendar=gregorian"))
        XCTAssertEqual("en-US", normalizeLanguageTag(""))
        XCTAssertEqual("en-US", normalizeLanguageTag("invalid language!"))
        XCTAssertEqual("en-US", normalizeLanguageTag(nil))
    }
}
