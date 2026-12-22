import Foundation
import XCTest
@testable import WaylineCore

final class OsmDetailsTests: XCTestCase {
    private var api: OsmApi!

    override func setUp() {
        api = OsmApi(baseUrl: "https://osm.test/", session: StubServer.session(), userAgent: "Wayline-Test")
    }

    func testParsesFullAddressContactAndPracticalDetailsFromTags() {
        let details = placeDetailsFromTags([
            "addr:housenumber": "200",
            "addr:street": "Barclay Parade SW",
            "addr:unit": "102",
            "addr:city": "Calgary",
            "addr:province": "AB",
            "opening_hours": "Mo-Fr 07:00-18:00",
            "wheelchair": "limited",
            "contact:phone": "+1 403 555 0100",
            "website": "https://example.org",
            "cuisine": "coffee_shop",
            "internet_access": "wlan",
            "internet_access:fee": "no",
        ], osmId: "node/1234")
        XCTAssertEqual("node/1234", details.osmId)
        XCTAssertEqual("200 Barclay Parade SW, Unit 102, Calgary, AB", details.address)
        XCTAssertEqual("Mo-Fr 07:00-18:00", details.openingHours)
        XCTAssertEqual("limited", details.wheelchair)
        XCTAssertEqual("+1 403 555 0100", details.phone)
        XCTAssertEqual("https://example.org", details.website)
        let facts = GoodToKnow.allPracticalFacts(Place(
            id: "1", name: "Roastery", point: LonLat(0, 0), kind: "cafe",
            wheelchair: details.wheelchair, practicalDetails: details.practicalDetails
        ))
        XCTAssertEqual("Free Wi-Fi", facts.last?.text)
    }

    func testFetchesByOsmIdWhenKnown() async {
        StubServer.enqueue("""
        {
          "elements": [
            {
              "type": "node",
              "id": 42,
              "lat": 51.045,
              "lon": -114.057,
              "tags": {
                "name": "Example Cafe",
                "opening_hours": "Mo-Su 08:00-19:00",
                "phone": "+1-555-0199"
              }
            }
          ]
        }
        """)
        let details = await api.fetchDetails(Place(id: "motis:1", name: "Example Cafe", point: LonLat(-114.057, 51.045), kind: "cafe", osmId: "node/42"))
        XCTAssertEqual("/api/0.6/node/42.json", StubServer.takeRequest().path)
        XCTAssertEqual("Mo-Su 08:00-19:00", details?.openingHours)
        XCTAssertEqual("+1-555-0199", details?.phone)
    }

    func testMatchesTappedMapPoiViaBboxByNormalizedNameAndNearestWayCentroid() async {
        StubServer.enqueue("""
        {
          "elements": [
            { "type": "node", "id": 1, "lat": 48.85660, "lon": 2.35220 },
            { "type": "node", "id": 2, "lat": 48.85662, "lon": 2.35224 },
            {
              "type": "node",
              "id": 3,
              "lat": 48.85670,
              "lon": 2.35230,
              "tags": { "name": "Other Shop", "opening_hours": "Mo-Fr 10:00-18:00" }
            },
            {
              "type": "way",
              "id": 99,
              "nodes": [1, 2],
              "tags": {
                "name": "Café Lumière",
                "wheelchair": "yes",
                "outdoor_seating": "yes",
                "website": "https://lumiere.example"
              }
            }
          ]
        }
        """)
        let details = await api.fetchDetails(Place(id: "map:99", name: "Cafe Lumiere", point: LonLat(2.35222, 48.85661), kind: "cafe"))
        XCTAssertEqual("/api/0.6/map.json", StubServer.takeRequest().path)
        XCTAssertEqual("way/99", details?.osmId)
        XCTAssertEqual("yes", details?.wheelchair)
        XCTAssertEqual("https://lumiere.example", details?.website)
    }

    func testReturnsNilOnHttpErrorWithoutThrowing() async {
        StubServer.enqueue("", status: 503, contentType: nil)
        let details = await api.fetchDetails(Place(id: "map:1", name: "Quiet Library", point: LonLat(13.405, 52.52), kind: "library"))
        XCTAssertNil(details)
    }

    func testNormalizesNamesWithoutAccentsOrPunctuation() {
        XCTAssertEqual("cafe lumiere", OsmApi.normalizeName("  Café — Lumière! "))
        XCTAssertEqual("", OsmApi.normalizeName(nil))
    }
}
