package io.github.bishop_v.wayline.checks

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test

/** With the server unreachable the app says so in plain words, stays up, and works again when it's back. */
class ServerDownTest : AppCheck() {
    @After
    fun restore() = serverDown(false)

    private fun onlyPlainWords() {
        val technical = Regex("Exception|java\\.|okhttp|10\\.0\\.2\\.2|HTTP|ECONN|\\bnull\\b|stream|socket", RegexOption.IGNORE_CASE)
        val found = screenWords().filter { technical.containsMatchIn(it) }
        assertTrue("Technical words on screen: $found", found.isEmpty())
    }

    @Test
    fun plainMessages() {
        serverDown(true)
        launch()
        tap(hasText("Explore") and hasClickAction(), "the Explore tab")
        see("Nearby places are unavailable right now.", 60)
        onlyPlainWords()

        type("Museum")
        see("Search is unavailable right now.", 60)
        onlyPlainWords()
        tapNamed("Clear search")
        tapNamed("Back")

        tap(chip("Coffee"), "the Coffee category chip")
        see("Search is unavailable right now.", 60)
        onlyPlainWords()
        tapNamed("Close results")

        serverDown(false)
        tap(hasText("Try again"), "Try again under the nearby places")
        gone("Nearby places are unavailable right now.")
        searchCoffee()
    }
}
