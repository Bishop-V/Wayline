package io.github.bishop_v.wayline

import android.Manifest
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Walks through the main screens in light and dark and keeps a picture of each in /data/local/tmp/wayline-screenshots,
 * for the app screenshots workflow to collect. The iOS app's UI test walks the same screens in the same order.
 * It expects the stand-in server (tests/apps/stub-server.mjs), whose places are named "<Area> Coffee".
 */
@RunWith(AndroidJUnit4::class)
class ScreenshotTour {
    @get:Rule
    val compose = createEmptyComposeRule()

    @get:Rule
    val location: GrantPermissionRule =
        GrantPermissionRule.grant(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

    private val folder = "/data/local/tmp/wayline-screenshots"

    private fun shell(command: String) {
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command).close()
        Thread.sleep(300)
    }

    private fun screenshot(name: String) {
        compose.waitForIdle()
        // A shell screencap catches the map too, which is drawn outside Compose.
        shell("screencap -p $folder/$name.png")
    }

    private fun waitForText(text: String, seconds: Long = 30) {
        compose.waitUntil(seconds * 1000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun walkThroughTheMainScreens() {
        shell("mkdir -p $folder")
        for (theme in listOf("light", "dark")) {
            shell("cmd uimode night ${if (theme == "dark") "yes" else "no"}")
            ActivityScenario.launch(MainActivity::class.java).use {
                try {
                    walk(theme)
                } catch (error: Throwable) {
                    screenshot("android-$theme-stopped")
                    throw error
                }
            }
        }
        shell("cmd uimode night no")
    }

    private fun layers() {
        compose.onNodeWithContentDescription("Layers").performClick()
        waitForText("Map details")
    }

    private fun walk(theme: String) {
        waitForText("Search Wayline")
        Thread.sleep(8_000) // the map's tiles and labels
        screenshot("android-$theme-1-map")

        layers()
        compose.onNodeWithText("Satellite").performClick()
        compose.onNodeWithText("Biking").performClick()
        Thread.sleep(1_000)
        screenshot("android-$theme-5-layers")
        shell("input keyevent KEYCODE_BACK")
        Thread.sleep(8_000) // the satellite pictures
        screenshot("android-$theme-6-satellite")
        layers()
        compose.onNodeWithText("Default").performClick()
        compose.onNodeWithText("Biking").performClick()
        shell("input keyevent KEYCODE_BACK")
        Thread.sleep(2_000)

        compose.onAllNodesWithText("Coffee").onFirst().performClick()
        waitForText("Northside Coffee")
        screenshot("android-$theme-2-search")

        compose.onAllNodesWithText("Northside Coffee").onFirst().performClick()
        waitForText("Directions")
        Thread.sleep(3_000)
        screenshot("android-$theme-3-place")

        compose.onAllNodesWithText("Directions").onFirst().performClick()
        waitForText("15 min", seconds = 45)
        Thread.sleep(3_000)
        screenshot("android-$theme-4-directions")
    }
}
