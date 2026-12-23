package io.github.bishop_v.wayline.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class OfflinePlaceSearchTest {
    private val places = listOf(
        Place("1", "Café de Flore", LonLat(2.3325, 48.8540), "cafe"),
        Place("2", "Jardin du Luxembourg", LonLat(2.3372, 48.8462), "park"),
        Place("3", "Saint-Germain-des-Prés", LonLat(2.3338, 48.8538), "station"),
        Place("4", "Le Comptoir du Relais", LonLat(2.3388, 48.8520), "restaurant"),
    )

    @Test
    fun matchesAccentedNamesAndQuickCategoryChipsOffline() {
        val textHits = OfflinePlaceSearch.search("cafe de flore", places)
        assertEquals(listOf("Café de Flore"), textHits.map { it.name })

        val coffeeHits = OfflinePlaceSearch.search("Coffee", places)
        assertEquals(listOf("Café de Flore"), coffeeHits.map { it.name })

        val parkHits = OfflinePlaceSearch.search("Parks", places)
        assertEquals(listOf("Jardin du Luxembourg"), parkHits.map { it.name })

        val transitHits = OfflinePlaceSearch.search("Transit", places)
        assertEquals(listOf("Saint-Germain-des-Prés"), transitHits.map { it.name })

        val foodHits = OfflinePlaceSearch.search("Restaurants", places)
        assertEquals(setOf("Café de Flore", "Le Comptoir du Relais"), foodHits.map { it.name }.toSet())
    }

    @Test
    fun rewritesStyleForOfflineLocalFilesWithoutNetworkUrls() {
        val sampleStyle = """
            {
              "version": 8,
              "glyphs": "https://wayline.invalid/maps/fonts/{fontstack}/{range}.pbf",
              "sprite": "https://wayline.invalid/maps/sprites/light",
              "sources": {
                "basemap": { "type": "vector", "url": "pmtiles://https://wayline.invalid/maps/calgary.pmtiles" },
                "map-details": { "type": "geojson", "data": "https://wayline.invalid/maps/map-details.geojson" },
                "street-markings": { "type": "geojson", "data": "https://wayline.invalid/maps/street-markings.geojson" }
              }
            }
        """.trimIndent()
        val offline = NativeStyle.resolveOffline(
            sampleStyle,
            localArchivePath = "/data/user/0/app/files/offline/areas/a1.pmtiles",
            localAssetsRootPath = "/data/user/0/app/files/offline/assets",
        )
        assertTrue(offline.contains("\"pmtiles://file:///data/user/0/app/files/offline/areas/a1.pmtiles\""))
        assertTrue(offline.contains("\"file:///data/user/0/app/files/offline/assets/maps/fonts/{fontstack}/{range}.pbf\""))
        assertTrue(offline.contains("\"file:///data/user/0/app/files/offline/assets/maps/sprites/light\""))
        assertFalse(offline.contains("map-details.geojson"))
        assertFalse(offline.contains("street-markings.geojson"))
        assertTrue(offline.contains("\"type\":\"FeatureCollection\",\"features\":[]"))
        assertFalse(offline.contains("wayline.invalid"))
    }

    @Test
    fun namesTheFontsAndIconsAnAreaDrawsWith() {
        val latin = OfflineMapAssets.paths(setOf(0x1E00), devanagari = false)
        assertTrue(latin.containsAll(listOf("maps/sprites/light.json", "maps/sprites/dark@2x.png")))
        assertEquals(
            listOf("0-255", "256-511", "7680-7935", "8192-8447").map { "maps/fonts/Noto Sans Regular/$it.pbf" },
            latin.filter { it.endsWith(".pbf") },
        )
        assertTrue("maps/fonts/Noto Sans Devanagari Regular v1/57344-57599.pbf" in OfflineMapAssets.paths(setOf(0xE000), devanagari = true))
    }

    @Test
    fun findsFilesLeftFromADownloadThatWasCutShort() {
        val area = OfflineArea("a1", "Nairobi", 36.7, -1.4, 36.9, -1.2, "a1.pmtiles", "a1.places.json", 10, 1, 1, 0, 15)
        val files = listOf("a1.pmtiles", "a1.places.json", "a2.pmtiles", "pmtiles_extract_1.tmp")
        assertEquals(listOf("a2.pmtiles", "pmtiles_extract_1.tmp"), OfflineAreaStore.leftovers(files, listOf(area)))
    }

    @Test
    fun formatsBytesHumanReadably() {
        assertEquals("512 B", FormatBytes.format(512))
        assertEquals("10 KB", FormatBytes.format(10_240))
        assertEquals("2.5 MB", FormatBytes.format(2_621_440))
    }
}
