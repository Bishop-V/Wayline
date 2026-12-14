package io.github.bishop_v.wayline.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SelectedPinMotionTest {
    @Test
    fun growsFromNothingPastFullSizeAndSettles() {
        assertEquals(0f, SelectedPinMotion.growScale(0f))
        assertEquals(SelectedPinMotion.OVERSHOOT, SelectedPinMotion.growScale(0.6f), 0.001f)
        assertEquals(1f, SelectedPinMotion.growScale(1f), 0.001f)
        val sizes = (0..100).map { SelectedPinMotion.growScale(it / 100f) }
        assertTrue(sizes.all { it in 0f..SelectedPinMotion.OVERSHOOT + 0.001f })
    }

    @Test
    fun fadesInEarlyAndShrinksToNothing() {
        assertEquals(1f, SelectedPinMotion.growOpacity(0.15f), 0.001f)
        assertEquals(1f, SelectedPinMotion.shrinkScale(0f))
        assertEquals(0f, SelectedPinMotion.shrinkScale(1f), 0.001f)
        assertTrue(SelectedPinMotion.shrinkScale(0.5f) > 0.5f, "shrinking starts slowly, like CSS ease-in")
    }

    @Test
    fun matchesCssEaseCurves() {
        // CSS's ease-in-out, cubic-bezier(0.42, 0, 0.58, 1), passes through its middle.
        assertEquals(0.5f, SelectedPinMotion.cubicBezier(0.42f, 0f, 0.58f, 1f, 0.5f), 0.001f)
    }
}
