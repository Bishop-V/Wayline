package io.github.bishop_v.wayline.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.FormatBytes
import io.github.bishop_v.wayline.core.OfflineArea
import io.github.bishop_v.wayline.core.PmTilesEstimate

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OfflineAreasScreen(
    areas: List<OfflineArea>,
    suggestedName: String,
    isOnline: Boolean,
    onUnmeteredWifi: Boolean,
    allowMobileData: Boolean,
    estimate: PmTilesEstimate?,
    estimating: Boolean,
    downloading: Boolean,
    downloadProgress: Pair<Long, Long>?,
    error: String?,
    onBack: () -> Unit,
    onToggleMobileData: (Boolean) -> Unit,
    onDownload: (String) -> Unit,
    onCancelDownload: () -> Unit,
    onOpenArea: (OfflineArea) -> Unit,
    onRenameArea: (String, String) -> Unit,
    onDeleteArea: (String) -> Unit,
) {
    var draftName by remember(suggestedName) { mutableStateOf(suggestedName) }
    var renamingArea by remember { mutableStateOf<OfflineArea?>(null) }
    var renameText by remember { mutableStateOf("") }
    var deletingArea by remember { mutableStateOf<OfflineArea?>(null) }

    val waitingForWifi = isOnline && !allowMobileData && !onUnmeteredWifi
    val canDownload = isOnline && !waitingForWifi && !estimating && !downloading && estimate != null

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Scaffold(
            contentWindowInsets = WindowInsets.navigationBars,
            topBar = {
                TopAppBar(
                    title = { Text("Offline areas") },
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                        }
                    },
                    modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars),
                )
            },
        ) { padding ->
            LazyColumn(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item {
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(
                                "Download area on screen",
                                style = MaterialTheme.typography.titleMedium,
                            )
                            Text(
                                "Browse this area and search its places offline. Directions and transit departures still need a connection.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            OutlinedTextField(
                                value = draftName,
                                onValueChange = { draftName = it },
                                label = { Text("Area name") },
                                singleLine = true,
                                enabled = !downloading,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            when {
                                !isOnline -> Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(
                                        Icons.Filled.CloudOff,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        "You are offline. Connect to download a new area.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                estimating -> Row(verticalAlignment = Alignment.CenterVertically) {
                                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                                    Spacer(Modifier.width(10.dp))
                                    Text(
                                        "Calculating download size...",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                estimate != null -> Text(
                                    "Download size: ${FormatBytes.format(estimate.tileBytes)} (${estimate.tileCount} tiles)",
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                            }

                            if (waitingForWifi) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(
                                        Icons.Filled.WifiOff,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        "Wi-Fi only is enabled. Connect to Wi-Fi or turn on mobile data below.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }

                            if (error != null) {
                                Text(
                                    error,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.error,
                                )
                            }

                            if (downloading) {
                                val (done, total) = downloadProgress ?: (0L to 1L)
                                val fraction = if (total > 0L) (done.toFloat() / total.toFloat()).coerceIn(0f, 1f) else 0f
                                LinearProgressIndicator(
                                    progress = { fraction },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Row(
                                    Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        "Downloading ${FormatBytes.format(done)} / ${FormatBytes.format(total)}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    OutlinedButton(onClick = onCancelDownload) {
                                        Text("Cancel")
                                    }
                                }
                            } else {
                                Button(
                                    onClick = { onDownload(draftName) },
                                    enabled = canDownload,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Icon(Icons.Filled.Download, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.width(8.dp))
                                    val sizeHint = estimate?.let { " (${FormatBytes.format(it.tileBytes)})" } ?: ""
                                    Text("Download area$sizeHint")
                                }
                            }

                            HorizontalDivider()

                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        "Download over mobile data",
                                        style = MaterialTheme.typography.bodyMedium,
                                    )
                                    Text(
                                        if (allowMobileData) "Allowed when Wi-Fi isn't connected" else "Wi-Fi only (default)",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Switch(
                                    checked = allowMobileData,
                                    onCheckedChange = onToggleMobileData,
                                )
                            }
                        }
                    }
                }

                item {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Downloaded areas",
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                if (areas.isEmpty()) {
                    item {
                        Card(
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLowest),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Box(Modifier.padding(20.dp)) {
                                Text(
                                    "No offline areas downloaded yet.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                } else {
                    items(areas, key = { it.id }) { area ->
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { onOpenArea(area) },
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                        ) {
                            Row(
                                Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(
                                    Icons.Filled.Map,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier.size(22.dp),
                                )
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(area.name, style = MaterialTheme.typography.titleSmall)
                                    Text(
                                        "${FormatBytes.format(area.sizeBytes)} · ${area.placeCount} searchable places",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                IconButton(
                                    onClick = {
                                        renameText = area.name
                                        renamingArea = area
                                    },
                                ) {
                                    Icon(Icons.Filled.Edit, contentDescription = "Rename area")
                                }
                                IconButton(onClick = { deletingArea = area }) {
                                    Icon(Icons.Filled.Delete, contentDescription = "Delete area")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    renamingArea?.let { target ->
        AlertDialog(
            onDismissRequest = { renamingArea = null },
            title = { Text("Rename offline area") },
            text = {
                OutlinedTextField(
                    value = renameText,
                    onValueChange = { renameText = it },
                    singleLine = true,
                    label = { Text("Name") },
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val trimmed = renameText.trim()
                        if (trimmed.isNotEmpty()) onRenameArea(target.id, trimmed)
                        renamingArea = null
                    },
                ) {
                    Text("Save")
                }
            },
            dismissButton = {
                TextButton(onClick = { renamingArea = null }) {
                    Text("Cancel")
                }
            },
        )
    }

    deletingArea?.let { target ->
        AlertDialog(
            onDismissRequest = { deletingArea = null },
            title = { Text("Delete offline area?") },
            text = { Text("Remove \"${target.name}\" (${FormatBytes.format(target.sizeBytes)}) from this device?") },
            confirmButton = {
                TextButton(
                    onClick = {
                        onDeleteArea(target.id)
                        deletingArea = null
                    },
                ) {
                    Text("Delete", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { deletingArea = null }) {
                    Text("Cancel")
                }
            },
        )
    }
}
