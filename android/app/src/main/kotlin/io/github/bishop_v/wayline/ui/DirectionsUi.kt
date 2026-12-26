package io.github.bishop_v.wayline.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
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
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.DirectionsTransit
import androidx.compose.material.icons.filled.Navigation
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.TripOrigin
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.RadioButton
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.Format
import io.github.bishop_v.wayline.core.Journey
import io.github.bishop_v.wayline.core.Leg
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.RouteAvoid
import io.github.bishop_v.wayline.core.TripOptions
import io.github.bishop_v.wayline.core.TripStop
import io.github.bishop_v.wayline.core.TripTiming
import io.github.bishop_v.wayline.core.Region
import io.github.bishop_v.wayline.core.TravelMode
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

private val TravelMode.icon: ImageVector
    get() = when (this) {
        TravelMode.CAR -> Icons.Filled.DirectionsCar
        TravelMode.TRANSIT -> Icons.Filled.DirectionsTransit
        TravelMode.WALK -> Icons.AutoMirrored.Filled.DirectionsWalk
        TravelMode.BIKE -> Icons.AutoMirrored.Filled.DirectionsBike
    }

/** The top of the screen while planning a trip: where from, any stops, where to, and how. */
@Composable
fun DirectionsPanel(
    directions: Directions,
    onBack: () -> Unit,
    onChooseOrigin: () -> Unit,
    onChooseDestination: () -> Unit,
    onSwap: () -> Unit,
    onAddStop: () -> Unit,
    onEditStop: (Int) -> Unit,
    onRemoveStop: (Int) -> Unit,
    onMoveStopUp: (Int) -> Unit,
    onMode: (TravelMode) -> Unit,
    onOptions: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.surface, shadowElevation = 4.dp) {
        Column(Modifier.padding(bottom = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(end = 4.dp, top = 4.dp)) {
                IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Close directions") }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    EndpointField(Icons.Filled.TripOrigin, directions.origin.label, "Choose a starting point", onClick = onChooseOrigin)
                    directions.stops.forEachIndexed { index, stop ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f)) {
                                EndpointField(Icons.Filled.Place, stop.name, "Stop ${index + 1}", onClick = { onEditStop(index) })
                            }
                            if (index > 0) {
                                IconButton(onClick = { onMoveStopUp(index) }) {
                                    Icon(Icons.Filled.ArrowUpward, contentDescription = "Move stop ${index + 1} up")
                                }
                            }
                            IconButton(onClick = { onRemoveStop(index) }) {
                                Icon(Icons.Filled.Close, contentDescription = "Remove stop ${index + 1}")
                            }
                        }
                    }
                    EndpointField(Icons.Filled.Place, directions.destination.name, "Destination", onClick = onChooseDestination)
                }
                IconButton(onClick = onSwap) { Icon(Icons.Filled.SwapVert, contentDescription = "Swap start and destination") }
            }
            Row(Modifier.padding(start = 44.dp)) {
                TextButton(onClick = onAddStop) {
                    Icon(Icons.Filled.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Add stop")
                }
                TextButton(onClick = onOptions) {
                    Icon(Icons.Filled.Tune, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(optionsLabel(directions))
                }
            }
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(start = 56.dp, end = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                for (mode in TravelMode.entries) {
                    val time = directions.modeTimes[mode]?.let { Format.duration(it) }
                    FilterChip(
                        selected = directions.mode == mode,
                        onClick = { onMode(mode) },
                        label = { Text(time ?: mode.label) },
                        leadingIcon = { Icon(mode.icon, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        modifier = Modifier.semantics { contentDescription = if (time != null) "${mode.label}, $time" else mode.label },
                    )
                }
            }
        }
    }
}

private fun optionsLabel(directions: Directions): String {
    val parts = buildList {
        when (directions.timing) {
            TripTiming.Now -> Unit
            is TripTiming.DepartAt -> add("Depart at")
            is TripTiming.ArriveBy -> add("Arrive by")
        }
        val count = directions.options.count
        if (count > 0) add("$count option" + if (count == 1) "" else "s")
    }
    return if (parts.isEmpty()) "Options" else parts.joinToString(" · ")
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

/** The bottom sheet while planning a trip: draggable between small, half and full height. */
@Composable
fun RouteList(
    directions: Directions,
    region: Region,
    detent: io.github.bishop_v.wayline.core.SheetDetent = io.github.bishop_v.wayline.core.SheetDetent.HALF,
    availableHeight: androidx.compose.ui.unit.Dp = 560.dp,
    onDetentChange: (io.github.bishop_v.wayline.core.SheetDetent) -> Unit = {},
    onSelect: (Int) -> Unit,
    onPreviewStep: (LonLat?) -> Unit,
    onStartGuidance: () -> Unit,
    onRetry: () -> Unit,
    onUseMyLocation: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    DraggableSheetContainer(
        detent = detent,
        availableHeight = availableHeight,
        minHeight = 156.dp,
        onDetentChange = onDetentChange,
        modifier = modifier,
        header = {
            Column(Modifier.fillMaxWidth()) {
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
                } else if (detent == io.github.bishop_v.wayline.core.SheetDetent.SMALL) {
                    directions.journeys.getOrNull(directions.selected)?.let { selected ->
                        JourneyRow(selected, directions.mode, region, selected = true) {
                            onDetentChange(io.github.bishop_v.wayline.core.SheetDetent.HALF)
                        }
                    }
                }
            }
        },
    ) {
        if (detent != io.github.bishop_v.wayline.core.SheetDetent.SMALL) {
            LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                itemsIndexed(directions.journeys) { index, journey ->
                    if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    JourneyRow(journey, directions.mode, region, selected = index == directions.selected) { onSelect(index) }
                    if (index == directions.selected) JourneyDetails(journey, region, onPreviewStep)
                }
            }
        } else {
            Spacer(Modifier.weight(1f))
        }
        // Transitous asks apps to link to its data sources wherever its trips appear.
        if (directions.journeys.any { it.fromTransitous }) {
            val uriHandler = LocalUriHandler.current
            Text(
                "Trips planned with Transitous using open transit data",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.clickable { uriHandler.openUri("https://transitous.org/sources/") }
                    .padding(horizontal = 20.dp, vertical = 8.dp),
            )
        }
        if (directions.mode != TravelMode.TRANSIT && directions.journeys.isNotEmpty() && !directions.loading) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.End,
            ) {
                Button(onClick = onStartGuidance, shape = CircleShape) {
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
            journey.transfers.takeIf { it > 0 }?.let { "$it transfer" + if (it == 1) "" else "s" },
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

/** The chosen route's steps, and for transit each ride with its line, platform and stops. Tapping a step shows it on the map. */
@Composable
private fun JourneyDetails(journey: Journey, region: Region, onPreviewStep: (LonLat?) -> Unit) {
    var expanded by remember(journey) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        TextButton(
            onClick = {
                expanded = !expanded
                if (!expanded) onPreviewStep(null)
            },
            modifier = Modifier.padding(horizontal = 8.dp),
        ) {
            Text(if (expanded) "Hide steps" else "Steps")
        }
        if (!expanded) return@Column
        // Name the zones when the trip starts and ends on different clocks, as its summary does.
        val nameZones = runCatching {
            val end = Instant.parse(journey.endTime)
            Format.clocksDiffer(region.zoneAt(end, journey.startTimeZone), region.zoneAt(end, journey.endTimeZone), end)
        }.getOrDefault(false)
        for (leg in journey.legs) {
            if (leg.isTransit) {
                TransitLegRow(leg, region, nameZones, onPreviewStep)
            } else {
                for (step in leg.steps) {
                    Row(
                        Modifier.fillMaxWidth()
                            .let { modifier -> step.location?.let { point -> modifier.clickable { onPreviewStep(point) } } ?: modifier }
                            .padding(horizontal = 20.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(step.instruction, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                        if (step.distance >= 1) {
                            Spacer(Modifier.width(8.dp))
                            Text(Format.distance(step.distance), style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TransitLegRow(leg: Leg, region: Region, nameZones: Boolean, onPreviewStep: (LonLat?) -> Unit) {
    val clock = { time: String, stop: TripStop ->
        runCatching { Instant.parse(time).let { Format.clock(it, region.zoneAt(it, stop.timeZone), nameZones) } }.getOrNull()
    }
    val line = listOfNotNull(leg.label, leg.headsign?.let { "toward $it" }).joinToString(" ")
    val board = listOfNotNull(clock(leg.startTime, leg.from), leg.from.name, leg.from.track?.let { "platform $it" }).joinToString(" · ")
    val alight = listOfNotNull(clock(leg.endTime, leg.to), leg.to.name, leg.to.track?.let { "platform $it" }).joinToString(" · ")
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().clickable { onPreviewStep(leg.from.point) }.padding(horizontal = 20.dp, vertical = 8.dp)) {
        Text(line, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        Text(board, style = MaterialTheme.typography.bodyMedium, color = muted)
        Text("${leg.stopCount} stop" + (if (leg.stopCount == 1) "" else "s") + " · " + Format.duration(leg.duration),
            style = MaterialTheme.typography.bodyMedium, color = muted)
        Text(alight, style = MaterialTheme.typography.bodyMedium, color = muted)
    }
}

/** Leave now, depart at or arrive by, and the options the web app has. */
@Composable
fun TripOptionsDialog(
    mode: TravelMode,
    timing: TripTiming,
    options: TripOptions,
    zone: ZoneId,
    onDismiss: () -> Unit,
    onDone: (TripTiming, TripOptions) -> Unit,
) {
    val context = LocalContext.current
    var whenChoice by remember { mutableStateOf(when (timing) { TripTiming.Now -> 0; is TripTiming.DepartAt -> 1; is TripTiming.ArriveBy -> 2 }) }
    var time by remember {
        mutableStateOf(
            when (timing) {
                TripTiming.Now -> ZonedDateTime.now(zone)
                is TripTiming.DepartAt -> timing.time.atZone(zone)
                is TripTiming.ArriveBy -> timing.time.atZone(zone)
            },
        )
    }
    var chosen by remember { mutableStateOf(options) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Options") },
        text = {
            Column {
                listOf("Leave now", "Depart at", "Arrive by").forEachIndexed { index, label ->
                    Row(Modifier.fillMaxWidth().clickable { whenChoice = index }, verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = whenChoice == index, onClick = { whenChoice = index })
                        Text(label)
                    }
                }
                if (whenChoice != 0) {
                    Row(Modifier.padding(start = 40.dp)) {
                        TextButton(onClick = {
                            DatePickerDialog(context, { _, year, month, day ->
                                time = time.withYear(year).withMonth(month + 1).withDayOfMonth(day)
                            }, time.year, time.monthValue - 1, time.dayOfMonth).show()
                        }) { Text(time.format(DateTimeFormatter.ofPattern("EEE, MMM d"))) }
                        TextButton(onClick = {
                            TimePickerDialog(context, { _, hour, minute ->
                                time = time.withHour(hour).withMinute(minute)
                            }, time.hour, time.minute, android.text.format.DateFormat.is24HourFormat(context)).show()
                        }) { Text(Format.clock(time.toInstant().toString(), zone)) }
                    }
                }
                if (mode == TravelMode.CAR) {
                    HorizontalDivider(Modifier.padding(vertical = 8.dp))
                    for (item in RouteAvoid.entries) {
                        CheckRow(item.label, item in chosen.avoid) { on ->
                            chosen = chosen.copy(avoid = if (on) chosen.avoid + item else chosen.avoid - item)
                        }
                    }
                }
                if (mode == TravelMode.TRANSIT || mode == TravelMode.WALK) {
                    HorizontalDivider(Modifier.padding(vertical = 8.dp))
                    CheckRow("Wheelchair accessible", chosen.wheelchair) { chosen = chosen.copy(wheelchair = it) }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val instant = time.toInstant()
                onDone(
                    when (whenChoice) {
                        1 -> TripTiming.DepartAt(instant)
                        2 -> TripTiming.ArriveBy(instant)
                        else -> TripTiming.Now
                    },
                    chosen,
                )
            }) { Text("Done") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun CheckRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onChange(!checked) }, verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked = checked, onCheckedChange = onChange)
        Text(label)
    }
}
