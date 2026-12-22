import XCTest
@testable import WaylineCore

final class GoodToKnowTests: XCTestCase {
    func testSuppressesSinglePracticalFact() {
        let tags = ["internet_access": "wlan", "internet_access:fee": "no"]
        let details = GoodToKnow.extractPracticalDetails(tags)
        let all = GoodToKnow.allPracticalFacts(Place(id: "1", name: "Solo Cafe", point: LonLat(0, 0), kind: "cafe", practicalDetails: details))
        XCTAssertEqual(1, all.count)
        XCTAssertEqual("Free Wi-Fi", all.first?.text)
        XCTAssertTrue(GoodToKnow.goodToKnowFromTags(tags).isEmpty)
    }

    func testEmitsTwoOrMorePracticalFactsInExpectedOrder() {
        let tags = [
            "parking": "surface",
            "parking:fee": "no",
            "wheelchair": "yes",
            "toilets": "customers",
            "toilets:wheelchair": "yes",
            "reservation": "recommended",
            "payment:visa": "yes",
            "payment:cash": "no",
            "takeaway": "yes",
            "delivery": "no",
            "outdoor_seating": "patio",
            "internet_access": "wlan",
            "internet_access:fee": "no",
            "dog": "outside",
            "smoking": "no",
        ]
        let facts = GoodToKnow.goodToKnowFromTags(tags)
        XCTAssertEqual([
            GoodToKnowKey.parking, .wheelchair, .toilets, .reservation, .payment,
            .takeawayDelivery, .outdoorSeating, .wifi, .dogs, .smoking,
        ], facts.map(\.key))
        XCTAssertEqual([
            "Free surface parking",
            "Wheelchair accessible",
            "Accessible toilets for customers",
            "Reservations recommended",
            "Cards accepted (no cash)",
            "Takeaway · no delivery",
            "Outdoor seating",
            "Free Wi-Fi",
            "Dogs allowed outside",
            "No smoking",
        ], facts.map(\.text))
    }

    func testIgnoresUnknownTagValuesWithoutThrowing() {
        XCTAssertNil(GoodToKnow.extractPracticalDetails([
            "parking": "spaceship",
            "outdoor_seating": "maybe",
            "smoking": "unknown",
        ]))
    }

    func testCashOnlyPaymentFormatsClearly() {
        let facts = GoodToKnow.goodToKnowFromTags([
            "payment:cash": "yes",
            "payment:cards": "no",
            "takeaway": "only",
        ])
        XCTAssertEqual(["Cash only", "Takeaway only"], facts.map(\.text))
    }
}
