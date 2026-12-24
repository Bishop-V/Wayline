import Foundation
import XCTest
@testable import WaylineCore

final class SearchTests: XCTestCase {
    func testRecentSearchesAddDedupeCapRemoveAndClear() {
        var list: [RecentSearch] = []
        list = RecentSearches.add(list, item: RecentSearch(id: "1", query: "Coffee", timestampMs: 1))
        list = RecentSearches.add(list, item: RecentSearch(id: "2", query: "coffee", timestampMs: 2))
        XCTAssertEqual(1, list.count)
        XCTAssertEqual("2", list[0].id)

        list = RecentSearches.add(list, item: RecentSearch(id: "3", query: "Central Park", placeId: "osm:way:10", timestampMs: 3))
        list = RecentSearches.add(list, item: RecentSearch(id: "4", query: "Central Park NY", placeId: "osm:way:10", timestampMs: 4))
        XCTAssertEqual(2, list.count)
        XCTAssertEqual("4", list[0].id)

        for i in 1...20 {
            list = RecentSearches.add(list, item: RecentSearch(id: "q\(i)", query: "Place \(i)", timestampMs: Int64(i)))
        }
        XCTAssertEqual(RecentSearches.maxItems, list.count)
        XCTAssertEqual("Place 20", list[0].query)

        let decoded = RecentSearches.decode(RecentSearches.encode(list))
        XCTAssertEqual(list, decoded)

        let removed = RecentSearches.remove(list, id: "q20")
        XCTAssertEqual(RecentSearches.maxItems - 1, removed.count)
        XCTAssertTrue(RecentSearches.clear().isEmpty)
    }

    func testSearchFilterPreservesServerOrderAndAppliesSupportedFilters() {
        let openCafe = Place(
            id: "1", name: "Alpha Cafe", point: LonLat(2.35, 48.85), kind: "cafe",
            openingHours: "Mo-Su 07:00-20:00", rating: 4.6, priceLevel: 2
        )
        let closedCafe = Place(
            id: "2", name: "Beta Cafe", point: LonLat(2.36, 48.85), kind: "cafe",
            openingHours: "Mo-Su 07:00-11:00", rating: 4.8, priceLevel: 1
        )
        let priceyBistro = Place(
            id: "3", name: "Gamma Bistro", point: LonLat(2.37, 48.85), kind: "restaurant",
            openingHours: "24/7", rating: 3.9, priceLevel: 4
        )
        let input = [openCafe, closedCafe, priceyBistro]
        let now = parseInstant("2026-12-14T14:00:00Z")!
        let utc = TimeZone(secondsFromGMT: 0)!

        let openOnly = SearchFilter(openNow: true).apply(input, now: now) { _ in utc }
        XCTAssertEqual(["1", "3"], openOnly.map(\.id))

        let highRated = SearchFilter(minRating: 4.5).apply(input, now: now) { _ in utc }
        XCTAssertEqual(["1", "2"], highRated.map(\.id))

        let budget = SearchFilter(maxPrice: 2).apply(input, now: now) { _ in utc }
        XCTAssertEqual(["1", "2"], budget.map(\.id))

        let cafes = SearchFilter(category: "cafe").apply(input, now: now) { _ in utc }
        XCTAssertEqual(["1", "2"], cafes.map(\.id))

        XCTAssertEqual([1, 2, 4], SearchFilter.availablePrices(input))
        XCTAssertTrue(SearchFilter.hasRatings(input))
        XCTAssertEqual(["cafe", "restaurant"], SearchFilter.availableCategories(input))
        XCTAssertEqual(2, SearchFilter(openNow: true, maxPrice: 2).activeCount)
        XCTAssertTrue(SearchFilter(openNow: true).clear().isEmpty)
    }

    func testSearchAreaPromptTriggersAfterMovingOrZooming() {
        let start = LonLat(10.0, 45.0)
        XCTAssertFalse(SearchAreaPrompt.shouldShow(searchCenter: nil, currentCenter: start))
        XCTAssertFalse(SearchAreaPrompt.shouldShow(searchCenter: start, currentCenter: LonLat(10.0005, 45.0005), searchZoom: 14, currentZoom: 14))
        XCTAssertTrue(SearchAreaPrompt.shouldShow(searchCenter: start, currentCenter: LonLat(10.02, 45.0), searchZoom: 14, currentZoom: 14))
        XCTAssertTrue(SearchAreaPrompt.shouldShow(searchCenter: start, currentCenter: start, searchZoom: 12, currentZoom: 14))
    }

    func testApiSearchUsesV1PreservesOrderAndWorldwideResults() async throws {
        let api = WaylineApi(serverBase: "https://wayline.test/wayline", session: StubServer.session())
        StubServer.enqueue("""
        {
          "results": [
            {"id":"osm:node:10","type":"place","name":"Local Roasters","kind":"cafe","lat":48.85,"lon":2.35,"areas":["Marais","Paris"],"found_in":"local"},
            {"id":"osm:node:20","type":"place","name":"Tokyo Roasters","kind":"cafe","lat":35.68,"lon":139.76,"areas":["Chiyoda","Tokyo"],"found_in":"worldwide"}
          ]
        }
        """)
        let results = try await api.search("roasters", near: LonLat(2.35, 48.85), category: "coffee")
        let req = StubServer.takeRequest()
        XCTAssertEqual("/wayline/api/wayline/v1/search", req.path)
        XCTAssertEqual("roasters", req.query("q"))
        XCTAssertEqual("coffee", req.query("category"))
        XCTAssertEqual(["Local Roasters", "Tokyo Roasters"], results.map(\.name))
        XCTAssertEqual("node/10", results[0].osmId)
        XCTAssertFalse(results[0].foundWorldwide)
        XCTAssertTrue(results[1].foundWorldwide)
        XCTAssertEqual("Chiyoda, Tokyo", results[1].area)
    }

    func testApiSuggestFallsBackToGeocodeWhenV1Unavailable() async throws {
        let api = WaylineApi(serverBase: "https://wayline.test/wayline", session: StubServer.session())
        StubServer.enqueue("", status: 404)
        StubServer.enqueue(#"[{"id":"g1","name":"Harbour Park","lat":49.28,"lon":-123.12,"type":"PLACE","category":"park"}]"#)
        let suggestions = try await api.suggest("harbour", near: LonLat(-123.12, 49.28))
        XCTAssertEqual("/wayline/api/wayline/v1/search/suggest", StubServer.takeRequest().path)
        XCTAssertEqual("/wayline/api/v1/geocode", StubServer.takeRequest().path)
        XCTAssertEqual(1, suggestions.count)
        XCTAssertEqual("Harbour Park", suggestions[0].name)
    }

    func testABusyServerIsReportedInsteadOfAskingElsewhere() async throws {
        let api = WaylineApi(serverBase: "https://wayline.test/wayline", session: StubServer.session())
        StubServer.enqueue("", status: 429)
        // Would answer if the app asked the old search.
        StubServer.enqueue("[]")
        do {
            _ = try await api.search("harbour", near: LonLat(-123.12, 49.28))
            XCTFail("expected an error")
        } catch let error as WaylineError {
            XCTAssertEqual("The server is busy. Try again in a moment.", error.message)
        }
        let request = StubServer.takeRequest()
        XCTAssertEqual("/wayline/api/wayline/v1/search", request.path)
    }

    func testAHouseNumberWorkedOutFromItsNeighboursIsMarked() async throws {
        let api = WaylineApi(serverBase: "https://wayline.test/wayline", session: StubServer.session())
        StubServer.enqueue(#"{"results":[{"id":"x","type":"address","name":"14 Rua Nova","lat":41.14,"lon":-8.61,"areas":["Porto"],"found_in":"local","estimated":true}]}"#)
        let found = try await api.search("14 rua nova", near: nil)
        XCTAssertEqual("Approximate location · Porto", found[0].subtitle)
    }
}
