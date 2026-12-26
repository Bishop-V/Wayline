package io.github.bishop_v.wayline

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import io.github.bishop_v.wayline.ui.WaylineScreen
import io.github.bishop_v.wayline.ui.WaylineTheme
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/** Delivers OpenStreetMap OAuth redirect URIs from MainActivity to the active screen. */
object OsmAuthCallback {
    private val mutableUris = MutableSharedFlow<String>(extraBufferCapacity = 1)
    val uris: SharedFlow<String> = mutableUris.asSharedFlow()

    fun deliver(uri: String?) {
        if (!uri.isNullOrBlank() && uri.startsWith("wayline://osm-login", ignoreCase = true)) {
            mutableUris.tryEmit(uri)
        }
    }
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        OsmAuthCallback.deliver(intent?.dataString)
        enableEdgeToEdge()
        setContent {
            WaylineTheme {
                WaylineScreen()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        OsmAuthCallback.deliver(intent.dataString)
    }
}
