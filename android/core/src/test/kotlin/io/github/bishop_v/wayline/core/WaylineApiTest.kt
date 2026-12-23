package io.github.bishop_v.wayline.core

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class WaylineApiTest {
    private val server = MockWebServer()
    private lateinit var api: WaylineApi

    @BeforeTest
    fun start() {
        server.start()
        api = WaylineApi(server.url("/wayline").toString())
    }

    @AfterTest
    fun stop() = server.shutdown()

    private fun json(body: String, code: Int = 200) =
        server.enqueue(MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body))

    @Test
    fun searchUsesTheWebAppsGeocoder() = runTest {
        json(
            """[
              {"id":"stop1","name":"City Hall","lat":51.0466,"lon":-114.0577,"type":"STOP","modes":["TRAM"],"areas":[{"name":"Downtown"}]},
              {"id":"a1","name":"Central Library","lat":51.045,"lon":-114.056,"type":"PLACE","category":"library","street":"3 St SE","houseNumber":"800"},
              {"id":"bad","name":"","lat":1,"lon":1,"type":"PLACE"}
            ]""",
        )
        val places = api.geocode("city", LonLat(-114.07, 51.05))
        val request = server.takeRequest()
        assertEquals("/wayline/api/v1/geocode", request.requestUrl!!.encodedPath)
        assertEquals("51.050000,-114.070000", request.requestUrl!!.queryParameter("place"))
        assertEquals("city", request.requestUrl!!.queryParameter("text"))
        assertEquals(2, places.size)
        assertEquals("station", places[0].kind)
        assertEquals(listOf("stop1"), places[0].stopIds)
        assertEquals("Downtown", places[0].area)
        assertEquals("library", places[1].kind)
        assertEquals("800 3 St SE", places[1].address)
    }

    @Test
    fun nearbyAddressIgnoresFarMatches() = runTest {
        json("""[{"name":"x","lat":51.0,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]""")
        assertEquals("12 Main St", api.nearbyAddress(LonLat(-114.0003, 51.0)))
        json("""[{"name":"x","lat":51.01,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]""")
        assertNull(api.nearbyAddress(LonLat(-114.0, 51.0)))
    }

    @Test
    fun plansStreetAndTransitTrips() = runTest {
        val leg = """{"mode":"WALK","duration":300,"distance":400,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z",
            "from":{"name":"A","lat":38.5,"lon":-120.2},"to":{"name":"B","lat":40.7,"lon":-120.95},
            "legGeometry":{"points":"_p~iF~ps|U_ulLnnqC","precision":5,"length":2}}"""
        val bus = leg.replace("\"WALK\"", "\"BUS\"").replace("\"distance\":400,", "\"routeShortName\":\"201\",")
        json("""{"direct":[{"duration":300,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z","legs":[$leg]}],"itineraries":[]}""")
        val walks = api.plan(LonLat(-120.2, 38.5), LonLat(-120.95, 40.7), TravelMode.WALK)
        val walkRequest = server.takeRequest().requestUrl!!
        assertEquals("WALK", walkRequest.queryParameter("directModes"))
        assertEquals("", walkRequest.queryParameter("transitModes"))
        assertEquals(1, walks.size)
        assertEquals(400.0, walks[0].distanceMeters)
        assertNull(walks[0].transitSummary)
        assertEquals(-120.95, walks[0].bounds!!.west, 1e-9)

        json("""{"direct":[],"itineraries":[{"duration":900,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:15:00Z","transfers":0,"legs":[$leg,$bus]}]}""")
        val trips = api.plan(LonLat(-120.2, 38.5), LonLat(-120.95, 40.7), TravelMode.TRANSIT)
        assertEquals("TRANSIT", server.takeRequest().requestUrl!!.queryParameter("transitModes"))
        assertEquals("201", trips.single().transitSummary)
    }

    @Test
    fun explainsServerFailures() = runTest {
        server.enqueue(MockResponse().setResponseCode(502).setBody("Bad gateway"))
        assertEquals("Directions are unavailable right now.",
            assertFailsWith<WaylineException> { api.plan(LonLat(0.0, 0.0), LonLat(1.0, 1.0), TravelMode.CAR) }.message)
        server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "text/html").setBody("<html>"))
        assertFailsWith<WaylineException> { api.geocode("x", LonLat(0.0, 0.0)) }
    }

    @Test
    fun findsTheVersionedMapArchive() = runTest {
        json("""{"version":"1","files":["index.html","maps/fonts/a.pbf","maps/calgary.0123abcd.pmtiles"]}""")
        assertEquals(server.url("/wayline/maps/calgary.0123abcd.pmtiles").toString(), api.mapArchiveUrl("calgary.pmtiles"))
        server.enqueue(MockResponse().setResponseCode(404))
        assertEquals(server.url("/wayline/maps/calgary.pmtiles").toString(), api.mapArchiveUrl("calgary.pmtiles"))
    }

    @Test
    fun loadsNearbyPlacesFromV1PlacesEndpoint() = runTest {
        json(
            """{"source":{"id":"local","name":"Local"},"more":false,"attribution":[],"places":[
                {"id":"osm:node:1","name":"Harbour Cafe","kind":"cafe","lat":49.28,"lon":-123.12},
                {"id":"osm:node:2","name":"harbour cafe","kind":"cafe","lat":49.281,"lon":-123.121},
                {"id":"osm:node:3","name":"City Park","kind":"park","lat":49.29,"lon":-123.13,"area":"West End"}
            ]}"""
        )
        val places = api.nearbyPlaces(LonLat(-123.12, 49.28), limit = 5)
        val req = server.takeRequest().requestUrl!!
        assertEquals("/wayline/api/wayline/v1/places", req.encodedPath)
        assertEquals("5", req.queryParameter("limit"))
        assertEquals(2, places.size)
        assertEquals("Harbour Cafe", places[0].name)
        assertEquals("cafe", places[0].kind)
        assertEquals("City Park", places[1].name)
        assertEquals("West End", places[1].area)
    }

    @Test
    fun fallsBackToReverseGeocodeWhenV1PlacesReturns404() = runTest {
        server.enqueue(MockResponse().setResponseCode(404))
        json(
            """[
                {"id":"s1","name":"Market Square","lat":51.5,"lon":-0.12,"type":"PLACE","category":"marketplace"},
                {"id":"s2","name":"market square","lat":51.5,"lon":-0.12,"type":"PLACE"},
                {"id":"s3","name":"River Walk","lat":51.501,"lon":-0.119,"type":"PLACE","category":"park"}
            ]"""
        )
        val places = api.nearbyPlaces(LonLat(-0.12, 51.5), limit = 10)
        assertEquals("/wayline/api/wayline/v1/places", server.takeRequest().requestUrl!!.encodedPath)
        val fallbackReq = server.takeRequest().requestUrl!!
        assertEquals("/wayline/api/v1/reverse-geocode", fallbackReq.encodedPath)
        assertEquals(2, places.size)
        assertEquals("Market Square", places[0].name)
        assertEquals("River Walk", places[1].name)
    }
}
