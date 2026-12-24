package io.github.bishop_v.wayline.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.DirectionsBike
import androidx.compose.material.icons.filled.Air
import androidx.compose.material.icons.filled.DirectionsTransit
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.LocalFireDepartment
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.SatelliteAlt
import androidx.compose.material.icons.filled.Terrain
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.LayerCatalog
import io.github.bishop_v.wayline.core.LayerChoice
import io.github.bishop_v.wayline.core.MapLayerState

@Composable
fun LayersButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
    SmallFloatingActionButton(
        onClick = onClick,
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
        shape = CircleShape,
        modifier = modifier,
    ) { Icon(Icons.Filled.Layers, contentDescription = "Layers") }
}

/** Map types and map details, as in the web app's panel. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LayersSheet(
    catalog: LayerCatalog,
    state: MapLayerState,
    online: Boolean,
    aqiScale: String,
    onType: (String) -> Unit,
    onDetail: (String) -> Unit,
    onClose: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onClose, containerColor = MaterialTheme.colorScheme.surface) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Map type", style = MaterialTheme.typography.titleMedium)
            ChoiceGrid(catalog.types) { choice ->
                val chosen = choice.id == state.type
                LayerTile(choice, chosen, online, Modifier.selectable(
                    selected = chosen, enabled = online || !choice.needsInternet, role = Role.RadioButton,
                ) { onType(choice.id) })
            }
            Text("Map details", style = MaterialTheme.typography.titleMedium)
            ChoiceGrid(catalog.details) { choice ->
                val on = choice.id in state.details
                LayerTile(choice, on, online, Modifier.toggleable(
                    value = on, enabled = online || !choice.needsInternet, role = Role.Switch,
                ) { onDetail(choice.id) })
            }
            if (!online) {
                Text(
                    "You're offline. The greyed out layers need an internet connection.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else if (LayerCatalog.AIR_QUALITY in state.details) {
                AirQualityLegend(catalog, aqiScale)
            }
        }
    }
}

@Composable
private fun ChoiceGrid(choices: List<LayerChoice>, tile: @Composable (LayerChoice) -> Unit) {
    for (row in choices.chunked(3)) {
        Row(Modifier.fillMaxWidth()) {
            for (choice in row) Box(Modifier.weight(1f), contentAlignment = Alignment.TopCenter) { tile(choice) }
            repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
        }
    }
}

@Composable
private fun LayerTile(choice: LayerChoice, on: Boolean, online: Boolean, modifier: Modifier) {
    val usable = online || !choice.needsInternet
    val tint = if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = Modifier.clip(shape).then(modifier).padding(8.dp).alpha(if (usable) 1f else 0.38f),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            Modifier.size(60.dp)
                .background(if (on) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant, shape)
                .then(if (on) Modifier.border(2.dp, tint, shape) else Modifier),
            contentAlignment = Alignment.Center,
        ) { Icon(iconFor(choice.id), contentDescription = null, tint = tint) }
        Text(choice.label, style = MaterialTheme.typography.labelMedium, color = tint, textAlign = TextAlign.Center)
    }
}

private fun iconFor(id: String): ImageVector = when (id) {
    "satellite" -> Icons.Filled.SatelliteAlt
    "terrain" -> Icons.Filled.Terrain
    "transit" -> Icons.Filled.DirectionsTransit
    "biking" -> Icons.AutoMirrored.Filled.DirectionsBike
    "streetPhotos" -> Icons.Filled.PhotoCamera
    "wildfires" -> Icons.Filled.LocalFireDepartment
    "airQuality" -> Icons.Filled.Air
    else -> Icons.Filled.Map
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AirQualityLegend(catalog: LayerCatalog, scale: String) {
    Text("Air quality (${if (scale == "european") "European" else "US"} AQI)", style = MaterialTheme.typography.labelLarge)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        catalog.legend(scale).forEach { (label, color) ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Box(Modifier.size(12.dp).background(Color(android.graphics.Color.parseColor(color)), CircleShape))
                Text(label, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/** Whose data the map shows, with a link to each. */
@Composable
fun MapCredits(layers: List<LayerChoice>, modifier: Modifier = Modifier) {
    val uriHandler = LocalUriHandler.current
    val credits = listOf("© OpenStreetMap" to "https://www.openstreetmap.org/copyright") +
        layers.mapNotNull { layer -> layer.credit?.let { it to layer.creditUrl.orEmpty() } }
    Column(
        modifier.widthIn(max = 240.dp)
            .background(MaterialTheme.colorScheme.surface.copy(alpha = 0.7f), RoundedCornerShape(4.dp))
            .padding(horizontal = 4.dp),
    ) {
        for ((credit, link) in credits) {
            Text(
                credit,
                style = MaterialTheme.typography.labelSmall,
                textDecoration = TextDecoration.Underline,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.clickable { uriHandler.openUri(link) },
            )
        }
    }
}
