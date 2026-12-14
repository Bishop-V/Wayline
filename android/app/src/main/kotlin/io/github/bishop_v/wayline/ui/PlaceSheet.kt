package io.github.bishop_v.wayline.ui

import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Accessible
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CreditCard
import androidx.compose.material.icons.filled.Deck
import androidx.compose.material.icons.filled.Directions
import androidx.compose.material.icons.filled.EventAvailable
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.LocalParking
import androidx.compose.material.icons.filled.LocalShipping
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.ShoppingBag
import androidx.compose.material.icons.filled.SmokeFree
import androidx.compose.material.icons.filled.SmokingRooms
import androidx.compose.material.icons.filled.Wc
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.Place

/** The handle at the top of a bottom sheet, as on Android's own sheets. */
@Composable
fun SheetHandle() {
    Box(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 6.dp), contentAlignment = Alignment.Center) {
        Surface(
            shape = RoundedCornerShape(2.dp), color = MaterialTheme.colorScheme.outline,
            modifier = Modifier.width(32.dp).height(4.dp),
        ) {}
    }
}

@Composable
fun PlaceSheet(
    place: Place,
    detailsLoading: Boolean = false,
    departures: List<io.github.bishop_v.wayline.core.Departure> = emptyList(),
    departuresLoading: Boolean = false,
    departuresError: String? = null,
    hourZone: java.time.ZoneId? = null,
    use24Hour: Boolean = false,
    onDirections: () -> Unit,
    onShare: () -> Unit,
    onClose: () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val screenHeightDp = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp
    val wheelchairKey = place.wheelchair?.trim()?.lowercase()
    val wheelchairLabel = io.github.bishop_v.wayline.core.GoodToKnow.wheelchairLabels[wheelchairKey]
    val wheelchairBadge = wheelchairKey == "yes" || wheelchairKey == "designated" || wheelchairKey == "limited"
    val facts = remember(place) { io.github.bishop_v.wayline.core.GoodToKnow.goodToKnowFacts(place) }
    val evaluatedHours = remember(place.openingHours, hourZone, use24Hour) {
        place.openingHours?.let {
            io.github.bishop_v.wayline.core.PlaceHours.evaluate(
                value = it,
                clock24h = use24Hour,
                zone = hourZone,
            )
        }
    }
    var hoursExpanded by remember(place.id) { mutableStateOf(false) }

    Column(
        Modifier
            .fillMaxWidth()
            .heightIn(max = (screenHeightDp * 0.62f).dp)
            .padding(horizontal = 20.dp)
            .padding(bottom = 16.dp),
    ) {
        SheetHandle()
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f).padding(top = 4.dp)) {
                Text(place.name, style = MaterialTheme.typography.headlineSmall)
                if (place.subtitle.isNotBlank() || wheelchairBadge) {
                    Spacer(Modifier.height(4.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (place.subtitle.isNotBlank()) {
                            Text(
                                place.subtitle,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                        }
                        if (wheelchairBadge) {
                            if (place.subtitle.isNotBlank()) Spacer(Modifier.width(6.dp))
                            Icon(
                                Icons.Filled.Accessible,
                                contentDescription = wheelchairLabel,
                                modifier = Modifier.size(16.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
            IconButton(onClick = onClose) { Icon(Icons.Filled.Close, contentDescription = "Close") }
        }
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onDirections) {
                Icon(Icons.Filled.Directions, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Directions")
            }
            OutlinedButton(onClick = onShare) {
                Icon(Icons.Filled.Share, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Share")
            }
        }

        val hasDetails = evaluatedHours != null ||
            place.openingHours != null ||
            wheelchairLabel != null ||
            place.phone != null ||
            place.website != null ||
            place.cuisine != null ||
            place.operator != null ||
            facts.isNotEmpty() ||
            place.isTransitStop

        if (detailsLoading && !hasDetails) {
            Spacer(Modifier.height(12.dp))
            LinearProgressIndicator(Modifier.fillMaxWidth())
        }

        if (hasDetails) {
            Spacer(Modifier.height(12.dp))
            HorizontalDivider()
            Column(
                Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .padding(top = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (detailsLoading) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                }

                // Opening hours
                if (evaluatedHours != null) {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { hoursExpanded = !hoursExpanded }
                            .padding(vertical = 4.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                Icons.Filled.Schedule,
                                contentDescription = "Hours",
                                modifier = Modifier.size(20.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(Modifier.width(12.dp))
                            val statusColor = if (evaluatedHours.open) {
                                MaterialTheme.colorScheme.primary
                            } else {
                                MaterialTheme.colorScheme.error
                            }
                            Text(
                                text = if (evaluatedHours.open) "Open" else "Closed",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
                                color = statusColor,
                            )
                            if (evaluatedHours.transition.isNotBlank()) {
                                Text(
                                    text = " · ${evaluatedHours.transition}",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.weight(1f),
                                )
                            } else {
                                Spacer(Modifier.weight(1f))
                            }
                            Icon(
                                if (hoursExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                                contentDescription = if (hoursExpanded) "Hide hours" else "Show all hours",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (hoursExpanded) {
                            Spacer(Modifier.height(8.dp))
                            Column(
                                Modifier.padding(start = 32.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                evaluatedHours.schedule.forEach { dayRow ->
                                    val weight = if (dayRow.current) {
                                        androidx.compose.ui.text.font.FontWeight.SemiBold
                                    } else {
                                        androidx.compose.ui.text.font.FontWeight.Normal
                                    }
                                    Row(Modifier.fillMaxWidth()) {
                                        Text(
                                            dayRow.day,
                                            style = MaterialTheme.typography.bodySmall,
                                            fontWeight = weight,
                                            modifier = Modifier.width(108.dp),
                                        )
                                        Text(
                                            dayRow.hours,
                                            style = MaterialTheme.typography.bodySmall,
                                            fontWeight = weight,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                        }
                    }
                } else if (!place.openingHours.isNullOrBlank()) {
                    PlaceDetailRow(
                        icon = Icons.Filled.Schedule,
                        label = place.openingHours!!,
                        contentDescription = "Hours",
                    )
                }

                // Explicit accessibility row
                if (wheelchairLabel != null) {
                    PlaceDetailRow(
                        icon = Icons.Filled.Accessible,
                        label = wheelchairLabel,
                        contentDescription = "Accessibility",
                    )
                }

                // Phone
                place.phone?.let { phone ->
                    PlaceDetailRow(
                        icon = Icons.Filled.Phone,
                        label = phone,
                        contentDescription = "Phone",
                        isLink = true,
                        onClick = {
                            val intent = android.content.Intent(
                                android.content.Intent.ACTION_DIAL,
                                android.net.Uri.parse("tel:${android.net.Uri.encode(phone)}"),
                            )
                            runCatching { context.startActivity(intent) }
                        },
                    )
                }

                // Website
                place.website?.let { website ->
                    val uriText = if (website.startsWith("http://", ignoreCase = true) ||
                        website.startsWith("https://", ignoreCase = true)
                    ) {
                        website
                    } else {
                        "https://$website"
                    }
                    PlaceDetailRow(
                        icon = Icons.Filled.Language,
                        label = website.removePrefix("https://").removePrefix("http://").trimEnd('/'),
                        contentDescription = "Website",
                        isLink = true,
                        onClick = {
                            val intent = android.content.Intent(
                                android.content.Intent.ACTION_VIEW,
                                android.net.Uri.parse(uriText),
                            )
                            runCatching { context.startActivity(intent) }
                        },
                    )
                }

                // Cuisine / operator
                val metaParts = listOfNotNull(
                    place.cuisine?.split(';')
                        ?.joinToString(", ") { it.trim().replace('_', ' ').replaceFirstChar { c -> c.uppercase() } }
                        ?.takeIf { it.isNotBlank() },
                    place.operator?.takeIf { it.isNotBlank() && !it.equals(place.name, ignoreCase = true) },
                    place.network?.takeIf { it.isNotBlank() && !it.equals(place.operator, ignoreCase = true) },
                )
                if (metaParts.isNotEmpty()) {
                    PlaceDetailRow(
                        icon = Icons.Filled.Info,
                        label = metaParts.joinToString(" · "),
                        contentDescription = "Details",
                    )
                }

                // Good to know (>= 2 facts)
                if (facts.isNotEmpty()) {
                    HorizontalDivider()
                    Text(
                        "Good to know",
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        facts.forEach { fact ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(
                                    goodToKnowIcon(fact.icon),
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp),
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Spacer(Modifier.width(12.dp))
                                Text(fact.text, style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                }

                // Transit departures
                if (place.isTransitStop) {
                    HorizontalDivider()
                    DeparturesSection(
                        place = place,
                        departures = departures,
                        loading = departuresLoading,
                        error = departuresError,
                        zone = hourZone,
                        use24Hour = use24Hour,
                    )
                }
            }
        }
    }
}

@Composable
private fun PlaceDetailRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    contentDescription: String,
    isLink: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (onClick != null) {
                    Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick)
                } else {
                    Modifier
                },
            )
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            icon,
            contentDescription = contentDescription,
            modifier = Modifier.size(20.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.width(12.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = if (isLink) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun DeparturesSection(
    place: Place,
    departures: List<io.github.bishop_v.wayline.core.Departure>,
    loading: Boolean,
    error: String?,
    zone: java.time.ZoneId?,
    use24Hour: Boolean,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Departures",
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.weight(1f),
            )
            if (departures.isNotEmpty()) {
                val hasLive = departures.any { it.realTime }
                Text(
                    if (hasLive) "Includes live estimates" else "Scheduled departures",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (place.stopIds.isNotEmpty()) {
            val label = if (place.stopIds.size == 1) "Stop ID" else "Stop IDs"
            Text(
                "$label: ${place.stopIds.joinToString(", ")}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        when {
            loading -> Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(10.dp))
                Text(
                    "Loading departures...",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            error != null -> Text(
                error,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
            departures.isEmpty() -> Text(
                "No upcoming departures for this stop.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            else -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                departures.take(12).forEach { dep ->
                    DepartureRow(dep, zone, use24Hour)
                }
            }
        }
    }
}

@Composable
private fun DepartureRow(
    dep: io.github.bishop_v.wayline.core.Departure,
    zone: java.time.ZoneId?,
    use24Hour: Boolean,
) {
    val badgeBg = parseHexColor(dep.routeColor) ?: MaterialTheme.colorScheme.secondaryContainer
    val badgeFg = parseHexColor(dep.routeTextColor) ?: if (parseHexColor(dep.routeColor) != null) {
        androidx.compose.ui.graphics.Color.White
    } else {
        MaterialTheme.colorScheme.onSecondaryContainer
    }
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(
            color = badgeBg,
            contentColor = badgeFg,
            shape = RoundedCornerShape(6.dp),
        ) {
            Text(
                text = dep.routeShortName.ifBlank { dep.mode.lowercase() },
                style = MaterialTheme.typography.labelMedium,
                fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            )
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = dep.headsign.ifBlank { dep.place.name ?: dep.routeShortName },
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
            )
            dep.place.platform?.takeIf { it.isNotBlank() }?.let { platform ->
                Text(
                    "Platform $platform",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.width(8.dp))
        Column(horizontalAlignment = Alignment.End) {
            Text(
                text = formatDepartureTime(dep.place.time, zone, use24Hour),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
            )
            if (dep.cancelled) {
                Text(
                    "Cancelled",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.error,
                )
            } else if (dep.realTime) {
                Text(
                    "Live",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
}

private fun formatDepartureTime(iso: String?, zone: java.time.ZoneId?, use24Hour: Boolean): String {
    if (iso.isNullOrBlank()) return "--"
    val parsed = runCatching { java.time.OffsetDateTime.parse(iso) }.getOrNull() ?: return iso
    val local = parsed.atZoneSameInstant(zone ?: java.time.ZoneId.systemDefault()).toLocalTime()
    val pattern = if (use24Hour) "HH:mm" else "h:mm a"
    return local.format(java.time.format.DateTimeFormatter.ofPattern(pattern, java.util.Locale.getDefault()))
}

private fun parseHexColor(raw: String?): androidx.compose.ui.graphics.Color? {
    val clean = raw?.trim()?.removePrefix("#") ?: return null
    if (clean.length != 6) return null
    val rgb = clean.toLongOrNull(16) ?: return null
    return androidx.compose.ui.graphics.Color(0xFF000000L or rgb)
}

private fun goodToKnowIcon(icon: String): androidx.compose.ui.graphics.vector.ImageVector = when (icon) {
    "circle-parking" -> Icons.Filled.LocalParking
    "accessibility" -> Icons.Filled.Accessible
    "toilet" -> Icons.Filled.Wc
    "calendar-check" -> Icons.Filled.EventAvailable
    "banknote" -> Icons.Filled.Payments
    "credit-card" -> Icons.Filled.CreditCard
    "shopping-bag" -> Icons.Filled.ShoppingBag
    "package" -> Icons.Filled.LocalShipping
    "umbrella" -> Icons.Filled.Deck
    "wifi" -> Icons.Filled.Wifi
    "wifi-off" -> Icons.Filled.WifiOff
    "paw-print" -> Icons.Filled.Pets
    "cigarette" -> Icons.Filled.SmokingRooms
    "cigarette-off" -> Icons.Filled.SmokeFree
    else -> Icons.Filled.Info
}
