package io.github.bishop_v.wayline.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class OsmDetailsTest {
    @Test
    fun parsesFullAddressContactAndPracticalDetailsFromTags() {
        val details = placeDetailsFromTags(
            mapOf(
                "addr:housenumber" to "200",
                "addr:street" to "Barclay Parade SW",
                "addr:unit" to "102",
                "addr:city" to "Calgary",
                "addr:province" to "AB",
                "opening_hours" to "Mo-Fr 07:00-18:00",
                "wheelchair" to "limited",
                "contact:phone" to "+1 403 555 0100",
                "website" to "https://example.org",
                "cuisine" to "coffee_shop",
                "internet_access" to "wlan",
                "internet_access:fee" to "no",
            ),
            osmId = "node/1234",
        )
        assertEquals("node/1234", details.osmId)
        assertEquals("200 Barclay Parade SW, Unit 102, Calgary, AB", details.address)
        assertEquals("Mo-Fr 07:00-18:00", details.openingHours)
        assertEquals("limited", details.wheelchair)
        assertEquals("+1 403 555 0100", details.phone)
        assertEquals("https://example.org", details.website)
        assertEquals("Free Wi-Fi", GoodToKnow.allPracticalFacts(
            Place("1", "Roastery", LonLat(0.0, 0.0), "cafe", practicalDetails = details.practicalDetails, wheelchair = details.wheelchair),
        ).last().text)
    }

    @Test
    fun fetchesByOsmIdWhenKnown() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse().setBody(
                    """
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
                    """.trimIndent(),
                ),
            )
            val api = OsmApi(server.url("/").toString(), OkHttpClient(), "Wayline-Test")
            val details = api.fetchDetails(
                Place("motis:1", "Example Cafe", LonLat(-114.057, 51.045), "cafe", osmId = "node/42"),
            )
            val req = server.takeRequest()
            assertEquals("/api/0.6/node/42.json", req.path)
            assertNotNull(details)
            assertEquals("Mo-Su 08:00-19:00", details?.openingHours)
            assertEquals("+1-555-0199", details?.phone)
        }
    }

    @Test
    fun matchesTappedMapPoiViaBboxByNormalizedNameAndNearestWayCentroid() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse().setBody(
                    """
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
                    """.trimIndent(),
                ),
            )
            val api = OsmApi(server.url("/").toString(), OkHttpClient(), "Wayline-Test")
            val details = api.fetchDetails(
                Place("map:99", "Cafe Lumiere", LonLat(2.35222, 48.85661), "cafe"),
            )
            val req = server.takeRequest()
            assertEquals("/api/0.6/map.json", req.requestUrl?.encodedPath)
            assertNotNull(details)
            assertEquals("way/99", details?.osmId)
            assertEquals("yes", details?.wheelchair)
            assertEquals("https://lumiere.example", details?.website)
        }
    }

    @Test
    fun returnsNullOnHttpErrorWithoutThrowing() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(503))
            val api = OsmApi(server.url("/").toString(), OkHttpClient(), "Wayline-Test")
            val details = api.fetchDetails(
                Place("map:1", "Quiet Library", LonLat(13.405, 52.52), "library"),
            )
            assertNull(details)
        }
    }
}
