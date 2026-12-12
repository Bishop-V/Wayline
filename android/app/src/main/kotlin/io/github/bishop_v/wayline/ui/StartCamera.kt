package io.github.bishop_v.wayline.ui

import android.annotation.SuppressLint
import android.content.Context
import android.location.LocationManager
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.Region
import io.github.bishop_v.wayline.core.StartView
import io.github.bishop_v.wayline.core.StartViews
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap

private const val PREFERENCES = "wayline-map"

/** Where to open the map: the last known position when location is allowed, else where it was left. */
fun startCamera(context: Context, region: Region, locationGranted: Boolean): CameraPosition {
    val start = StartViews.choose(region, if (locationGranted) lastKnownLocation(context) else null, savedView(context))
    return CameraPosition.Builder().target(LatLng(start.center.lat, start.center.lon)).zoom(start.zoom).build()
}

/** Keeps where the person left the map, on this device only, so it opens there next time. */
fun saveView(context: Context, position: CameraPosition) {
    val target = position.target ?: return
    context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit()
        .putFloat("lon", target.longitude.toFloat())
        .putFloat("lat", target.latitude.toFloat())
        .putFloat("zoom", position.zoom.toFloat())
        .apply()
}

private fun savedView(context: Context): StartView? {
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    if (!preferences.contains("zoom")) return null
    return StartView(
        LonLat(preferences.getFloat("lon", 0f).toDouble(), preferences.getFloat("lat", 0f).toDouble()),
        preferences.getFloat("zoom", StartViews.DEFAULT_ZOOM.toFloat()).toDouble(),
    )
}

@SuppressLint("MissingPermission") // Only called while location is allowed.
private fun lastKnownLocation(context: Context): LonLat? = runCatching {
    val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    manager.getProviders(true).mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
        .maxByOrNull { it.time }
        ?.let { LonLat(it.longitude, it.latitude) }
}.getOrNull()

/**
 * Moves the camera to the person: a short ease when they're close, and straight there when they're far, as if the
 * map had opened there, rather than rushing across the map.
 */
fun moveToLocation(map: MapLibreMap, viewportPx: Double, point: LonLat, zoom: Double = StartViews.LOCATION_ZOOM) {
    val target = LatLng(point.lat, point.lon)
    val current = map.cameraPosition
    val center = current.target ?: return map.moveCamera(CameraUpdateFactory.newLatLngZoom(target, zoom))
    val from = map.projection.toScreenLocation(center)
    val to = map.projection.toScreenLocation(target)
    val distance = Math.hypot((to.x - from.x).toDouble(), (to.y - from.y).toDouble())
    val nextZoom = maxOf(current.zoom, zoom)
    val update = CameraUpdateFactory.newLatLngZoom(target, nextZoom)
    if (StartViews.tooFarToAnimate(distance, viewportPx, nextZoom - current.zoom)) map.moveCamera(update)
    else map.easeCamera(update, 600)
}
