package io.github.bishop_v.wayline.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SavedListsTest {
    private fun place(n: Int) = Place(id = "osm:node:$n", name = "Place $n", point = LonLat(n / 10.0, n / 10.0), kind = "cafe", osmId = "node/$n")

    @Test
    fun startsWithTheWebAppsFourStarterLists() {
        val state = SavedListRules.read(null, 1000)
        assertEquals(listOf("Favourites", "Want to go", "Trips", "Saved places"), state.lists.map { it.name })
        assertEquals(listOf("heart", "flag", "luggage", "bookmark"), state.lists.map { it.icon })
        assertTrue(state.lists.all { it.entries.isEmpty() && it.shown && it.starter != null })
    }

    @Test
    fun savingTogglesAndNewestComesFirst() {
        var state = SavedListRules.read(null, 1000)
        state = SavedListRules.togglePlace(state, "favourites", place(1), 2000)
        state = SavedListRules.togglePlace(state, "favourites", place(2), 3000)
        assertEquals(listOf("Place 2", "Place 1"), SavedListRules.places(SavedListRules.listById(state, "favourites")!!).map { it.name })
        assertEquals(listOf("Favourites"), SavedListRules.listsWith(state, place(1)).map { it.name })
        // The same place found another way (its id differs, its OpenStreetMap feature doesn't) is the same place.
        val sameFromTiles = place(1).copy(id = "tile:1")
        state = SavedListRules.togglePlace(state, "favourites", sameFromTiles, 4000)
        assertEquals(listOf("Place 2"), SavedListRules.places(SavedListRules.listById(state, "favourites")!!).map { it.name })
    }

    @Test
    fun newListsTakeColoursInTurnAndStarterListsCantBeDeleted() {
        val start = SavedListRules.read(null, 1000)
        assertNull(SavedListRules.createList(start, "   "))
        val (one, first) = SavedListRules.createList(start, "  Coffee   spots ")!!
        val (two, second) = SavedListRules.createList(one, "Hikes")!!
        assertEquals("Coffee spots", first.name)
        assertEquals("bookmark", first.icon)
        assertEquals(SavedListRules.listColors[0], first.color)
        assertEquals(SavedListRules.listColors[1], second.color)
        assertEquals(6, SavedListRules.deleteList(two, "favourites").lists.size)
        assertEquals(5, SavedListRules.deleteList(two, first.id).lists.size)
        assertEquals("Faves", SavedListRules.listById(SavedListRules.renameList(two, "favourites", "Faves"), "favourites")!!.name)
    }

    @Test
    fun keepsTheWebAppsShapeAndFieldsItDoesntUse() {
        val web = """{"version":1,"lists":[{"id":"favourites","name":"Best","description":"","icon":"heart","color":"#c2185b",
            "shown":false,"starter":"favourites","entries":[{"place":{"id":"osm:node:5","osm":"node/5","name":"Cafe",
            "point":[-114.07,51.05],"kind":"cafe","hours":"Mo-Fr 08:00-17:00"},"savedAt":1700000000000,"note":"Window seat"}]},
            {"id":"list-x","name":"Snacks","icon":"🍩","color":"#0e7490","entries":[{"place":{"id":"bad"}}]}]}"""
        val state = SavedListRules.read(web, 1000)
        assertEquals(listOf("Best", "Want to go", "Trips", "Saved places", "Snacks"), state.lists.map { it.name })
        val best = state.lists[0]
        assertFalse(best.shown)
        assertEquals("Window seat", best.entries[0].note)
        assertEquals("node/5", SavedListRules.places(best)[0].osmId)
        assertEquals("🍩", state.lists[4].icon)
        assertTrue(state.lists[4].entries.isEmpty())
        val again = Json.parseToJsonElement(SavedListRules.encode(state)).jsonObject
        val savedPlace = again["lists"]!!.let { it as kotlinx.serialization.json.JsonArray }[0].jsonObject["entries"]!!
            .let { it as kotlinx.serialization.json.JsonArray }[0].jsonObject["place"]!!.jsonObject
        assertEquals("Mo-Fr 08:00-17:00", savedPlace["hours"]!!.jsonPrimitive.content)
        assertEquals(state, SavedListRules.read(SavedListRules.encode(state), 2000))
    }

    @Test
    fun pinsComeFromShownListsOncePerPlaceWithTheFirstListsLook() {
        var state = SavedListRules.read(null, 1000)
        state = SavedListRules.togglePlace(state, "want-to-go", place(1), 2000)
        state = SavedListRules.togglePlace(state, "trips", place(1), 2000)
        state = SavedListRules.togglePlace(state, "trips", place(2), 2000)
        state = SavedListRules.setShown(state, "want-to-go", false)
        val pins = SavedListRules.shownPins(state)
        assertEquals(listOf("Place 1", "Place 2"), pins.map { it.place.name })
        assertTrue(pins.all { it.icon == "luggage" && it.listName == "Trips" })
    }

    @Test
    fun recognisesEmojiAndDrawnIcons() {
        assertTrue(SavedListRules.validIcon("heart"))
        assertTrue(SavedListRules.validIcon("🏔️"))
        assertFalse(SavedListRules.validIcon("hearts"))
        assertFalse(SavedListRules.validIcon(""))
        assertNotNull(SavedListRules.placeJson(place(3))["osm"])
        assertEquals("way/7", SavedListRules.placeKey("osm:way:7", null))
        assertEquals("pin:1,2", SavedListRules.placeKey("pin:1,2", null))
    }

    @Test
    fun recentPlacesAreThoseThatPointAtAPlace() {
        val recents = listOf(
            RecentSearch(id = "a", query = "coffee"),
            RecentSearch(id = "b", query = "Cafe", placeId = "osm:node:1", lat = 51.0, lon = -114.0),
        )
        assertEquals(listOf("b"), recentPlaces(recents).map { it.id })
    }
}
