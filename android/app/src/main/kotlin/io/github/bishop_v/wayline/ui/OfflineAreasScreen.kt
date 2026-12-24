package io.github.bishop_v.wayline.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CropFree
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.FormatBytes
import io.github.bishop_v.wayline.core.OfflineArea
import io.github.bishop_v.wayline.core.OfflineSelectionBox
import io.github.bishop_v.wayline.core.PmTilesEstimate
import io.github.bishop_v.wayline.core.SelectionHandle
import kotlin.math.roundToInt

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
    pendingResumeName: String?,
    error: String?,
    onBack: () -> Unit,
    onToggleMobileData: (Boolean) -> Unit,
    onAdjustAreaOnMap: () -> Unit,
    onDownload: (String) -> Unit,
    onCancelDownload: () -> Unit,
    onResumeDownload: () -> Unit,
    onDiscardPendingDownload: () -> Unit,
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

                            if (pendingResumeName != null && !downloading) {
                                Surface(
                                    color = MaterialTheme.colorScheme.secondaryContainer,
                                    shape = RoundedCornerShape(12.dp),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Text(
                                            "Paused download: $pendingResumeName",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSecondaryContainer,
                                        )
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            Button(onClick = onResumeDownload, modifier = Modifier.weight(1f)) {
                                                Text("Resume download")
                                            }
                                            OutlinedButton(onClick = onDiscardPendingDownload) {
                                                Text("Discard")
                                            }
                                        }
                                    }
                                }
                            }

                            OutlinedButton(
                                onClick = onAdjustAreaOnMap,
                                enabled = !downloading,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Icon(Icons.Filled.CropFree, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text("Adjust area on map")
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

@Composable
fun OfflineAreaPickerOverlay(
    box: OfflineSelectionBox,
    estimate: PmTilesEstimate?,
    estimating: Boolean,
    error: String?,
    onDrag: (SelectionHandle, Double, Double) -> Unit,
    onConfirm: () -> Unit,
    onCancel: () -> Unit,
) {
    val primary = MaterialTheme.colorScheme.primary
    val density = LocalDensity.current
    val handleSize = 28.dp
    val handleHalfPx = with(density) { (handleSize / 2).toPx() }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val widthPx = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
        val heightPx = with(density) { maxHeight.toPx() }.coerceAtLeast(1f)
        val leftPx = (box.left * widthPx).toFloat()
        val topPx = (box.top * heightPx).toFloat()
        val rightPx = (box.right * widthPx).toFloat()
        val bottomPx = (box.bottom * heightPx).toFloat()

        Canvas(Modifier.fillMaxSize()) {
            val scrim = Color.Black.copy(alpha = 0.42f)
            drawRect(scrim, topLeft = Offset.Zero, size = Size(size.width, topPx))
            drawRect(scrim, topLeft = Offset(0f, bottomPx), size = Size(size.width, size.height - bottomPx))
            drawRect(scrim, topLeft = Offset(0f, topPx), size = Size(leftPx, bottomPx - topPx))
            drawRect(scrim, topLeft = Offset(rightPx, topPx), size = Size(size.width - rightPx, bottomPx - topPx))
            drawRect(
                color = primary,
                topLeft = Offset(leftPx, topPx),
                size = Size(rightPx - leftPx, bottomPx - topPx),
                style = Stroke(width = 3.dp.toPx()),
            )
        }

        // Dragging inside the selection box moves the box across the map.
        Box(
            Modifier
                .offset { IntOffset(leftPx.roundToInt(), topPx.roundToInt()) }
                .size(
                    width = with(density) { (rightPx - leftPx).toDp() },
                    height = with(density) { (bottomPx - topPx).toDp() },
                )
                .pointerInput(widthPx, heightPx) {
                    detectDragGestures { change, dragAmount ->
                        change.consume()
                        onDrag(SelectionHandle.MOVE, (dragAmount.x / widthPx).toDouble(), (dragAmount.y / heightPx).toDouble())
                    }
                },
        )

        val corners = listOf(
            SelectionHandle.TOP_LEFT to Offset(leftPx, topPx),
            SelectionHandle.TOP_RIGHT to Offset(rightPx, topPx),
            SelectionHandle.BOTTOM_LEFT to Offset(leftPx, bottomPx),
            SelectionHandle.BOTTOM_RIGHT to Offset(rightPx, bottomPx),
        )
        for ((handle, pos) in corners) {
            Box(
                Modifier
                    .offset { IntOffset((pos.x - handleHalfPx).roundToInt(), (pos.y - handleHalfPx).roundToInt()) }
                    .size(handleSize)
                    .background(primary, CircleShape)
                    .pointerInput(handle, widthPx, heightPx) {
                        detectDragGestures { change, dragAmount ->
                            change.consume()
                            onDrag(handle, (dragAmount.x / widthPx).toDouble(), (dragAmount.y / heightPx).toDouble())
                        }
                    },
            )
        }

        Surface(
            color = MaterialTheme.colorScheme.surface.copy(alpha = 0.96f),
            shadowElevation = 4.dp,
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.statusBars),
        ) {
            Row(
                Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onCancel) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Cancel selection")
                }
                Text(
                    "Select area to download",
                    style = MaterialTheme.typography.titleMedium,
                )
            }
        }

        Surface(
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
            shadowElevation = 8.dp,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars),
        ) {
            Column(
                Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                when {
                    estimating -> Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(10.dp))
                        Text("Calculating download size…", style = MaterialTheme.typography.bodyMedium)
                    }
                    error != null -> Text(error, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    estimate != null -> Text(
                        "Estimated size: ${FormatBytes.format(estimate.tileBytes)} (${estimate.tileCount} tiles)",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    else -> Text(
                        "Drag corners to resize or drag the box to move.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Button(onClick = onConfirm, modifier = Modifier.fillMaxWidth()) {
                    Text("Use this area")
                }
            }
        }
    }
}

