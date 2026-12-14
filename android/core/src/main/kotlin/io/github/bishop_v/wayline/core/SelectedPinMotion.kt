package io.github.bishop_v.wayline.core

/**
 * How the selected place's red pin comes and goes, as in Google Maps: it grows out of the place's point when the place
 * is picked, overshoots a little and settles, and shrinks back into the point when the place is let go. The timings
 * and curves match the web map's (src/pin-animation.ts and the selected-pin keyframes in src/style.css).
 */
object SelectedPinMotion {
    const val GROW_MS = 300L
    const val SHRINK_MS = 160L
    /** The largest the pin gets while growing, against its full size. */
    const val OVERSHOOT = 1.12f
    private const val PEAK = 0.6f
    private const val FADE_IN = 0.15f

    /** The pin's size [fraction] of the way through growing in: up to [OVERSHOOT] by 60%, then back to full size. */
    fun growScale(fraction: Float): Float {
        val t = fraction.coerceIn(0f, 1f)
        return if (t < PEAK) OVERSHOOT * cubicBezier(0.2f, 0f, 0f, 1f, t / PEAK)
        else OVERSHOOT + (1f - OVERSHOOT) * cubicBezier(0.4f, 0f, 0.2f, 1f, (t - PEAK) / (1f - PEAK))
    }

    /** The pin fades in over the first part of growing, so it doesn't start as a speck. */
    fun growOpacity(fraction: Float): Float = cubicBezier(0.2f, 0f, 0f, 1f, (fraction / FADE_IN).coerceIn(0f, 1f))

    /** The pin's size, and its opacity, [fraction] of the way through shrinking away. */
    fun shrinkScale(fraction: Float): Float = 1f - cubicBezier(0.4f, 0f, 1f, 1f, fraction.coerceIn(0f, 1f))

    /** A CSS cubic-bezier timing curve from (0, 0) to (1, 1), evaluated at [x]. */
    fun cubicBezier(x1: Float, y1: Float, x2: Float, y2: Float, x: Float): Float {
        if (x <= 0f) return 0f
        if (x >= 1f) return 1f
        fun at(a: Float, b: Float, s: Float): Float {
            val r = 1 - s
            return 3 * r * r * s * a + 3 * r * s * s * b + s * s * s
        }
        // x(s) always rises on these curves, so halving the interval finds s for this x.
        var low = 0f
        var high = 1f
        repeat(30) {
            val middle = (low + high) / 2
            if (at(x1, x2, middle) < x) low = middle else high = middle
        }
        return at(y1, y2, (low + high) / 2)
    }
}
