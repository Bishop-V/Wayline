import XCTest
@testable import WaylineCore

final class SavedListsTests: XCTestCase {
    private func place(_ n: Int) -> Place {
        Place(id: "osm:node:\(n)", name: "Place \(n)", point: LonLat(Double(n) / 10, Double(n) / 10), kind: "cafe", osmId: "node/\(n)")
    }

    func testStartsWithTheWebAppsFourStarterLists() {
        let state = SavedListRules.read(nil, now: 1000)
        XCTAssertEqual(state.lists.map(\.name), ["Favourites", "Want to go", "Trips", "Saved places"])
        XCTAssertEqual(state.lists.map(\.icon), ["heart", "flag", "luggage", "bookmark"])
        XCTAssertTrue(state.lists.allSatisfy { $0.entries.isEmpty && $0.shown && $0.starter != nil })
    }

    func testSavingTogglesAndNewestComesFirst() {
        var state = SavedListRules.read(nil, now: 1000)
        state = SavedListRules.togglePlace(state, "favourites", place(1), now: 2000)
        state = SavedListRules.togglePlace(state, "favourites", place(2), now: 3000)
        XCTAssertEqual(SavedListRules.places(SavedListRules.listById(state, "favourites")!).map(\.name), ["Place 2", "Place 1"])
        XCTAssertEqual(SavedListRules.listsWith(state, place(1)).map(\.name), ["Favourites"])
        // The same place found another way (its id differs, its OpenStreetMap feature doesn't) is the same place.
        var sameFromTiles = place(1)
        sameFromTiles.id = "tile:1"
        state = SavedListRules.togglePlace(state, "favourites", sameFromTiles, now: 4000)
        XCTAssertEqual(SavedListRules.places(SavedListRules.listById(state, "favourites")!).map(\.name), ["Place 2"])
    }

    func testNewListsTakeColoursInTurnAndStarterListsCantBeDeleted() {
        let start = SavedListRules.read(nil, now: 1000)
        XCTAssertNil(SavedListRules.createList(start, name: "   "))
        let (one, first) = SavedListRules.createList(start, name: "  Coffee   spots ")!
        let (two, second) = SavedListRules.createList(one, name: "Hikes")!
        XCTAssertEqual(first.name, "Coffee spots")
        XCTAssertEqual(first.icon, "bookmark")
        XCTAssertEqual(first.color, SavedListRules.listColors[0])
        XCTAssertEqual(second.color, SavedListRules.listColors[1])
        XCTAssertEqual(SavedListRules.deleteList(two, "favourites").lists.count, 6)
        XCTAssertEqual(SavedListRules.deleteList(two, first.id).lists.count, 5)
        XCTAssertEqual(SavedListRules.listById(SavedListRules.renameList(two, "favourites", name: "Faves"), "favourites")?.name, "Faves")
    }

    func testKeepsTheWebAppsShapeAndFieldsItDoesntUse() throws {
        let web = """
        {"version":1,"lists":[{"id":"favourites","name":"Best","description":"","icon":"heart","color":"#c2185b",
        "shown":false,"starter":"favourites","entries":[{"place":{"id":"osm:node:5","osm":"node/5","name":"Cafe",
        "point":[-114.07,51.05],"kind":"cafe","hours":"Mo-Fr 08:00-17:00"},"savedAt":1700000000000,"note":"Window seat"}]},
        {"id":"list-x","name":"Snacks","icon":"🍩","color":"#0e7490","entries":[{"place":{"id":"bad"}}]}]}
        """
        let state = SavedListRules.read(Data(web.utf8), now: 1000)
        XCTAssertEqual(state.lists.map(\.name), ["Best", "Want to go", "Trips", "Saved places", "Snacks"])
        let best = state.lists[0]
        XCTAssertFalse(best.shown)
        XCTAssertEqual(best.entries[0].note, "Window seat")
        XCTAssertEqual(best.entries[0].savedAt, 1_700_000_000_000)
        XCTAssertEqual(SavedListRules.places(best)[0].osmId, "node/5")
        XCTAssertEqual(state.lists[4].icon, "🍩")
        XCTAssertTrue(state.lists[4].entries.isEmpty)
        let again = SavedListRules.read(SavedListRules.encode(state), now: 2000)
        XCTAssertEqual(again, state)
        XCTAssertEqual(again.lists[0].entries[0].place["hours"], .string("Mo-Fr 08:00-17:00"))
    }

    func testPinsComeFromShownListsOncePerPlaceWithTheFirstListsLook() {
        var state = SavedListRules.read(nil, now: 1000)
        state = SavedListRules.togglePlace(state, "want-to-go", place(1), now: 2000)
        state = SavedListRules.togglePlace(state, "trips", place(1), now: 2000)
        state = SavedListRules.togglePlace(state, "trips", place(2), now: 2000)
        state = SavedListRules.setShown(state, "want-to-go", false)
        let pins = SavedListRules.shownPins(state)
        XCTAssertEqual(pins.map(\.place.name), ["Place 2", "Place 1"])
        XCTAssertTrue(pins.allSatisfy { $0.icon == "luggage" && $0.listName == "Trips" })
    }

    func testRecognisesEmojiAndDrawnIcons() {
        XCTAssertTrue(SavedListRules.validIcon("heart"))
        XCTAssertTrue(SavedListRules.validIcon("🏔️"))
        XCTAssertFalse(SavedListRules.validIcon("hearts"))
        XCTAssertFalse(SavedListRules.validIcon(""))
        XCTAssertNotNil(SavedListRules.placeJSON(place(3))["osm"])
        XCTAssertEqual(SavedListRules.placeKey(id: "osm:way:7", osm: nil), "way/7")
        XCTAssertEqual(SavedListRules.placeKey(id: "pin:1,2", osm: nil), "pin:1,2")
    }

    func testRecentPlacesAreThoseThatPointAtAPlace() {
        let recents = [
            RecentSearch(id: "a", query: "coffee"),
            RecentSearch(id: "b", query: "Cafe", placeId: "osm:node:1", lat: 51, lon: -114),
        ]
        XCTAssertEqual(recentPlaces(recents).map(\.id), ["b"])
    }
}
