package io.github.bishop_v.wayline.core

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

// The same cases as MapLayersTests.swift, on the menu that both apps carry.
class MapLayersTest {
    private val catalog = LayerCatalog.parse(File("../app/src/main/assets/styles/layers.json").readText())

    @Test
    fun theMenuListsWhatTheAppsCanShowInOneOrder() {
        assertEquals(listOf("Default", "Satellite", "Terrain"), catalog.types.map { it.label })
        assertEquals(listOf("Transit", "Biking", "Street photos", "Wildfires", "Air Quality"), catalog.details.map { it.label })
        assertEquals(listOf("transit", "biking"), catalog.details.filter { !it.needsInternet }.map { it.id })
    }

    @Test
    fun choicesAreKeptAndUnknownOnesDropped() {
        val state = MapLayerState().choose("satellite").toggle("wildfires").toggle("biking").toggle("transit").toggle("transit")
        assertEquals("satellite biking wildfires", state.saved())
        assertEquals(state, catalog.read(state.saved()))
        assertEquals(MapLayerState("default", setOf("transit")), catalog.read("hologram transit traffic"))
        assertEquals(MapLayerState(), catalog.read(null))
    }

    @Test
    fun satelliteReplacesTheMapsShapesAndEveryDetailShowsItsOwnLayers() {
        val plain = catalog.visibility(MapLayerState())
        assertTrue(catalog.shapes.all { plain[it] == true })
        assertTrue(catalog.details.flatMap { it.layers }.all { plain[it] == false })
        val satellite = catalog.visibility(MapLayerState("satellite", setOf("transit")))
        assertTrue(catalog.shapes.all { satellite[it] == false })
        assertEquals(true, satellite["wayline-layer-satellite"])
        assertEquals(false, satellite["wayline-layer-hillshade"])
        assertEquals(true, satellite["wayline-layer-transit-metro"])
        assertEquals(false, satellite["wayline-layer-biking"])
        assertEquals(listOf("Satellite", "Transit"), catalog.shown(MapLayerState("satellite", setOf("transit"))).map { it.label })
    }

    @Test
    fun withoutAConnectionOnlyTheMapsOwnLayersShow() {
        val state = MapLayerState("satellite", setOf("transit", "airQuality"))
        assertEquals(state, catalog.usable(state, online = true))
        assertEquals(MapLayerState("default", setOf("transit")), catalog.usable(state, online = false))
    }

    @Test
    fun airQualityUsesTheScaleOfTheCountry() {
        val paris = LonLat(2.35, 48.86)
        val inEurope = listOf(paris, LonLat(28.98, 41.01), LonLat(-21.9, 64.13), LonLat(131.9, 43.15))
        val elsewhere = listOf(LonLat(-114.07, 51.05), LonLat(10.18, 36.7), LonLat(139.7, 35.7), LonLat(18.4, -33.9))
        for (point in inEurope) assertEquals("european", catalog.aqiScale(point), "$point")
        for (point in elsewhere) assertEquals("us", catalog.aqiScale(point), "$point")
        assertEquals("Moderate", catalog.aqiBand(45, "european").label)
        assertEquals("Hazardous", catalog.aqiBand(480, "us").label)
        assertEquals(listOf("Good (0–20)", "Fair (21–40)"), catalog.legend("european").take(2).map { it.first })
        assertEquals("Hazardous (301+)", catalog.legend("us").last().first)
        val readings = catalog.readings(
            listOf(paris, elsewhere[0], elsewhere[1]),
            listOf(AirIndexes(european_aqi = 30, us_aqi = 60), AirIndexes(european_aqi = 30, us_aqi = 60), AirIndexes()),
        )
        assertEquals(listOf(AirReading(paris, 30, "#f9c74f"), AirReading(elsewhere[0], 60, "#f9c74f")), readings)
    }

    @Test
    fun airQualityReadingsCoverTheView() {
        val wide = LayerCatalog.airGrid(Bounds(170.0, -45.0, 190.0, -35.0), 400.0, 800.0)
        assertEquals(8, wide.points.size)
        assertEquals(LonLat(175.0, -43.75), wide.points[0])
        assertEquals(LonLat(-175.0, -43.75), wide.points[1])
        assertEquals(120.0, wide.radius)
        assertEquals(1, LayerCatalog.airGrid(Bounds(2.3, 48.8, 2.4, 48.9), 400.0, 800.0).points.size)
    }

    @Test
    fun aStreetPhotoOpensInItsViewer() {
        assertEquals("https://api.panoramax.xyz/#focus=pic&pic=0b1c2d3e-4f50", catalog.streetPhotoLink("0b1c2d3e-4f50"))
        assertNull(catalog.streetPhotoLink("x\"><script>"))
    }

    @Test
    fun airQualityComesFromTheServer() = runTest {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse().addHeader("Content-Type", "application/json")
                    .setBody("""{"readings":[{"lat":48.85,"lon":2.35,"european_aqi":31,"us_aqi":52},{"lat":0,"lon":0}]}"""),
            )
            val found = WaylineApi(server.url("/wayline/").toString()).airQuality(listOf(LonLat(2.3522, 48.8566), LonLat(0.0, 0.0)))
            assertEquals(listOf(AirIndexes(31, 52), AirIndexes()), found)
            val request = server.takeRequest().requestUrl!!
            assertEquals("/wayline/api/wayline/v1/air-quality", request.encodedPath)
            assertEquals("48.857,0.000", request.queryParameter("lat"))
            assertEquals("2.352,0.000", request.queryParameter("lon"))
        }
    }
}
