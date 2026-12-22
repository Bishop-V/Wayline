/// How the selected place's red pin comes and goes: it grows out of the place's point when the place is picked,
/// overshoots a little and settles, and shrinks back into the point when the place is let go. The timings and curves
/// match the web map's (src/pin-animation.ts and the selected-pin keyframes in src/style.css).
public enum SelectedPinMotion {
    public static let growMs = 300
    public static let shrinkMs = 160
    /// The largest the pin gets while growing, against its full size.
    public static let overshoot: Float = 1.12
    private static let peak: Float = 0.6
    private static let fadeIn: Float = 0.15

    /// The pin's size `fraction` of the way through growing in: up to `overshoot` by 60%, then back to full size.
    public static func growScale(_ fraction: Float) -> Float {
        let t = min(max(fraction, 0), 1)
        if t < peak { return overshoot * cubicBezier(0.2, 0, 0, 1, t / peak) }
        return overshoot + (1 - overshoot) * cubicBezier(0.4, 0, 0.2, 1, (t - peak) / (1 - peak))
    }

    /// The pin fades in over the first part of growing, so it doesn't start as a speck.
    public static func growOpacity(_ fraction: Float) -> Float {
        cubicBezier(0.2, 0, 0, 1, min(max(fraction / fadeIn, 0), 1))
    }

    /// The pin's size, and its opacity, `fraction` of the way through shrinking away.
    public static func shrinkScale(_ fraction: Float) -> Float {
        1 - cubicBezier(0.4, 0, 1, 1, min(max(fraction, 0), 1))
    }

    /// A CSS cubic-bezier timing curve from (0, 0) to (1, 1), evaluated at `x`.
    public static func cubicBezier(_ x1: Float, _ y1: Float, _ x2: Float, _ y2: Float, _ x: Float) -> Float {
        if x <= 0 { return 0 }
        if x >= 1 { return 1 }
        func at(_ a: Float, _ b: Float, _ s: Float) -> Float {
            let r = 1 - s
            return 3 * r * r * s * a + 3 * r * s * s * b + s * s * s
        }
        // x(s) always rises on these curves, so halving the interval finds s for this x.
        var low: Float = 0
        var high: Float = 1
        for _ in 0..<30 {
            let middle = (low + high) / 2
            if at(x1, x2, middle) < x { low = middle } else { high = middle }
        }
        return at(y1, y2, (low + high) / 2)
    }
}
