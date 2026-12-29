package io.github.bishop_v.wayline.checks

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import org.junit.Test

/** The place page's main rows and buttons are there, and each does something. */
class PlacePageTest : AppCheck() {
    private fun button(text: String) = hasText(text) and hasClickAction()

    @Test
    fun rowsAndButtons() {
        launch()
        openNorthsideCoffee()

        present(hasContentDescription("Address"), "the address row")
        present(hasText("12 Main Street", substring = true), "the address")

        tap(hasText("Open", substring = true) and hasClickAction(), "the hours row")
        present(hasContentDescription("Hide hours"), "the hours for the week after tapping the hours row")
        present(hasText("Monday"), "Monday's hours")

        expectIntent(webFilter(), "the website row to open the website") {
            tap(hasText("example.org/cafe") and hasClickAction(), "the website row")
        }
        expectIntent(dialFilter(), "the phone row to open the dialer") {
            tap(hasText("+1 555 0100") and hasClickAction(), "the phone row")
        }
        expectIntent(dialFilter(), "the Call button to open the dialer") { tap(button("Call"), "the Call button") }
        expectIntent(chooserFilter(), "the Share button to offer somewhere to share to") {
            tap(button("Share"), "the Share button")
        }

        tap(button("Save"), "the Save button")
        see("Save to a list")
        see("Want to go")
        tap(button("Done"), "the list picker's Done button")
        gone("Save to a list")

        tap("Reviews")
        see("No reviews yet.")
        tap("About")
        expectIntent(webFilter(), "\"View or edit in OpenStreetMap\" to open it") {
            tap(button("View or edit in OpenStreetMap"), "the OpenStreetMap link")
        }
        tap("Overview")

        tap(button("Directions"), "the Directions button")
        see("Add stop")
        tapNamed("Close directions")
        see(button("Save"), "the place page again")

        tapNamed("Close")
        gone(button("Directions"), "the place page")
    }
}
