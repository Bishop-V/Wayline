package io.github.bishop_v.wayline.checks

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import org.junit.Test

/** Search by typing and by category, clear it, and open a place. */
class SearchTest : AppCheck() {
    @Test
    fun byTyping() {
        launch()
        type("Museum")
        see("Northside Museum")
        see("Station Museum")
        tapNamed("Clear search")
        gone("Northside Museum")
        gone(hasSetTextAction() and hasText("Museum", substring = true), "the words in the search field")

        type("Library")
        tap("Station Library")
        see(hasText("Directions") and hasClickAction(), "the place page's Directions button")
        see(hasText("Station Library") and hasSetTextAction().not(), "the place's name on its page")
    }

    @Test
    fun byCategory() {
        launch()
        searchCoffee()
        tapNamed("Close results")
        gone("4 results")
        see(chip("Parks"), "the category chips again")

        openNorthsideCoffee()
        tapNamed("Close")
        see("4 results")
        tapNamed("Close results")
        gone("Northside Coffee")
    }
}
