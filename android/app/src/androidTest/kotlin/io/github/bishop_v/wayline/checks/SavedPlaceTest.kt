package io.github.bishop_v.wayline.checks

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import org.junit.Test

/**
 * A saved place is still saved after the app is closed. The two steps run in that order, each in its own process
 * of the app, and the app's data is cleared before the first only (tests/apps/android-checks.sh).
 */
class SavedPlaceTest : AppCheck() {
    @Test
    fun step1Save() {
        launch()
        openNorthsideCoffee()
        tap(hasText("Save") and hasClickAction(), "the Save button")
        see("Save to a list")
        tap("Want to go")
        tap("Done")
        seeNamed("Saved in Want to go")
        // Stopping the activity writes what's waiting to be written, as leaving the app does.
        scenario.close()
    }

    @Test
    fun step2StillSavedAfterReopening() {
        launch()
        tap(hasText("You") and hasClickAction(), "the You tab")
        tap("Want to go")
        present(hasText("Northside Coffee"), "the saved place on the Want to go list after reopening the app")
        tap("Northside Coffee")
        present(hasContentDescription("Saved in Want to go"), "the place page to still say Saved")
    }
}
