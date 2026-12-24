package io.github.bishop_v.wayline.core

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import java.time.Instant
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SearchTest {
    @Test
    fun recentSearchesAddDedupeCapRemoveAndClear() {
        var list = emptyList<RecentSearch>()
        list = RecentSearches.add(list, RecentSearch(id = "1", query = "Coffee", timestampMs = 1))
        list = RecentSearches.add(list, RecentSearch(id = "2", query = "coffee", timestampMs = 2))
        assertEquals(1, list.size)
        assertEquals("2", list[0].id)

        list = RecentSearches.add(list, RecentSearch(id = "3", query = "Central Park", placeId = "osm:way:10", timestampMs = 3))
        list = RecentSearches.add(list, RecentSearch(id = "4", query = "Central Park NY", placeId = "osm:way:10", timestampMs = 4))
        assertEquals(2, list.size)
        assertEquals("4", list[0].id)

        // Cap at MAX_ITEMS
        for (i in 1..20) {
            list = RecentSearches.add(list, RecentSearch(id = "q$i", query = "Place $i", timestampMs = i.toLong()))
        }
        assertEquals(RecentSearches.MAX_ITEMS, list.size)
        assertEquals("Place 20", list[0].query)

        // Round-trip encode / decode
        val decoded = RecentSearches.decode(RecentSearches.encode(list))
        assertEquals(list, decoded)

        // Remove one & clear all
        val removed = RecentSearches.remove(list, "q20")
        assertEquals(RecentSearches.MAX_ITEMS - 1, removed.size)
        assertTrue(RecentSearches.clear().isEmpty())
    }

    @Test
    fun searchFilterPreservesServerOrderAndAppliesSupportedFilters() {
        val openCafe = Place(
            id = "1",
            name = "Alpha Cafe",
            point = LonLat(2.35, 48.85),
            kind = "cafe",
            openingHours = "Mo-Su 07:00-20:00",
            rating = 4.6,
            priceLevel = 2,
        )
        val closedCafe = Place(
            id = "2",
            name = "Beta Cafe",
            point = LonLat(2.36, 48.85),
            kind = "cafe",
            openingHours = "Mo-Su 07:00-11:00",
            rating = 4.8,
            priceLevel = 1,
        )
        val priceyBistro = Place(
            id = "3",
            name = "Gamma Bistro",
            point = LonLat(2.37, 48.85),
            kind = "restaurant",
            openingHours = "24/7",
            rating = 3.9,
            priceLevel = 4,
        )
        val input = listOf(openCafe, closedCafe, priceyBistro)
        // Monday 14:00 UTC
        val now = Instant.parse("2026-12-14T14:00:00Z")

        val openOnly = SearchFilter(openNow = true).apply(input, now = now) { ZoneOffset.UTC }
        assertEquals(listOf("1", "3"), openOnly.map { it.id })

        val highRated = SearchFilter(minRating = 4.5).apply(input, now = now) { ZoneOffset.UTC }
        assertEquals(listOf("1", "2"), highRated.map { it.id })

        val budget = SearchFilter(maxPrice = 2).apply(input, now = now) { ZoneOffset.UTC }
        assertEquals(listOf("1", "2"), budget.map { it.id })

        val cafes = SearchFilter(category = "cafe").apply(input, now = now) { ZoneOffset.UTC }
        assertEquals(listOf("1", "2"), cafes.map { it.id })

        assertEquals(listOf(1, 2, 4), SearchFilter.availablePrices(input))
        assertTrue(SearchFilter.hasRatings(input))
        assertEquals(listOf("cafe", "restaurant"), SearchFilter.availableCategories(input))
        assertEquals(2, SearchFilter(openNow = true, maxPrice = 2).activeCount)
        assertTrue(SearchFilter(openNow = true).clear().isEmpty)
    }

    @Test
    fun searchAreaPromptTriggersAfterMovingOrZooming() {
        val start = LonLat(10.0, 45.0)
        assertFalse(SearchAreaPrompt.shouldShow(null, start))
        assertFalse(SearchAreaPrompt.shouldShow(start, LonLat(10.0005, 45.0005), searchZoom = 14.0, currentZoom = 14.0))
        // Move ~1.5 km east at zoom 14 (threshold ~1 km)
        assertTrue(SearchAreaPrompt.shouldShow(start, LonLat(10.02, 45.0), searchZoom = 14.0, currentZoom = 14.0))
        // Zoom change >= 1.5
        assertTrue(SearchAreaPrompt.shouldShow(start, start, searchZoom = 12.0, currentZoom = 14.0))
    }

    @Test
    fun apiSearchUsesV1PreservesOrderAndWorldwideResults() = runTest {
        MockWebServer().use { server ->
            val body = """
                {
                  "results": [
                    {"id":"osm:node:10","type":"place","name":"Local Roasters","kind":"cafe","lat":48.85,"lon":2.35,"areas":["Marais","Paris"],"found_in":"local"},
                    {"id":"osm:node:20","type":"place","name":"Tokyo Roasters","kind":"cafe","lat":35.68,"lon":139.76,"areas":["Chiyoda","Tokyo"],"found_in":"worldwide"}
                  ]
                }
            """.trimIndent()
            server.enqueue(MockResponse().addHeader("Content-Type", "application/json").setBody(body))
            val api = WaylineApi(server.url("/wayline/").toString())
            val results = api.search("roasters", near = LonLat(2.35, 48.85), category = "coffee")
            val req = server.takeRequest()
            assertEquals("/wayline/api/wayline/v1/search", req.requestUrl?.encodedPath)
            assertEquals("roasters", req.requestUrl?.queryParameter("q"))
            assertEquals("coffee", req.requestUrl?.queryParameter("category"))
            assertEquals(listOf("Local Roasters", "Tokyo Roasters"), results.map { it.name })
            assertEquals("node/10", results[0].osmId)
            assertFalse(results[0].foundWorldwide)
            assertTrue(results[1].foundWorldwide)
            assertEquals("Chiyoda, Tokyo", results[1].area)
        }
    }

    @Test
    fun apiSuggestFallsBackToGeocodeWhenV1Unavailable() = runTest {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(404))
            server.enqueue(
                MockResponse()
                    .addHeader("Content-Type", "application/json")
                    .setBody("""[{"id":"g1","name":"Harbour Park","lat":49.28,"lon":-123.12,"type":"PLACE","category":"park"}]"""),
            )
            val api = WaylineApi(server.url("/wayline/").toString())
            val suggestions = api.suggest("harbour", near = LonLat(-123.12, 49.28))
            assertEquals("/wayline/api/wayline/v1/search/suggest", server.takeRequest().requestUrl?.encodedPath)
            assertEquals("/wayline/api/v1/geocode", server.takeRequest().requestUrl?.encodedPath)
            assertEquals(1, suggestions.size)
            assertEquals("Harbour Park", suggestions[0].name)
        }
    }

    @Test
    fun aBusyServerIsReportedInsteadOfAskingElsewhere() = runTest {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(429))
            server.enqueue(MockResponse().setResponseCode(503))
            val api = WaylineApi(server.url("/wayline/").toString())
            assertFailsWith<WaylineException> { api.search("harbour", near = LonLat(-123.12, 49.28)) }
            assertFailsWith<WaylineException> { api.suggest("harbour", near = LonLat(-123.12, 49.28)) }
            assertEquals(2, server.requestCount)
        }
    }

    @Test
    fun aHouseNumberWorkedOutFromItsNeighboursIsMarked() = runTest {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse()
                    .addHeader("Content-Type", "application/json")
                    .setBody("""{"results":[{"id":"x","type":"address","name":"14 Rua Nova","lat":41.14,"lon":-8.61,"areas":["Porto"],"found_in":"local","estimated":true}]}"""),
            )
            val found = WaylineApi(server.url("/wayline/").toString()).search("14 rua nova", near = null)
            assertEquals("Approximate location · Porto", found[0].subtitle)
        }
    }
}
