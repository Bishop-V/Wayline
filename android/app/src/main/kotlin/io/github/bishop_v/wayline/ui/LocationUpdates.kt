package io.github.bishop_v.wayline.ui

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import io.github.bishop_v.wayline.core.LocationFix
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.NavigationCore

/**
 * Follows the device's position with Android's own location service, without Google Play Services,
 * so the app works on de-Googled phones and can be built for F-Droid.
 */
@SuppressLint("MissingPermission") // Only runs while granted is true.
@Composable
fun LocationUpdates(
    granted: Boolean,
    navigationMode: Boolean = false,
    onFix: (LocationFix) -> Unit = {},
    onLocation: (LonLat) -> Unit,
) {
    val context = LocalContext.current
    val latest = rememberUpdatedState(onLocation)
    val latestFix = rememberUpdatedState(onFix)
    DisposableEffect(granted, navigationMode) {
        if (!granted) return@DisposableEffect onDispose { }
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        var best: Location? = null
        // Every method is implemented: before Android 11 the others have no default and a lambda would crash.
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                val current = best
                if (current == null || NavigationCore.replacesFix(
                        sameSource = location.provider == current.provider,
                        accuracy = location.accuracy.toDouble(),
                        currentAccuracy = current.accuracy.toDouble(),
                        gapMs = location.time - current.time,
                        navigating = navigationMode,
                    )
                ) {
                    best = location
                    val point = LonLat(location.longitude, location.latitude)
                    latest.value(point)
                    latestFix.value(
                        LocationFix(
                            point = point,
                            accuracy = if (location.hasAccuracy()) location.accuracy.toDouble() else 10.0,
                            bearing = if (location.hasBearing()) location.bearing.toDouble() else null,
                            speed = if (location.hasSpeed()) location.speed.toDouble() else null,
                            timestampMs = location.time,
                        ),
                    )
                }
            }

            override fun onProviderEnabled(provider: String) = Unit
            override fun onProviderDisabled(provider: String) = Unit

            @Deprecated("Deprecated in Android")
            override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) = Unit
        }
        val providers = buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(LocationManager.FUSED_PROVIDER)
            add(LocationManager.GPS_PROVIDER)
            add(LocationManager.NETWORK_PROVIDER)
        }.filter { runCatching { manager.isProviderEnabled(it) }.getOrDefault(false) }
        providers.mapNotNull { runCatching { manager.getLastKnownLocation(it) }.getOrNull() }
            .maxByOrNull { it.time }
            ?.let { listener.onLocationChanged(it) }
        val intervalMs = if (navigationMode) 1_000L else 3_000L
        val minDistanceMeters = if (navigationMode) 1f else 5f
        for (provider in providers) {
            runCatching { manager.requestLocationUpdates(provider, intervalMs, minDistanceMeters, listener, Looper.getMainLooper()) }
        }
        onDispose { manager.removeUpdates(listener) }
    }
}

fun hasLocationPermission(context: Context) = listOf(
    android.Manifest.permission.ACCESS_FINE_LOCATION,
    android.Manifest.permission.ACCESS_COARSE_LOCATION,
).any { androidx.core.content.ContextCompat.checkSelfPermission(context, it) == android.content.pm.PackageManager.PERMISSION_GRANTED }
