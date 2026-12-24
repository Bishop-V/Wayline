package io.github.bishop_v.wayline.ui

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircleOutline
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Explore
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Train
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.HomeTab
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.QuickCategory
import io.github.bishop_v.wayline.core.SheetDetent

@Composable
fun HomeBottomBar(
    selected: HomeTab,
    onSelect: (HomeTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    NavigationBar(
        modifier = modifier,
        containerColor = MaterialTheme.colorScheme.surface,
        windowInsets = WindowInsets.navigationBars,
    ) {
        HomeTab.entries.forEach { tab ->
            val isSelected = tab == selected
            val icon = when (tab) {
                HomeTab.EXPLORE -> if (isSelected) Icons.Filled.Explore else Icons.Outlined.Explore
                HomeTab.YOU -> if (isSelected) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder
                HomeTab.CONTRIBUTE -> Icons.Filled.AddCircleOutline
            }
            NavigationBarItem(
                selected = isSelected,
                onClick = { onSelect(tab) },
                icon = { Icon(icon, contentDescription = null) },
                label = { Text(tab.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
            )
        }
    }
}

@Composable
fun DraggableHomeSheet(
    tab: HomeTab,
    detent: SheetDetent,
    activeCategoryId: String?,
    nearbyPlaces: List<Place>,
    nearbyLoading: Boolean,
    nearbyError: String?,
    onDetentChange: (SheetDetent) -> Unit,
    onSelectCategory: (QuickCategory) -> Unit,
    onSelectPlace: (Place) -> Unit,
    onRetryNearby: () -> Unit,
    availableHeight: Dp,
    modifier: Modifier = Modifier,
    /** The You tab's lists and recent places. */
    youContent: @Composable () -> Unit = {},
) {
    val density = LocalDensity.current
    val availablePx = with(density) { availableHeight.toPx().coerceAtLeast(1f) }
    var dragging by remember { mutableStateOf(false) }
    var dragOffsetPx by remember { mutableFloatStateOf(0f) }

    val targetHeight = (availableHeight * detent.fraction.toFloat()).coerceAtLeast(96.dp)
    val minHeightPx = with(density) { 96.dp.toPx() }
    val maxHeightPx = (availablePx * SheetDetent.FULL.fraction.toFloat()).coerceAtLeast(minHeightPx)
    val draggedHeight = with(density) { (targetHeight.toPx() - dragOffsetPx).coerceIn(minHeightPx, maxHeightPx).toDp() }
    // Follows the finger too, so that letting go animates on from there and not from where the drag began.
    val animatedHeight by animateDpAsState(
        targetValue = if (dragging) draggedHeight else targetHeight,
        animationSpec = if (dragging) snap() else tween(durationMillis = 220),
        label = "homeSheetHeight",
    )
    val currentHeight = if (dragging) draggedHeight else animatedHeight

    val handleLabel = when (detent) {
        SheetDetent.SMALL -> "Expand sheet"
        SheetDetent.HALF -> "Expand sheet to full height"
        SheetDetent.FULL -> "Collapse sheet"
    }

    Surface(
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        shadowElevation = 8.dp,
        color = MaterialTheme.colorScheme.surface,
        modifier = modifier.fillMaxWidth().height(currentHeight),
    ) {
        Column(Modifier.fillMaxSize()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button) { onDetentChange(detent.nextAccessibilityStop()) }
                    .semantics { contentDescription = handleLabel }
                    .pointerInput(detent, availablePx) {
                        val velocityTracker = VelocityTracker()
                        detectVerticalDragGestures(
                            onDragStart = {
                                dragging = true
                                dragOffsetPx = 0f
                                velocityTracker.resetTracking()
                            },
                            onVerticalDrag = { change, dragAmount ->
                                change.consume()
                                dragOffsetPx += dragAmount
                                // The handle moves with the finger, so the position on it stays the same however fast that goes.
                                velocityTracker.addPosition(change.uptimeMillis, Offset(0f, dragOffsetPx))
                            },
                            onDragEnd = {
                                val velocityPxPerSec = velocityTracker.calculateVelocity().y
                                val upwardFractionPerSec = (-velocityPxPerSec / availablePx).toDouble()
                                val finalFraction = ((detent.fraction * availablePx - dragOffsetPx) / availablePx).toDouble()
                                val snapped = SheetDetent.snap(detent, finalFraction, upwardFractionPerSec)
                                dragging = false
                                dragOffsetPx = 0f
                                onDetentChange(snapped)
                            },
                            onDragCancel = {
                                dragging = false
                                dragOffsetPx = 0f
                            },
                        )
                    }
                    .padding(top = 10.dp, bottom = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                SheetHandle()
            }

            when (tab) {
                HomeTab.EXPLORE -> ExploreSheetContent(
                    activeCategoryId = activeCategoryId,
                    nearbyPlaces = nearbyPlaces,
                    nearbyLoading = nearbyLoading,
                    nearbyError = nearbyError,
                    expanded = detent != SheetDetent.SMALL,
                    onSelectCategory = onSelectCategory,
                    onSelectPlace = onSelectPlace,
                    onRetryNearby = onRetryNearby,
                )
                HomeTab.YOU -> youContent()
                HomeTab.CONTRIBUTE -> EmptyTabContent(
                    title = "Contribute",
                    body = "Suggest place edits and add missing places to OpenStreetMap here.",
                )
            }
        }
    }
}

@Composable
private fun ExploreSheetContent(
    activeCategoryId: String?,
    nearbyPlaces: List<Place>,
    nearbyLoading: Boolean,
    nearbyError: String?,
    expanded: Boolean,
    onSelectCategory: (QuickCategory) -> Unit,
    onSelectPlace: (Place) -> Unit,
    onRetryNearby: () -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        Text(
            "Explore",
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        )
        if (expanded) {
            Spacer(Modifier.height(6.dp))
            CategoryChips(activeCategoryId = activeCategoryId, onSelect = onSelectCategory)
            Spacer(Modifier.height(10.dp))
            Text(
                "Places nearby",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
            )
            if (nearbyLoading) {
                LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp))
            }
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 12.dp),
            ) {
                items(nearbyPlaces, key = { it.id }) { place ->
                    val icon = if (place.kind == "station" || place.kind == "stop") Icons.Filled.Train else Icons.Filled.Place
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelectPlace(place) }
                            .padding(horizontal = 20.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.size(34.dp)) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
                            }
                        }
                        Column(Modifier.weight(1f)) {
                            Text(place.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (place.subtitle.isNotBlank()) {
                                Text(
                                    place.subtitle,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.padding(start = 68.dp))
                }
                if (nearbyError != null && !nearbyLoading) {
                    item {
                        Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
                            Text(nearbyError, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            TextButton(onClick = onRetryNearby) { Text("Try again") }
                        }
                    }
                } else if (nearbyPlaces.isEmpty() && !nearbyLoading) {
                    item {
                        Text(
                            "Pan the map to discover nearby places.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyTabContent(title: String, body: String) {
    Column(Modifier.fillMaxSize().padding(horizontal = 20.dp, vertical = 4.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(10.dp))
        Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun AccountInfoSheet(
    serverUrl: String,
    regionName: String,
    offlineAreaCount: Int,
    onOpenOfflineAreas: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    /** Signing in to sync saved lists. */
    accountContent: @Composable () -> Unit = {},
) {
    Surface(
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
        shadowElevation = 10.dp,
        color = MaterialTheme.colorScheme.surface,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars)
                .padding(horizontal = 20.dp, vertical = 16.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Account and settings", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                IconButton(onClick = onClose) {
                    Icon(Icons.Filled.Close, contentDescription = "Close")
                }
            }
            Spacer(Modifier.height(8.dp))
            Text("Server", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(serverUrl, style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(12.dp))
            Text("Region", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(regionName, style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(12.dp))
            accountContent()
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onOpenOfflineAreas)
                    .padding(vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("Offline areas", style = MaterialTheme.typography.bodyLarge)
                    Text(
                        if (offlineAreaCount == 0) {
                            "Download an area to browse and search offline"
                        } else if (offlineAreaCount == 1) {
                            "1 area downloaded"
                        } else {
                            "$offlineAreaCount areas downloaded"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Spacer(Modifier.height(4.dp))
        }
    }
}
