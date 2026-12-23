package io.github.bishop_v.wayline.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DeparturesTest {
    private fun withServer(response: MockResponse, test: suspend (MockWebServer, WaylineApi) -> Unit) = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(response)
            test(server, WaylineApi(server.url("/").toString(), OkHttpClient(), "Wayline-Test"))
        }
    }

    private fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)

    @Test
    fun asksForAllOfAStationsStopsAtOnce() = withServer(json(BOARD)) { server, api ->
        val departures = api.departures(Place("stop", "Central", LonLat(2.35, 48.85), "station", stopIds = listOf("a_1", "a_2")))
        val request = server.takeRequest().requestUrl!!
        assertEquals("/api/wayline/v1/transit/departures", request.encodedPath)
        assertEquals(listOf<String?>("a_1", "a_2"), request.queryParameterValues("stop"))
        assertNull(request.queryParameter("lat"))
        assertEquals(1, server.requestCount)

        assertEquals(listOf("1", "7"), departures.map { it.lineName })
        val tram = departures[0]
        assertEquals("Harbour", tram.headsign)
        assertEquals("Platform 3", tram.platform?.label)
        assertEquals("#0055aa", tram.colors?.background)
        assertEquals("Europe/Paris", tram.timeZone)
        assertTrue(tram.realTime)
        assertFalse(tram.isCancelled)
        assertEquals("2026-12-14T18:05:00Z", tram.time)
    }

    @Test
    fun showsWhenACancelledDepartureWasDue() = withServer(json(BOARD)) { _, api ->
        val bus = api.departures(Place("stop", "Central", LonLat(2.35, 48.85), "station", stopIds = listOf("a_1")))[1]
        assertTrue(bus.isCancelled)
        assertEquals("2026-12-14T18:10:00Z", bus.time)
        assertNull(bus.platform)
    }

    @Test
    fun asksAroundThePlaceWhenStopIdsAreMissing() = withServer(json("""{"departures": []}""")) { server, api ->
        assertTrue(api.departures(Place("map:stop", "Central Stop", LonLat(2.35, 48.85), "bus_stop")).isEmpty())
        val request = server.takeRequest().requestUrl!!
        assertEquals("48.850000", request.queryParameter("lat"))
        assertEquals("2.350000", request.queryParameter("lon"))
        assertEquals("bus", request.queryParameter("kind"))
        assertNull(request.queryParameter("stop"))
    }

    @Test
    fun explainsAMissingBoard() = withServer(MockResponse().setResponseCode(503)) { _, api ->
        val error = assertFailsWith<WaylineException> { api.departures(Place("map:stop", "Central Stop", LonLat(2.35, 48.85), "station")) }
        assertEquals("Transit departures are unavailable right now.", error.message)
    }

    private companion object {
        const val BOARD = """
            {
              "stop_ids": ["a_1", "a_2"], "time_zone": "Europe/Paris", "has_real_time": true, "line_groups": [],
              "departures": [
                {
                  "trip_id": "t1", "mode": "TRAM", "kind": "light-rail", "line_id": "1", "line_name": "1", "headsign": "Harbour",
                  "stop_name": "Central", "departure": "2026-12-14T18:05:00Z", "scheduled_departure": "2026-12-14T18:01:00Z",
                  "time_zone": "Europe/Paris", "real_time": true, "cancelled": false, "trip_cancelled": false,
                  "platform": { "label": "Platform 3", "changed_from": "Platform 2" },
                  "colors": { "background": "#0055aa", "text": "#ffffff" }
                },
                {
                  "trip_id": "t2", "mode": "BUS", "kind": "bus", "line_id": "7", "line_name": "7", "headsign": "",
                  "stop_name": "Central", "departure": "2026-12-14T18:12:00Z", "scheduled_departure": "2026-12-14T18:10:00Z",
                  "real_time": true, "cancelled": false, "trip_cancelled": true
                }
              ]
            }
        """
    }
}
