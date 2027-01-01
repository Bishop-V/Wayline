package io.github.bishop_v.wayline.checks

import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isToggleable
import org.junit.Test

/** Switching a layer changes the map, and switching it off changes it back. */
class LayersTest : AppCheck() {
    private fun toggle(layer: String) {
        tapNamed("Layers")
        see("Map details")
        tap(hasText(layer) and isToggleable(), "the $layer layer")
        back()
        gone("Map details")
    }

    /** [color] is the layer's own colour in the map style, which nothing else on the map has. */
    private fun switches(layer: String, color: String) {
        fun drawn() = share(mapPixels(0.28f, 0.60f), color, 10)
        waitFor("no $layer lines while the layer is off", 30) { drawn() < 0.0005 }
        toggle(layer)
        waitFor("$layer lines ($color) on the map with the layer on", 30) { drawn() > 0.002 }
        toggle(layer)
        waitFor("the $layer lines to leave the map with the layer off again", 30) { drawn() < 0.0005 }
    }

    @Test
    fun biking() {
        launch()
        waitFor("a drawn map", 60) { share(mapPixels(), "#90d0e8") > 0.01 }
        switches("Biking", "#1e7b34")
    }

    @Test
    fun transit() {
        launch()
        waitFor("a drawn map", 60) { share(mapPixels(), "#90d0e8") > 0.01 }
        switches("Transit", "#d13f52")
    }
}
