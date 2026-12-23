package io.github.bishop_v.wayline.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.DirectionsBike
import androidx.compose.material.icons.automirrored.filled.DirectionsWalk
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.DirectionsTransit
import androidx.compose.material.icons.filled.Navigation
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.TripOrigin
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.Format
import io.github.bishop_v.wayline.core.Journey
import io.github.bishop_v.wayline.core.Region
import io.github.bishop_v.wayline.core.TravelMode
import java.time.Instant

private val TravelMode.icon: ImageVector
    get() = when (this) {
        TravelMode.CAR -> Icons.Filled.DirectionsCar
        TravelMode.TRANSIT -> Icons.Filled.DirectionsTransit
        TravelMode.WALK -> Icons.AutoMirrored.Filled.DirectionsWalk
        TravelMode.BIKE -> Icons.AutoMirrored.Filled.DirectionsBike
    }

/** The top of the screen while planning a trip: where from, where to, and how. */
@Composable
fun DirectionsPanel(
    directions: Directions,
    onBack: () -> Unit,
    onChooseOrigin: () -> Unit,
    onMode: (TravelMode) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.surface, shadowElevation = 4.dp) {
        Column(Modifier.padding(bottom = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(end = 16.dp, top = 4.dp)) {
                IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Close directions") }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    EndpointField(Icons.Filled.TripOrigin, directions.origin.label, "Choose a starting point", onClick = onChooseOrigin)
                    EndpointField(Icons.Filled.Place, directions.destination.name, "Destination", onClick = null)
                }
            }
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(start = 56.dp, end = 16.dp, top = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (mode in TravelMode.entries) {
                    FilterChip(
                        selected = directions.mode == mode,
                        onClick = { onMode(mode) },
                        label = { Text(mode.label) },
                        leadingIcon = { Icon(mode.icon, contentDescription = null, modifier = Modifier.size(18.dp)) },
                    )
                }
            }
        }
    }
}

@Composable
private fun EndpointField(icon: ImageVector, text: String, placeholder: String, onClick: (() -> Unit)?) {
    Row(
        modifier = Modifier.fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(10.dp))
            .let { if (onClick != null) it.clickable(onClick = onClick) else it }
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(10.dp))
        Text(
            text.ifBlank { placeholder }, maxLines = 1, overflow = TextOverflow.Ellipsis,
            color = if (text.isBlank()) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        )
    }
}

/** The bottom sheet while planning a trip: the routes found, or why there are none. */
@Composable
fun RouteList(
    directions: Directions,
    region: Region,
    onSelect: (Int) -> Unit,
    onStartGuidance: () -> Unit,
    onRetry: () -> Unit,
    onUseMyLocation: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxWidth()) {
        SheetHandle()
        if (directions.loading) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp))
        val error = directions.error
        if (error != null) {
            Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                Text(error, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row {
                    if (onUseMyLocation != null) TextButton(onClick = onUseMyLocation) { Text("Use my location") }
                    TextButton(onClick = onRetry) { Text("Try again") }
                }
            }
        }
        LazyColumn(Modifier.heightIn(max = 300.dp)) {
            itemsIndexed(directions.journeys) { index, journey ->
                if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                JourneyRow(journey, directions.mode, region, selected = index == directions.selected) { onSelect(index) }
            }
        }
        // Transitous asks apps to link to its data sources wherever its trips appear.
        if (directions.journeys.any { it.fromTransitous }) {
            val uriHandler = LocalUriHandler.current
            Text(
                "Trips planned with Transitous using open transit data",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.clickable { uriHandler.openUri("https://transitous.org/sources/") }
                    .padding(horizontal = 20.dp, vertical = 10.dp),
            )
        }
        if (directions.mode != TravelMode.TRANSIT && directions.journeys.isNotEmpty() && !directions.loading) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.End,
            ) {
                Button(onClick = onStartGuidance) {
                    Icon(Icons.Filled.Navigation, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Start")
                }
            }
        } else {
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
private fun JourneyRow(journey: Journey, mode: TravelMode, region: Region, selected: Boolean, onClick: () -> Unit) {
    val times = runCatching {
        val start = Instant.parse(journey.startTime)
        val end = Instant.parse(journey.endTime)
        Format.tripTimes(start, region.zoneAt(start, journey.startTimeZone), end, region.zoneAt(end, journey.endTimeZone))
    }.getOrNull()
    val detail = when {
        journey.transitSummary != null -> listOfNotNull(
            journey.transitSummary,
            journey.walkingSeconds.takeIf { it >= 60 }?.let { "Walk " + Format.duration(it) },
        ).joinToString(" · ")
        journey.distanceMeters > 0 -> Format.distance(journey.distanceMeters)
        else -> null
    }
    Row(
        modifier = Modifier.fillMaxWidth()
            .background(if (selected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f) else MaterialTheme.colorScheme.surface)
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(36.dp).background(MaterialTheme.colorScheme.surfaceVariant, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(mode.icon, contentDescription = null, modifier = Modifier.size(20.dp))
        }
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            if (detail != null) Text(detail, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (times != null && mode == TravelMode.TRANSIT) {
                Text(times, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Spacer(Modifier.width(12.dp))
        Text(
            Format.duration(journey.duration),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        )
    }
}
