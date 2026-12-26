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

    func testCreatesAndEditsListsWithIconColorAndDescription() {
        let start = SavedListRules.read(nil, now: 1000)
        let (createdState, list) = SavedListRules.createList(
            start, name: "Weekend", icon: "☕", color: "#0e7490", description: "Best spots", now: 2000
        )!
        XCTAssertEqual(list.name, "Weekend")
        XCTAssertEqual(list.icon, "☕")
        XCTAssertEqual(list.color, "#0e7490")
        XCTAssertEqual(list.description, "Best spots")

        let edited = SavedListRules.editList(
            createdState, list.id, name: "Morning spots", description: "Quiet cafes", icon: "coffee", color: "#7c3aed"
        )
        let updated = SavedListRules.listById(edited, list.id)!
        XCTAssertEqual(updated.name, "Morning spots")
        XCTAssertEqual(updated.description, "Quiet cafes")
        XCTAssertEqual(updated.icon, "coffee")
        XCTAssertEqual(updated.color, "#7c3aed")

        let starterEdited = SavedListRules.editList(
            edited, "favourites", name: "Top picks", description: "Always good", icon: "star", color: "#c2185b"
        )
        let fav = SavedListRules.listById(starterEdited, "favourites")!
        XCTAssertEqual(fav.starter, "favourites")
        XCTAssertEqual(fav.name, "Top picks")
        XCTAssertEqual(fav.icon, "star")
    }

    func testFindsNearbyAndRecentlySavedPlacesAndFiltersRecents() {
        let origin = LonLat(0.0, 0.0)
        let near = Place(id: "osm:node:1", name: "Near Cafe", point: LonLat(0.01, 0.0), kind: "cafe", area: "Downtown")
        let far = Place(id: "osm:node:2", name: "Far Peak", point: LonLat(1.0, 0.0), kind: "park", area: "Mountains")
        let dayMs: Int64 = 86_400_000
        let now: Int64 = 200 * dayMs

        var state = SavedListRules.read(nil, now: 1000)
        state = SavedListRules.togglePlace(state, "favourites", near, now: now - 2 * dayMs)
        state = SavedListRules.togglePlace(state, "want-to-go", near, now: now - 1 * dayMs)
        state = SavedListRules.togglePlace(state, "trips", far, now: now - 190 * dayMs)

        let nearby = SavedListRules.savedPlacesNearby(state, from: origin)
        XCTAssertEqual(nearby.map(\.place.name), ["Near Cafe"])

        let recentSaved = SavedListRules.recentlySaved(state, nowMs: now)
        XCTAssertEqual(recentSaved.map(\.place.name), ["Near Cafe"])
        XCTAssertEqual(recentSaved.first?.listName, "Want to go")

        var withNote = state
        withNote.lists = withNote.lists.map { list in
            guard list.id == "favourites" else { return list }
            var copy = list
            copy.entries = copy.entries.map { var e = $0; e.note = "Great cortado"; return e }
            return copy
        }
        let recents = [
            RecentSearch(id: "r1", query: "Near Cafe", subtitle: "Cafe · Downtown", placeId: "osm:node:1", lat: 0.0, lon: 0.01, kind: "Cafe"),
            RecentSearch(id: "r2", query: "Central Park", subtitle: "Park · Midtown", placeId: "osm:node:9", lat: 0.0, lon: 0.02, kind: "Park"),
        ]
        XCTAssertEqual(SavedListRules.recentPlaceCategories(recents), ["Cafe", "Park"])
        XCTAssertEqual(SavedListRules.recentPlaceAreas(recents), ["Downtown", "Midtown"])
        XCTAssertEqual(SavedListRules.filterRecentPlaces(recents, saved: withNote, filter: RecentPlacesFilter(savedOnly: true)).map(\.id), ["r1"])
        XCTAssertEqual(SavedListRules.filterRecentPlaces(recents, saved: withNote, filter: RecentPlacesFilter(query: "cortado")).map(\.id), ["r1"])
        XCTAssertEqual(SavedListRules.filterRecentPlaces(recents, saved: withNote, filter: RecentPlacesFilter(category: "Park")).map(\.id), ["r2"])
        XCTAssertEqual(SavedListRules.filterRecentPlaces(recents, saved: withNote, filter: RecentPlacesFilter(area: "Midtown")).map(\.id), ["r2"])
    }
}
