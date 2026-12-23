package io.github.bishop_v.wayline.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class DeparturesTest {
    @Test
    fun queriesStopIdsDedupesAndSortsChronologically() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse()
                    .addHeader("Content-Type", "application/json")
                    .setBody(
                        """
                        {
                          "stopTimes": [
                            {
                              "place": { "name": "City Hall", "departure": "2026-12-14T18:15:00Z", "track": "2" },
                              "mode": "TRAM",
                              "realTime": true,
                              "cancelled": false,
                              "headsign": "Saddletowne",
                              "routeShortName": "202",
                              "routeColor": "0055AA",
                              "tripId": "t2"
                            },
                            {
                              "place": { "name": "City Hall", "scheduledDeparture": "2026-12-14T18:05:00Z" },
                              "mode": "TRAM",
                              "realTime": false,
                              "headsign": "Tuscany",
                              "routeShortName": "201",
                              "tripId": "t1"
                            }
                          ]
                        }
                        """.trimIndent(),
                    ),
            )
            server.enqueue(
                MockResponse()
                    .addHeader("Content-Type", "application/json")
                    .setBody(
                        """
                        {
                          "stopTimes": [
                            {
                              "place": { "name": "City Hall", "departure": "2026-12-14T18:15:00Z", "track": "2" },
                              "mode": "TRAM",
                              "realTime": true,
                              "headsign": "Saddletowne",
                              "routeShortName": "202",
                              "tripId": "t2"
                            }
                          ]
                        }
                        """.trimIndent(),
                    ),
            )
            val api = WaylineApi(server.url("/").toString(), OkHttpClient(), "Wayline-Test")
            val departures = api.departures(
                Place("motis:stop", "City Hall", LonLat(-114.058, 51.046), "station", stopIds = listOf("S1", "S2")),
            )
            val firstReq = server.takeRequest()
            val secondReq = server.takeRequest()
            assertEquals("S1", firstReq.requestUrl?.queryParameter("stopId"))
            assertEquals("0", firstReq.requestUrl?.queryParameter("radius"))
            assertEquals("S2", secondReq.requestUrl?.queryParameter("stopId"))
            assertEquals(2, departures.size)
            assertEquals("201", departures[0].routeShortName)
            assertEquals("202", departures[1].routeShortName)
            assertTrue(departures[1].realTime)
            assertEquals("2", departures[1].place.platform)
        }
    }

    @Test
    fun fallsBackToCenterAnd100mRadiusWhenStopIdsMissing() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse()
                    .addHeader("Content-Type", "application/json")
                    .setBody("""{"stopTimes": []}"""),
            )
            val api = WaylineApi(server.url("/").toString(), OkHttpClient(), "Wayline-Test")
            val result = api.departures(Place("map:stop", "Central Stop", LonLat(2.35, 48.85), "bus_stop"))
            assertTrue(result.isEmpty())
            val req = server.takeRequest()
            assertEquals("48.850000,2.350000", req.requestUrl?.queryParameter("center"))
            assertEquals("100", req.requestUrl?.queryParameter("radius"))
        }
    }
}
