package io.github.bishop_v.wayline.core

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NativeStyleTest {
    @Test
    fun pointsTheBundledStyleAtTheServer() {
        val style = File("../app/src/main/assets/styles/light.json").readText()
        val resolved = NativeStyle.resolve(style, "https://example.org/wayline", "https://example.org/wayline/maps/calgary.abc.pmtiles")
        assertFalse(resolved.contains("wayline.invalid"))
        assertTrue(resolved.contains("\"pmtiles://https://example.org/wayline/maps/calgary.abc.pmtiles\""))
        assertTrue(resolved.contains("\"https://example.org/wayline/maps/sprites/light\""))
        assertTrue(resolved.contains("https://example.org/wayline/maps/fonts/{fontstack}/{range}.pbf"))
    }

    @Test
    fun replacesOnlyTheArchiveUrl() {
        val style = """{"sources":{"basemap":{"url":"pmtiles://https://wayline.invalid/maps/calgary.pmtiles"}},"sprite":"https://wayline.invalid/maps/sprites/dark"}"""
        assertEquals(
            """{"sources":{"basemap":{"url":"pmtiles://https://a.test/maps/x.pmtiles"}},"sprite":"https://a.test/maps/sprites/dark"}""",
            NativeStyle.resolve(style, "https://a.test/", "https://a.test/maps/x.pmtiles"),
        )
    }
}
