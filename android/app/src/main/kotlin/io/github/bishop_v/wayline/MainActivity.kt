package io.github.bishop_v.wayline

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import io.github.bishop_v.wayline.ui.WaylineScreen
import io.github.bishop_v.wayline.ui.WaylineTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            WaylineTheme {
                WaylineScreen()
            }
        }
    }
}
