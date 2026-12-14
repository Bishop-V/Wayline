package io.github.bishop_v.wayline.core

import kotlin.math.abs

/** Where the map first opens. Zoom is in MapLibre levels, as on the web. */
data class StartView(val center: LonLat, val zoom: Double)

object StartViews {
    /** The zoom the map opens at, and moves to, for the person's own location. */
    const val LOCATION_ZOOM = 14.5

    /** The zoom the map opens at when nothing is known yet. */
    const val DEFAULT_ZOOM = 11.0

    /**
     * Where to open the map, as Google Maps does: at the person's last known position when location is allowed,
     * otherwise where they last left the map, otherwise the region's own centre. Points off the map are skipped.
     */
    fun choose(region: Region, lastLocation: LonLat?, savedView: StartView?): StartView = when {
        lastLocation != null && region.onMap(lastLocation) -> StartView(lastLocation, LOCATION_ZOOM)
        savedView != null && region.onMap(savedView.center) -> savedView
        else -> StartView(region.center, DEFAULT_ZOOM)
    }

    /**
     * Whether a camera move is too far to animate. A long fly, or a zoom from far out down to streets, reads as a
     * jarring rush, so far moves jump straight there instead. distancePx is how far the target is from the view's
     * centre, in screen pixels at the current zoom.
     */
    fun tooFarToAnimate(distancePx: Double, viewportPx: Double, zoomChange: Double) =
        abs(zoomChange) > 3 || distancePx > viewportPx * 1.5
}
