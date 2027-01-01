package io.github.bishop_v.wayline.checks

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelected
import org.junit.Test

/** A route shows, the travel modes switch, and Back returns the way it came. */
class DirectionsTest : AppCheck() {
    private fun mode(name: String) = hasContentDescription("$name,", substring = true)

    /** Waits for the chosen mode's trip: its chip on, its time, and its line on the map in its colour. */
    private fun routeFor(name: String, time: String, color: String) {
        see(mode(name) and isSelected(), "the $name chip to be chosen")
        see(hasContentDescription("$name, $time"), "$name to take $time")
        waitFor("the $name trip in the list", 45) { nodes(hasText(time)).size >= 2 }
        waitFor("the $name route's line ($color) on the map", 30) { share(mapPixels(0.34f, 0.50f), color, 12) > 0.0005 }
    }

    @Test
    fun routeModesAndBack() {
        launch()
        openNorthsideCoffee()
        tap(hasText("Directions") and hasClickAction(), "the Directions button")
        see("Add stop", 45)

        tap(mode("Drive"), "the Drive chip")
        routeFor("Drive", "10 min", "#3269AA")
        see("Start")
        tap(mode("Transit"), "the Transit chip")
        routeFor("Transit", "15 min", "#0055AA")
        gone("Start")
        tap(mode("Walk"), "the Walk chip")
        routeFor("Walk", "25 min", "#77539C")
        // A chip is named for its mode alone until its time has come.
        tap(hasContentDescription("Bike", substring = true) and hasClickAction(), "the Bike chip")
        routeFor("Bike", "14 min", "#17765D")

        back()
        gone("Add stop")
        see(hasText("Directions") and hasClickAction(), "Back from directions to return to the place page")
        see("Northside Coffee")
        back()
        see("4 results")
        back()
        gone("4 results")
        see(chip("Coffee"), "Back from the results to return to the first screen")
        see("Explore")
    }
}
