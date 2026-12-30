package io.github.bishop_v.wayline.checks

import android.app.UiAutomation
import android.graphics.Color
import android.os.Build
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Rotation, dark mode and the largest text: nothing is lost, cut off or drawn over something else. */
class DisplayTest : AppCheck() {
    @After
    fun restore() {
        instrumentation.uiAutomation.setRotation(UiAutomation.ROTATION_FREEZE_0)
        if (Build.VERSION.SDK_INT >= 29) shell("cmd uimode night no")
        shell("settings put system font_scale 1.0")
    }

    private fun placePageIsWhole() {
        see("Northside Coffee")
        present(hasText("Directions") and hasClickAction(), "the Directions button")
        present(hasText("Save") and hasClickAction(), "the Save button")
        present(hasText("Share") and hasClickAction(), "the Share button")
        see(hasContentDescription("Close"), "the place page's Close button")
    }

    private fun report(problems: List<String>) =
        assertTrue("${problems.size} layout problems:\n" + problems.joinToString("\n"), problems.isEmpty())

    private fun turn(rotation: Int, landscape: Boolean) {
        instrumentation.uiAutomation.setRotation(rotation)
        waitFor(if (landscape) "the screen to turn sideways" else "the screen to turn upright") {
            picture().let { (it.width > it.height) == landscape }
        }
        Thread.sleep(1_000)
    }

    @Test
    fun rotation() {
        launch()
        openNorthsideCoffee()
        turn(UiAutomation.ROTATION_FREEZE_90, landscape = true)
        placePageIsWhole()
        val problems = layoutProblems("Sideways")
        turn(UiAutomation.ROTATION_FREEZE_0, landscape = false)
        placePageIsWhole()
        report(problems + layoutProblems("Upright again"))
    }

    /** How light the pixel is at the foot of the screen's left edge, where the place page's panel is. */
    private fun panelLight(): Float {
        val shot = picture()
        val pixel = shot.getPixel(4, (shot.height * 0.75f).toInt())
        return (Color.red(pixel) + Color.green(pixel) + Color.blue(pixel)) / 765f
    }

    @Test
    fun darkMode() {
        assumeTrue("Android before 10 has no system dark theme", Build.VERSION.SDK_INT >= 29)
        launch()
        openNorthsideCoffee()
        assertTrue("The place page isn't light to begin with", panelLight() > 0.7f)
        shell("cmd uimode night yes")
        waitFor("the place page to turn dark") { panelLight() < 0.35f }
        placePageIsWhole()
        waitFor("the map to turn dark") { share(mapPixels(0.25f, 0.45f), "#90d0e8") < 0.005 }
        val problems = layoutProblems("Dark")
        shell("cmd uimode night no")
        waitFor("the place page to turn light again") { panelLight() > 0.7f }
        placePageIsWhole()
        report(problems)
    }

    @Test
    fun largestText() {
        shell("settings put system font_scale $largestText")
        launch()
        scenario.onActivity { assertTrue("The larger text didn't apply", it.resources.configuration.fontScale > 1.2f) }
        Thread.sleep(2_000)
        val problems = layoutProblems("First screen").toMutableList()
        searchCoffee()
        Thread.sleep(1_000)
        problems += layoutProblems("Results")
        tap("Northside Coffee")
        placePageIsWhole()
        Thread.sleep(1_000)
        problems += layoutProblems("Place page")
        tap(hasText("Directions") and hasClickAction(), "the Directions button")
        see("Add stop", 45)
        for (mode in listOf("Drive", "Transit", "Walk", "Bike")) {
            present(hasContentDescription("$mode,", substring = true), "the $mode chip")
        }
        Thread.sleep(2_000)
        problems += layoutProblems("Directions")
        report(problems)
    }
}
