package io.github.bishop_v.wayline.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import io.github.bishop_v.wayline.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

private val imageCache = LruCache<String, Bitmap>(24)

/** A picture from the web, such as a place photo from Wikimedia Commons, shrunk to a phone-sized bitmap. */
@Composable
fun RemoteImage(url: String, description: String, modifier: Modifier = Modifier) {
    var bitmap by remember(url) { mutableStateOf(imageCache.get(url)) }
    LaunchedEffect(url) {
        if (bitmap != null) return@LaunchedEffect
        bitmap = withContext(Dispatchers.IO) { runCatching { download(url) }.getOrNull() }?.also { imageCache.put(url, it) }
    }
    val loaded = bitmap
    if (loaded != null) {
        Image(loaded.asImageBitmap(), contentDescription = description, contentScale = ContentScale.Crop, modifier = modifier)
    } else {
        Box(modifier.background(MaterialTheme.colorScheme.surfaceVariant))
    }
}

private fun download(address: String): Bitmap? {
    val connection = URL(address).openConnection() as HttpURLConnection
    connection.setRequestProperty("User-Agent", "Wayline-Android/${BuildConfig.VERSION_NAME} (+https://github.com/Bishop-V/Wayline)")
    connection.connectTimeout = 15_000
    connection.readTimeout = 20_000
    return try {
        val bytes = connection.inputStream.use { it.readBytes() }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= 800) sample *= 2
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    } finally {
        connection.disconnect()
    }
}
