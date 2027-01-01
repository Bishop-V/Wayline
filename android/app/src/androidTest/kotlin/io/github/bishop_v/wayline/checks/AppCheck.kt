package io.github.bishop_v.wayline.checks

import android.Manifest
import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import io.github.bishop_v.wayline.MainActivity
import org.junit.rules.RuleChain
import org.junit.rules.TestRule
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.Rule
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.abs

/** Where a failed check leaves its picture, for tests/apps/android-checks.sh to collect. */
private const val FAILURE_PICTURE = "/data/local/tmp/wayline-check.png"

/** The stand-in server, as the emulator sees the computer it runs on. */
private const val STUB = "http://10.0.2.2:8787"

/** How long a check may run before its threads are written to the log: under the script's limit. */
private const val STUCK_AFTER_MS = 240_000L

/**
 * What every check of the app shares. The checks expect the stand-in server started with STUB_CHECKS=1
 * (tests/apps/stub-server.mjs), and tests/apps/android-checks.sh runs each one in a freshly cleared app.
 */
abstract class AppCheck {
    val compose = createEmptyComposeRule()

    private val pictureOnFailure = object : TestWatcher() {
        override fun failed(e: Throwable, description: Description) = shell("screencap -p $FAILURE_PICTURE")
    }

    // A check that hangs says nothing of where: its threads go to the log before the script gives up on it.
    private val stacksWhenStuck = object : TestWatcher() {
        private val watch = Handler(HandlerThread("watch").apply { start() }.looper)

        override fun starting(description: Description) {
            watch.postDelayed(::logThreads, STUCK_AFTER_MS)
        }

        override fun finished(description: Description) = watch.removeCallbacksAndMessages(null)

        private fun logThreads() {
            val waiting = Thread.getAllStackTraces().filterKeys { it.name == "main" || it.name.startsWith("Instr") }
            for ((thread, stack) in waiting) {
                Log.i("WaylineCheck", "stuck, thread ${thread.name} is ${thread.state}")
                stack.take(30).forEach { Log.i("WaylineCheck", "  at $it") }
            }
        }
    }

    @get:Rule
    val rules: TestRule = RuleChain
        .outerRule(stacksWhenStuck)
        .around(GrantPermissionRule.grant(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        .around(compose)
        .around(pictureOnFailure)

    val instrumentation: Instrumentation get() = InstrumentationRegistry.getInstrumentation()

    lateinit var scenario: ActivityScenario<MainActivity>

    /** Runs a shell command and waits for it to finish. */
    fun shell(command: String) {
        val output = instrumentation.uiAutomation.executeShellCommand(command)
        ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
    }

    /** Switches the stand-in server between answering and hanging up on every request. */
    fun serverDown(down: Boolean) {
        val connection = URL("$STUB/stub/faults?down=$down").openConnection() as HttpURLConnection
        try {
            check(connection.responseCode == 200) { "The stand-in server didn't take the fault switch" }
        } finally {
            connection.disconnect()
        }
    }

    fun launch() {
        scenario = ActivityScenario.launch(MainActivity::class.java)
        see("Search Wayline", seconds = 60)
    }

    // What's on screen.

    private fun roots(): List<SemanticsNode> =
        compose.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false)

    private fun tree(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap { tree(it) }

    fun allNodes(): List<SemanticsNode> = roots().flatMap { tree(it) }

    private fun words(node: SemanticsNode): List<String> =
        node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
            node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
            listOfNotNull(node.config.getOrNull(SemanticsProperties.EditableText)?.text)

    fun screenWords(): List<String> = allNodes().filter(::visible).flatMap(::words).filter { it.isNotBlank() }.distinct()

    private fun visible(node: SemanticsNode) = node.boundsInRoot.width > 0 && node.boundsInRoot.height > 0

    /** Waits for [what] to become true, and says what was on screen when it didn't. */
    fun waitFor(what: String, seconds: Long = 30, condition: () -> Boolean) {
        // Kept in the log, to show how far a check that never finishes got.
        Log.i("WaylineCheck", "waiting for $what")
        val end = SystemClock.uptimeMillis() + seconds * 1000
        while (true) {
            compose.waitForIdle()
            if (condition()) return
            if (SystemClock.uptimeMillis() > end) {
                throw AssertionError("Expected $what within $seconds s. On screen: ${screenWords().joinToString(" | ")}")
            }
            Thread.sleep(250)
        }
    }

    fun nodes(matcher: SemanticsMatcher): List<SemanticsNode> =
        compose.onAllNodes(matcher).fetchSemanticsNodes(atLeastOneRootRequired = false)

    fun onScreen(matcher: SemanticsMatcher) = nodes(matcher).any(::visible)

    fun see(matcher: SemanticsMatcher, what: String, seconds: Long = 30) = waitFor(what, seconds) { onScreen(matcher) }
    fun see(text: String, seconds: Long = 30) = see(hasText(text), "the text \"$text\"", seconds)
    fun seeNamed(name: String, seconds: Long = 30) = see(hasContentDescription(name), "something named \"$name\"", seconds)

    fun gone(matcher: SemanticsMatcher, what: String) = waitFor("$what to be gone") { !onScreen(matcher) }
    fun gone(text: String) = gone(hasText(text), "the text \"$text\"")

    /** Taps the first match, scrolling it into view first when it's in a list or a row that scrolls. */
    fun tap(matcher: SemanticsMatcher, what: String, seconds: Long = 30) {
        waitFor(what, seconds) { nodes(matcher).isNotEmpty() }
        if (!onScreen(matcher)) compose.onAllNodes(matcher)[0].performScrollTo()
        see(matcher, what, seconds)
        val index = nodes(matcher).indexOfFirst(::visible)
        compose.onAllNodes(matcher)[index].performClick()
        compose.waitForIdle()
    }

    fun tap(text: String) = tap(hasText(text) and hasClickAction(), "a button or row \"$text\"")
    fun tapNamed(name: String) = tap(hasContentDescription(name), "a control named \"$name\"")

    /** Brings something in a list into view and checks that it shows. */
    fun present(matcher: SemanticsMatcher, what: String) {
        waitFor(what) { nodes(matcher).isNotEmpty() }
        if (!onScreen(matcher)) compose.onAllNodes(matcher)[0].performScrollTo()
        see(matcher, what)
    }

    fun type(text: String) {
        tap(hasSetTextAction(), "the search field")
        compose.onAllNodes(hasSetTextAction())[0].performTextInput(text)
    }

    fun back() {
        compose.waitForIdle()
        shell("input keyevent KEYCODE_BACK")
        Thread.sleep(700)
    }

    /** The "Coffee" chip under the search bar, not the search field that then shows the same word. */
    fun chip(title: String) = hasText(title) and hasClickAction() and hasSetTextAction().not()

    fun searchCoffee() {
        tap(chip("Coffee"), "the Coffee category chip")
        see("4 results")
        see("Northside Coffee")
    }

    fun openNorthsideCoffee() {
        searchCoffee()
        tap("Northside Coffee")
        see(hasText("Directions") and hasClickAction(), "the place page's Directions button")
        see("Northside Coffee")
    }

    // Buttons of other apps: the intent is counted and stopped, so nothing has to be installed to handle it.

    fun expectIntent(filter: IntentFilter, what: String, action: () -> Unit) {
        val monitor = Instrumentation.ActivityMonitor(filter, Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null), true)
        instrumentation.addMonitor(monitor)
        try {
            action()
            waitFor(what, 10) { monitor.hits > 0 }
        } finally {
            instrumentation.removeMonitor(monitor)
        }
    }

    fun dialFilter() = IntentFilter(Intent.ACTION_DIAL).apply { addDataScheme("tel") }
    fun webFilter() = IntentFilter(Intent.ACTION_VIEW).apply { addDataScheme("https") }
    fun chooserFilter() = IntentFilter(Intent.ACTION_CHOOSER)

    // Pictures of the screen, which catch the map too: it is drawn outside Compose.

    fun picture(): Bitmap {
        compose.waitForIdle()
        val shot = checkNotNull(instrumentation.uiAutomation.takeScreenshot()) { "Android gave no screenshot" }
        return shot.copy(Bitmap.Config.ARGB_8888, false)
    }

    /**
     * The pixels of a band of the map that no panel covers, between [from] and [to] of the screen's height and clear
     * of the buttons at its right side.
     */
    fun mapPixels(from: Float = 0.30f, to: Float = 0.50f): IntArray {
        val shot = picture()
        val left = (shot.width * 0.04f).toInt()
        val width = (shot.width * 0.74f).toInt()
        val top = (shot.height * from).toInt()
        val height = (shot.height * (to - from)).toInt()
        return IntArray(width * height).also { shot.getPixels(it, 0, width, left, top, width, height) }
    }

    fun share(pixels: IntArray, color: String, tolerance: Int = 8): Double {
        val wanted = Color.parseColor(color)
        return pixels.count {
            abs(Color.red(it) - Color.red(wanted)) <= tolerance &&
                abs(Color.green(it) - Color.green(wanted)) <= tolerance &&
                abs(Color.blue(it) - Color.blue(wanted)) <= tolerance
        }.toDouble() / pixels.size
    }

    // Layout: nothing cut off and nothing on top of something else.

    private fun scrolls(node: SemanticsNode): Pair<Boolean, Boolean> {
        var across = false
        var down = false
        var at: SemanticsNode? = node
        while (at != null) {
            if (at.config.getOrNull(SemanticsProperties.HorizontalScrollAxisRange) != null) across = true
            if (at.config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) != null) down = true
            at = at.parent
        }
        return across to down
    }

    private fun label(node: SemanticsNode) = "\"" + words(node).joinToString(", ").take(60) + "\""

    private fun isAbove(node: SemanticsNode, other: SemanticsNode): Boolean =
        generateSequence(other.parent) { it.parent }.any { it.id == node.id }

    /** Text and named controls that are cut short, clipped by their panel, or drawn over each other. */
    fun layoutProblems(screen: String): List<String> {
        compose.waitForIdle()
        return roots().flatMap { rootProblems(it) }.distinct().map { "$screen: $it" }
    }

    private fun rootProblems(root: SemanticsNode): List<String> {
        val shown = tree(root).filter { visible(it) && words(it).any(String::isNotBlank) }
        return shown.flatMap { cutShort(it) + clipped(it) } + overlaps(shown)
    }

    private fun cutShort(node: SemanticsNode): List<String> {
        // A text field scrolls its own words.
        if (node.config.getOrNull(SemanticsProperties.EditableText) != null) return emptyList()
        val layout = node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action ?: return emptyList()
        val results = mutableListOf<TextLayoutResult>()
        compose.runOnUiThread { layout(results) }
        val lost = results.firstOrNull(::losesWords) ?: return emptyList()
        return listOf("text ${label(node)} is cut short: ${lost.lineCount} lines in ${lost.size}, the last ending at " +
            lost.getLineBottom(lost.lineCount - 1))
    }

    /**
     * Whether some of a text can't be read: an ellipsis, a line past the last one allowed, or lines that don't fit
     * the room. [TextLayoutResult.hasVisualOverflow] is also set for text that shows in full.
     */
    private fun losesWords(text: TextLayoutResult): Boolean {
        val lines = 0 until text.lineCount
        return text.multiParagraph.didExceedMaxLines ||
            lines.any { text.isLineEllipsized(it) || text.getLineRight(it) - text.getLineLeft(it) > text.size.width + 1 } ||
            lines.lastOrNull()?.let { text.getLineBottom(it) > text.size.height + 1 } == true
    }

    /** Smaller on screen than it is, other than what's scrolled out of a list or row. */
    private fun clipped(node: SemanticsNode): List<String> {
        val (across, down) = scrolls(node)
        val bounds = node.boundsInRoot
        return listOfNotNull(
            "${label(node)} is clipped at the side".takeIf { !across && node.size.width - bounds.width > 2 },
            "${label(node)} is clipped top or bottom".takeIf { !down && node.size.height - bounds.height > 2 },
        )
    }

    private fun overlaps(shown: List<SemanticsNode>): List<String> {
        val leaves = shown.filter { node -> shown.none { it.id != node.id && isAbove(node, it) } }
        return leaves.flatMapIndexed { index, one ->
            leaves.drop(index + 1).filter { covers(one, it) }.map { "${label(one)} overlaps ${label(it)}" }
        }
    }

    private fun covers(one: SemanticsNode, two: SemanticsNode): Boolean {
        if (isAbove(one, two) || isAbove(two, one)) return false
        val a = one.boundsInRoot
        val b = two.boundsInRoot
        return minOf(a.right, b.right) - maxOf(a.left, b.left) > 4 && minOf(a.bottom, b.bottom) - maxOf(a.top, b.top) > 4
    }

    val largestText: Float get() = if (Build.VERSION.SDK_INT >= 34) 2.0f else 1.3f
}
