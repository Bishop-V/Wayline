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
import io.github.bishop_v.wayline.core.LonLat

/**
 * Follows the device's position with Android's own location service, without Google Play Services,
 * so the app works on de-Googled phones and can be built for F-Droid.
 */
@SuppressLint("MissingPermission") // Only runs while granted is true.
@Composable
fun LocationUpdates(granted: Boolean, onLocation: (LonLat) -> Unit) {
    val context = LocalContext.current
    val latest = rememberUpdatedState(onLocation)
    DisposableEffect(granted) {
        if (!granted) return@DisposableEffect onDispose { }
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        var best: Location? = null
        // Every method is implemented: before Android 11 the others have no default and a lambda would crash.
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                val current = best
                // Keep a coarse network fix from replacing a recent, more precise GPS one.
                if (current == null || location.accuracy <= current.accuracy || location.time - current.time > 20_000) {
                    best = location
                    latest.value(LonLat(location.longitude, location.latitude))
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
        for (provider in providers) {
            runCatching { manager.requestLocationUpdates(provider, 3_000L, 5f, listener, Looper.getMainLooper()) }
        }
        onDispose { manager.removeUpdates(listener) }
    }
}

fun hasLocationPermission(context: Context) = listOf(
    android.Manifest.permission.ACCESS_FINE_LOCATION,
    android.Manifest.permission.ACCESS_COARSE_LOCATION,
).any { androidx.core.content.ContextCompat.checkSelfPermission(context, it) == android.content.pm.PackageManager.PERMISSION_GRANTED }
