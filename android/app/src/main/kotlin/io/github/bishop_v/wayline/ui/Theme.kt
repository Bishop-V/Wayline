package io.github.bishop_v.wayline.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// The web app's colours (src/ui.css), so Wayline looks like itself on every platform.
private val LightColors = lightColorScheme(
    primary = Color(0xFF007687),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD5EEF1),
    onPrimaryContainer = Color(0xFF00363E),
    secondary = Color(0xFF303030),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFF0F0F0),
    onSecondaryContainer = Color(0xFF202020),
    background = Color(0xFFEDF0F2),
    onBackground = Color(0xFF202020),
    surface = Color.White,
    onSurface = Color(0xFF202020),
    surfaceVariant = Color(0xFFF0F0F0),
    onSurfaceVariant = Color(0xFF595959),
    surfaceContainer = Color(0xFFF6F7F8),
    surfaceContainerHigh = Color.White,
    outline = Color(0xFFDEDEDE),
    outlineVariant = Color(0xFFE8E8E8),
    error = Color(0xFFA72A25),
)

private val DarkColors = darkColorScheme(
    primary = Color(0xFF77D0DC),
    onPrimary = Color(0xFF00363E),
    primaryContainer = Color(0xFF0F4C55),
    onPrimaryContainer = Color(0xFFD5EEF1),
    secondary = Color(0xFFE6E6E6),
    onSecondary = Color(0xFF1D1D1D),
    secondaryContainer = Color(0xFF323232),
    onSecondaryContainer = Color(0xFFF2F2F2),
    background = Color(0xFF171717),
    onBackground = Color(0xFFF2F2F2),
    surface = Color(0xFF232323),
    onSurface = Color(0xFFF2F2F2),
    surfaceVariant = Color(0xFF323232),
    onSurfaceVariant = Color(0xFFB8B8B8),
    surfaceContainer = Color(0xFF232323),
    surfaceContainerHigh = Color(0xFF2B2B2B),
    outline = Color(0xFF414141),
    outlineVariant = Color(0xFF333333),
    error = Color(0xFFFFA49C),
)

/** Colours for things that mean the same in both themes, like open and closed. */
object WaylineColors {
    val walk = Color(0xFF77539C)
    val bike = Color(0xFF17765D)
    val car = Color(0xFF3269AA)
    val transit = Color(0xFFAD4C35)
}

@Composable
fun WaylineTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (dark) DarkColors else LightColors, content = content)
}
