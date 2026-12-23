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
    fun formatsBytesHumanReadably() {
        assertEquals("512 B", FormatBytes.format(512))
        assertEquals("10 KB", FormatBytes.format(10_240))
        assertEquals("2.5 MB", FormatBytes.format(2_621_440))
    }
}
