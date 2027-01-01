package io.github.bishop_v.wayline.checks

import android.util.Log
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckPreset
import com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckResult.AccessibilityCheckResultType
import com.google.android.apps.common.testing.accessibility.framework.Parameters
import com.google.android.apps.common.testing.accessibility.framework.uielement.AccessibilityHierarchyAndroid
import com.google.android.apps.common.testing.accessibility.framework.utils.contrast.BitmapImage
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

/**
 * Google's open source Accessibility Test Framework, which Android's own accessibility tools use, on each main
 * screen: names on controls, touch target sizes and contrast, among its checks.
 */
class AccessibilityTest : AppCheck() {
    private fun checkScreen(screen: String) {
        Thread.sleep(2_000)
        val shot = picture()
        val automation = instrumentation.uiAutomation
        val root = checkNotNull(automation.rootInActiveWindow) { "Android gave no accessibility tree for $screen" }
        val hierarchy = AccessibilityHierarchyAndroid.newBuilder(root, instrumentation.targetContext).build()
        val parameters = Parameters()
        parameters.putScreenCapture(BitmapImage(shot))
        val failures = mutableListOf<String>()
        for (check in AccessibilityCheckPreset.getAccessibilityHierarchyChecksForPreset(AccessibilityCheckPreset.LATEST)) {
            for (result in check.runCheckOnHierarchy(hierarchy, null, parameters)) {
                val type = result.type
                if (type != AccessibilityCheckResultType.ERROR && type != AccessibilityCheckResultType.WARNING) continue
                val element = result.element
                val words = listOfNotNull(element?.text, element?.contentDescription).joinToString(", ").take(60)
                val line = "$screen: ${check.javaClass.simpleName}: \"$words\" at ${element?.boundsInScreen}: " +
                    result.getMessage(Locale.US)
                // Warnings are guesses the framework wants a person to look at, so they're logged, not failed.
                if (type == AccessibilityCheckResultType.ERROR) failures += line else Log.i("WaylineCheck", "warning: $line")
            }
        }
        assertTrue("${failures.size} accessibility problems:\n" + failures.joinToString("\n"), failures.isEmpty())
    }

    @Test
    fun firstScreen() {
        launch()
        see(chip("Coffee"), "the category chips")
        checkScreen("First screen")
    }

    @Test
    fun search() {
        launch()
        type("Museum")
        see("Northside Museum")
        checkScreen("Search")
    }

    @Test
    fun results() {
        launch()
        searchCoffee()
        checkScreen("Results")
    }

    @Test
    fun placePage() {
        launch()
        openNorthsideCoffee()
        present(hasText("12 Main Street", substring = true), "the address")
        checkScreen("Place page")
    }

    @Test
    fun directions() {
        launch()
        openNorthsideCoffee()
        tap(hasText("Directions") and hasClickAction(), "the Directions button")
        see("Add stop", 45)
        waitFor("the trip", 45) { nodes(hasText("15 min")).size >= 2 }
        checkScreen("Directions")
    }

    @Test
    fun layers() {
        launch()
        tapNamed("Layers")
        see("Map details")
        checkScreen("Layers")
    }

    @Test
    fun savedLists() {
        launch()
        tap(hasText("You") and hasClickAction(), "the You tab")
        see("Want to go")
        checkScreen("You")
    }
}
