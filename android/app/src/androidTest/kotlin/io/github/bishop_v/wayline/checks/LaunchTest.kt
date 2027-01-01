package io.github.bishop_v.wayline.checks

import androidx.lifecycle.Lifecycle
import org.junit.Assert.assertEquals
import org.junit.Test

/** The app opens, the map draws and the app stays up. */
class LaunchTest : AppCheck() {
    @Test
    fun appOpensAndDrawsTheMap() {
        launch()
        see(chip("Restaurants"), "the category chips")
        see("Explore")
        seeNamed("Layers")
        seeNamed("Directions")

        // The stand-in map has water, a park and roads everywhere. A blank canvas or a map that never drew has none.
        var seen = ""
        try {
            waitFor("a drawn map", seconds = 60) {
                val pixels = mapPixels()
                val colors = pixels.asIterable().groupingBy { it and 0xF0F0F0 }.eachCount()
                    .filter { it.value > pixels.size / 200 }
                seen = colors.entries.sortedByDescending { it.value }
                    .joinToString { String.format("#%06X %d%%", it.key, it.value * 100 / pixels.size) }
                colors.size >= 3 && share(pixels, "#90d0e8") > 0.01
            }
        } catch (error: AssertionError) {
            throw AssertionError("The map did not draw: the map area holds only $seen, and no water.")
        }

        Thread.sleep(5_000)
        // Answers only while the app's main thread is free.
        scenario.onActivity { }
        assertEquals("The app is no longer in front", Lifecycle.State.RESUMED, scenario.state)
        see("Search Wayline")
    }
}
