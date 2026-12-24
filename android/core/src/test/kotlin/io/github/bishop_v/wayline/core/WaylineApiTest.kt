package io.github.bishop_v.wayline.core

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import java.time.Instant
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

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
    fun nearbyAddressComesFromTheServersOwnData() = runTest {
        json("""{"covered":true,"areas":["Porto"],"address":{"id":"osm:node:5","type":"address","name":"12 Rua Nova","lat":41.14,"lon":-8.61,"areas":[],"found_in":"local","distance_m":9}}""")
        assertEquals("12 Rua Nova", api.nearbyAddress(LonLat(-8.612347, 41.143219)))
        val request = server.takeRequest().requestUrl!!
        assertEquals("/wayline/api/wayline/v1/reverse", request.encodedPath)
        assertEquals("41.14322", request.queryParameter("lat"))
        assertEquals("-8.61235", request.queryParameter("lon"))
        json("""{"covered":true,"areas":[],"address":{"id":"x","type":"address","name":"14 Rua Nova","lat":41.14,"lon":-8.61,"areas":[],"found_in":"local","estimated":true,"distance_m":9}}""")
        assertEquals("Near 14 Rua Nova", api.nearbyAddress(LonLat(-8.61, 41.14)))
        json("""{"covered":true,"areas":[]}""")
        assertNull(api.nearbyAddress(LonLat(-8.61, 41.14)))
        assertEquals(3, server.requestCount)
    }

    @Test
    fun nearbyAddressUsesTheOldLookupOnlyWithoutSearchData() = runTest {
        json("""{"covered":false,"areas":[]}""")
        json("""[{"name":"x","lat":51.0,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]""")
        assertEquals("12 Main St", api.nearbyAddress(LonLat(-114.0003, 51.0)))
        server.takeRequest()
        assertEquals("/wayline/api/v1/reverse-geocode", server.takeRequest().requestUrl!!.encodedPath)
        json("{}", code = 503)
        assertFailsWith<WaylineException> { api.nearbyAddress(LonLat(-114.0003, 51.0)) }
        assertEquals(3, server.requestCount)
    }

    @Test
    fun placeDetailsComeFromTheServer() = runTest {
        json("""{"id":"osm:way:7","name":"Casa do Mar","kind":"restaurant","address":"3 Rua do Cais, Porto","tags":{"opening_hours":"Mo-Su 12:00-22:00","phone":"+351 1","wheelchair":"yes"}}""")
        val place = Place("osm:way:7", "Casa do Mar", LonLat(-8.61, 41.14), "restaurant")
        val details = api.placeDetails(place)!!
        assertEquals("/wayline/api/wayline/v1/places/osm:way:7", server.takeRequest().requestUrl!!.encodedPath)
        assertEquals("way/7", details.osmId)
        assertEquals("3 Rua do Cais, Porto", details.address)
        assertEquals("Mo-Su 12:00-22:00", details.openingHours)
        assertEquals("+351 1", details.phone)
        server.enqueue(MockResponse().setResponseCode(404))
        assertNull(api.placeDetails(place))
    }

    @Test
    fun aTappedMapLabelIsFoundByNameCloseBy() = runTest {
        val label = Place("map:9", "Café Central", LonLat(-8.61, 41.14), "cafe")
        json(
            """{"results":[
                {"id":"osm:node:1","type":"place","name":"Cafe Central","kind":"cafe","lat":41.2,"lon":-8.61,"areas":[],"found_in":"local"},
                {"id":"osm:node:2","type":"place","name":"Cafe Central","kind":"cafe","lat":41.1401,"lon":-8.61,"areas":[],"found_in":"local"},
                {"id":"osm:node:3","type":"place","name":"Central","kind":"bar","lat":41.14,"lon":-8.61,"areas":[],"found_in":"local"}
            ]}""",
        )
        json("""{"id":"osm:node:2","tags":{"cuisine":"coffee_shop"}}""")
        val details = api.placeDetails(label)!!
        assertEquals("Café Central", server.takeRequest().requestUrl!!.queryParameter("q"))
        assertEquals("/wayline/api/wayline/v1/places/osm:node:2", server.takeRequest().requestUrl!!.encodedPath)
        assertEquals("node/2", details.osmId)
        assertEquals("coffee_shop", details.cuisine)
        json("""{"results":[]}""")
        assertNull(api.placeDetails(label))
        assertEquals(3, server.requestCount)
    }

    @Test
    fun nearbyAddressIgnoresFarMatches() = runTest {
        server.enqueue(MockResponse().setResponseCode(404))
        json("""[{"name":"x","lat":51.0,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]""")
        assertEquals("12 Main St", api.nearbyAddress(LonLat(-114.0003, 51.0)))
        server.enqueue(MockResponse().setResponseCode(404))
        json("""[{"name":"x","lat":51.01,"lon":-114.0,"type":"ADDRESS","street":"Main St","houseNumber":"12"}]""")
        assertNull(api.nearbyAddress(LonLat(-114.0, 51.0)))
    }

    @Test
    fun plansStreetTrips() = runTest {
        val leg = """{"mode":"WALK","duration":300,"distance":400,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z",
            "from":{"name":"A","lat":38.5,"lon":-120.2},"to":{"name":"B","lat":40.7,"lon":-120.95},
            "legGeometry":{"points":"_p~iF~ps|U_ulLnnqC","precision":5,"length":2}}"""
        json("""{"direct":[{"duration":300,"startTime":"2026-12-10T20:00:00Z","endTime":"2026-12-10T20:05:00Z","legs":[$leg]}],"itineraries":[]}""")
        val walks = api.plan(LonLat(-120.2, 38.5), LonLat(-120.95, 40.7), TravelMode.WALK)
        val walkRequest = server.takeRequest().requestUrl!!
        assertEquals("WALK", walkRequest.queryParameter("directModes"))
        assertEquals("", walkRequest.queryParameter("transitModes"))
        assertEquals(1, walks.size)
        assertEquals(400.0, walks[0].distanceMeters)
        assertNull(walks[0].transitSummary)
        assertEquals(-120.95, walks[0].bounds!!.west, 1e-9)
    }

    @Test
    fun plansTransitTripsThroughTheServer() = runTest {
        json(
            """{"answered_by":"transitous","providers":[],"source":{"id":"x","name":"X"},"trips":[{
              "duration_s":900,"start_time":"2026-12-10T20:00:00Z","end_time":"2026-12-10T20:15:00Z","transfers":0,
              "start_time_zone":"Europe/London","end_time_zone":"Europe/Paris","legs":[
                {"mode":"WALK","duration_s":300,"distance_m":400,"start_time":"2026-12-10T20:00:00Z","end_time":"2026-12-10T20:05:00Z",
                 "from":{"name":"A","location":[-120.2,38.5]},"to":{"name":"B","location":[-120.95,40.7]},"shape":"",
                 "steps":[{"direction":"slightly-left","street_name":"Main St","distance_m":400,"location":[-120.2,38.5]}]},
                {"mode":"BUS","duration_s":600,"start_time":"2026-12-10T20:05:00Z","end_time":"2026-12-10T20:15:00Z","line_name":"201",
                 "headsign":"Harbour","agency_name":"City Transit","colors":{"background":"#0055aa","text":"#ffffff"},
                 "from":{"name":"B","location":[-120.95,40.7],"track":"4","time_zone":"Europe/London"},"to":{"name":"C","location":[-120.2,38.5]},
                 "intermediate_stops":[{"name":"B2","location":[-120.5,39]}],"shape":"_izlhA~rlgdF_{geC~ywl@"}
              ]}]}""",
        )
        val trip = api.plan(LonLat(-120.2, 38.5), LonLat(-120.95, 40.7), TravelMode.TRANSIT, Instant.parse("2026-12-10T19:55:00Z")).single()
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/wayline/api/wayline/v1/trips", request.requestUrl!!.encodedPath)
        assertEquals(
            Json.parseToJsonElement("""{"from":[-120.2,38.5],"to":[-120.95,40.7],"timing":{"kind":"depart","time":"2026-12-10T19:55:00Z"}}"""),
            Json.parseToJsonElement(request.body.readUtf8()),
        )
        assertEquals("201", trip.transitSummary)
        assertEquals(900.0, trip.duration)
        assertEquals("Europe/London", trip.startTimeZone)
        assertEquals("Europe/Paris", trip.endTimeZone)
        assertTrue(trip.fromTransitous)
        assertEquals("City Transit", trip.legs[1].agencyName)
        assertEquals("#0055aa", trip.legs[1].routeColor)
        assertEquals(TripStop("B", 40.7, -120.95, track = "4", timeZone = "Europe/London"), trip.legs[1].from)
        assertEquals(2, trip.legs[1].stopCount)
        assertEquals(listOf(TripStep("Bear left onto Main St", 400.0, LonLat(-120.2, 38.5))), trip.legs[0].steps)
        assertEquals(2, trip.legs[1].line.size)

        json("""{"answered_by":"local","trips":[]}""")
        val arrive = TripTiming.ArriveBy(Instant.parse("2026-12-10T21:00:00Z"))
        val none = api.plan(LonLat(-120.2, 38.5), LonLat(-120.95, 40.7), TravelMode.TRANSIT, arrive, TripOptions(wheelchair = true))
        assertEquals(emptyList(), none)
        assertEquals(
            Json.parseToJsonElement(
                """{"from":[-120.2,38.5],"to":[-120.95,40.7],"timing":{"kind":"arrive","time":"2026-12-10T21:00:00Z"},"preference":"accessible"}""",
            ),
            Json.parseToJsonElement(server.takeRequest().body.readUtf8()),
        )
    }

    @Test
    fun explainsWhyThereAreNoTransitTrips() = runTest {
        suspend fun message() = assertFailsWith<WaylineException> {
            api.plan(LonLat(0.0, 0.0), LonLat(1.0, 1.0), TravelMode.TRANSIT)
        }.message
        json("""{"title":"Too many requests","status":429,"detail":"Too many trips from here."}""", code = 429)
        assertEquals("Too many trips from here.", message())
        json("""{"title":"Bad request","status":400,"detail":"x"}""", code = 400)
        assertEquals("The server couldn't use these places.", message())
        server.enqueue(MockResponse().setResponseCode(404))
        assertEquals("Transit directions are unavailable right now.", message())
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

    @Test
    fun normalizesDeviceLanguageTags() {
        assertEquals("fr-CA", normalizeLanguageTag("fr-CA"))
        assertEquals("en-US", normalizeLanguageTag("en_US"))
        assertEquals("pt-PT", normalizeLanguageTag("pt-pt"))
        assertEquals("zh-Hant-TW", normalizeLanguageTag("zh_hant_tw"))
        assertEquals("en-US", normalizeLanguageTag("en_US@calendar=gregorian"))
        assertEquals("en-US", normalizeLanguageTag(""))
        assertEquals("en-US", normalizeLanguageTag("invalid language!"))
        assertEquals("en-US", normalizeLanguageTag(null))
    }
}
