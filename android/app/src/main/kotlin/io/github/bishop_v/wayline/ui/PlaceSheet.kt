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
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.filled.Bookmark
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
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material.icons.filled.Navigation
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.TextButton
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.ui.semantics.Role
import io.github.bishop_v.wayline.core.PlacePhoto
import io.github.bishop_v.wayline.core.PlaceReviews
import io.github.bishop_v.wayline.core.SheetDetent
import io.github.bishop_v.wayline.core.departureGroups
import io.github.bishop_v.wayline.core.osmLinks
import io.github.bishop_v.wayline.core.serverPlaceId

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

private enum class PlaceTab(val label: String) { OVERVIEW("Overview"), REVIEWS("Reviews"), ABOUT("About") }

/**
 * A place's sheet, laid out like the web place page: draggable between small, half and full height, with
 * Overview, Reviews and About tabs above photos and pill-shaped main actions docked at the bottom.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun PlaceSheet(
    place: Place,
    detent: SheetDetent = SheetDetent.HALF,
    availableHeight: Dp = 640.dp,
    onDetentChange: (SheetDetent) -> Unit = {},
    detailsLoading: Boolean = false,
    departures: List<io.github.bishop_v.wayline.core.Departure> = emptyList(),
    departuresLoading: Boolean = false,
    departuresError: String? = null,
    photos: List<PlacePhoto> = emptyList(),
    reviews: PlaceReviews? = null,
    reviewsError: String? = null,
    hourZone: java.time.ZoneId? = null,
    use24Hour: Boolean = false,
    canStart: Boolean = false,
    onDirections: () -> Unit,
    onStart: () -> Unit = {},
    onShare: () -> Unit,
    /** The lists this place is on, to show Saved instead of Save. */
    savedIn: List<String> = emptyList(),
    onSave: () -> Unit = {},
    placeQuestion: io.github.bishop_v.wayline.core.PlaceQuestion? = null,
    osmSignedIn: Boolean = false,
    osmBusy: Boolean = false,
    onAnswerQuestion: (io.github.bishop_v.wayline.core.PlaceQuestion, io.github.bishop_v.wayline.core.PlaceQuestionChoice) -> Unit = { _, _ -> },
    onDismissQuestion: (io.github.bishop_v.wayline.core.PlaceQuestion) -> Unit = {},
    onSuggestEdit: (() -> Unit)? = null,
    onAddMissingPlaceHere: (() -> Unit)? = null,
    onClose: () -> Unit,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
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
    var tab by remember(place.id) { mutableStateOf(PlaceTab.OVERVIEW) }
    val open = { uri: String ->
        runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(uri))) }
        Unit
    }
    val dial = place.phone?.split(';')?.firstOrNull()?.filter { it.isDigit() || it == '+' }?.takeIf { it.isNotEmpty() }

    DraggableSheetContainer(
        detent = detent,
        availableHeight = availableHeight,
        minHeight = 176.dp,
        onDetentChange = onDetentChange,
        header = {
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, bottom = 6.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Column(Modifier.weight(1f).padding(top = 2.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(place.name, style = MaterialTheme.typography.headlineSmall)
                    if (place.subtitle.isNotBlank() || wheelchairBadge) {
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
                                    modifier = Modifier.size(16.dp).clickable { tab = PlaceTab.ABOUT },
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    if (evaluatedHours != null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = if (evaluatedHours.open) "Open" else "Closed",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
                                color = if (evaluatedHours.open) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                            )
                            if (evaluatedHours.transition.isNotBlank()) {
                                Text(
                                    text = " · ${evaluatedHours.transition}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    val summary = reviews?.summary
                    val average = summary?.average
                    if (summary != null && average != null && summary.count > 0) {
                        Text(
                            String.format(androidx.compose.ui.platform.LocalConfiguration.current.locales[0], "%.1f ★ · %d review%s", average, summary.count, if (summary.count == 1) "" else "s"),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                IconButton(onClick = onClose) { Icon(Icons.Filled.Close, contentDescription = "Close") }
            }
        },
    ) {
        if (detent != SheetDetent.SMALL) {
            TabRow(selectedTabIndex = tab.ordinal, modifier = Modifier.padding(horizontal = 20.dp)) {
                PlaceTab.entries.forEach { item ->
                    Tab(selected = tab == item, onClick = { tab = item }, text = { Text(item.label) })
                }
            }
            if (detailsLoading) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp))
            Column(
                Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                when (tab) {
                    PlaceTab.OVERVIEW -> {
                        if (photos.size == 1) {
                            PhotoTile(photos.first(), 150.dp, Modifier.fillMaxWidth(), open)
                        } else if (photos.size > 1) {
                            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                photos.forEach { PhotoTile(it, 148.dp, Modifier.width(220.dp), open) }
                            }
                        }
                        val hasContact = place.address != null || place.openingHours != null || place.website != null || place.phone != null
                        if (hasContact) {
                            Card {
                                place.address?.let { PlaceDetailRow(icon = Icons.Filled.Place, label = it, contentDescription = "Address") }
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
                                        onClick = { open(uriText) },
                                    )
                                }
                                place.phone?.let { phone ->
                                    PlaceDetailRow(
                                        icon = Icons.Filled.Phone,
                                        label = phone,
                                        contentDescription = "Phone",
                                        isLink = dial != null,
                                        onClick = dial?.let { number -> { dialNumber(context, number) } },
                                    )
                                }
                            }
                        }
                        if (facts.isNotEmpty()) {
                            Card {
                                Text("Good to know", style = MaterialTheme.typography.titleSmall)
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
                        if (place.isTransitStop) {
                            Card {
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
                        if (place.isDroppedPin && onAddMissingPlaceHere != null) {
                            OutlinedButton(onClick = onAddMissingPlaceHere, shape = CircleShape) {
                                Text("Add a missing place here")
                            }
                        }
                        if (placeQuestion != null) {
                            PlaceQuestionCard(
                                question = placeQuestion,
                                signedIn = osmSignedIn,
                                busy = osmBusy,
                                onChoose = { choice -> onAnswerQuestion(placeQuestion, choice) },
                                onDismiss = { onDismissQuestion(placeQuestion) },
                            )
                        }
                    }
                    PlaceTab.REVIEWS -> ReviewsTab(reviews, reviewsError, serverPlaceId(place) != null, open)
                    PlaceTab.ABOUT -> {
                        val (viewLink, reportLink) = osmLinks(place)
                        Card {
                            if (place.address == null) {
                                PlaceDetailRow(
                                    icon = Icons.Filled.Place,
                                    label = String.format(java.util.Locale.ROOT, "%.6f, %.6f", place.point.lat, place.point.lon),
                                    contentDescription = "Coordinates",
                                )
                            }
                            place.operator?.takeIf { it.isNotBlank() && it != place.network }?.let {
                                PlaceDetailRow(icon = Icons.Filled.Info, label = "Operated by $it", contentDescription = "Operator")
                            }
                            place.cuisine?.split(';')
                                ?.joinToString(", ") { it.trim().replace('_', ' ').replaceFirstChar { c -> c.uppercase() } }
                                ?.takeIf { it.isNotBlank() }
                                ?.let { PlaceDetailRow(icon = Icons.Filled.Info, label = it, contentDescription = "Cuisine") }
                            wheelchairLabel?.let {
                                PlaceDetailRow(icon = Icons.Filled.Accessible, label = it, contentDescription = "Accessibility")
                            }
                            place.checkDate?.takeIf { it.isNotBlank() }?.let {
                                PlaceDetailRow(icon = Icons.Filled.Schedule, label = "Last checked $it", contentDescription = "Last checked")
                            }
                        }
                        if (place.isDroppedPin && onAddMissingPlaceHere != null) {
                            TextButton(onClick = onAddMissingPlaceHere) { Text("Add a missing place here") }
                        } else if (onSuggestEdit != null && !place.isDroppedPin) {
                            TextButton(onClick = onSuggestEdit) { Text("Suggest an edit") }
                        }
                        TextButton(onClick = { open(viewLink) }) { Text("View or edit in OpenStreetMap") }
                        TextButton(onClick = { open(reportLink) }) { Text("Report a map issue") }
                    }
                }
            }
        } else {
            Spacer(Modifier.weight(1f))
        }
        HorizontalDivider()
        Row(
            Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier
                    .clip(CircleShape)
                    .combinedClickable(
                        role = Role.Button,
                        onClick = onDirections,
                        onLongClickLabel = if (canStart) "Start guidance" else null,
                        onLongClick = { if (canStart) onStart() else onDirections() },
                    ),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Filled.Directions, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Directions", style = MaterialTheme.typography.labelLarge)
                }
            }
            if (canStart) {
                FilledTonalButton(
                    onClick = onStart,
                    shape = CircleShape,
                    colors = ButtonDefaults.filledTonalButtonColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    ),
                ) {
                    Icon(Icons.Filled.Navigation, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Start")
                }
            }
            FilledTonalButton(
                onClick = onSave,
                shape = CircleShape,
                colors = ButtonDefaults.filledTonalButtonColors(
                    containerColor = if (savedIn.isEmpty()) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.primaryContainer,
                    contentColor = if (savedIn.isEmpty()) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onPrimaryContainer,
                ),
                modifier = Modifier.semantics {
                    contentDescription = if (savedIn.isEmpty()) "Save to a list" else "Saved in " + savedIn.joinToString(", ")
                },
            ) {
                Icon(
                    if (savedIn.isEmpty()) Icons.Outlined.BookmarkBorder else Icons.Filled.Bookmark,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(if (savedIn.isEmpty()) "Save" else "Saved")
            }
            if (dial != null) {
                FilledTonalButton(onClick = { dialNumber(context, dial) }, shape = CircleShape) {
                    Icon(Icons.Filled.Phone, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Call")
                }
            }
            FilledTonalButton(onClick = onShare, shape = CircleShape) {
                Icon(Icons.Filled.Share, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Share")
            }
        }
    }
}

private fun dialNumber(context: android.content.Context, number: String) {
    runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_DIAL, android.net.Uri.parse("tel:$number"))) }
}

/** Fields grouped on a card, as on the web place page. */
@Composable
private fun Card(content: @Composable ColumnScope.() -> Unit) {
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)) {
        Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

/** A photo with its credit; tapping it opens the photo's page on Wikimedia Commons. */
@Composable
private fun PhotoTile(photo: PlacePhoto, height: Dp, modifier: Modifier, open: (String) -> Unit) {
    Box(modifier.height(height).clip(RoundedCornerShape(12.dp)).clickable { open(photo.page) }) {
        RemoteImage(photo.url, "Photo by ${photo.credit}", Modifier.fillMaxSize())
        Text(
            photo.credit,
            style = MaterialTheme.typography.labelSmall,
            color = androidx.compose.ui.graphics.Color.White,
            maxLines = 1,
            modifier = Modifier.align(Alignment.BottomStart).padding(6.dp)
                .background(androidx.compose.ui.graphics.Color.Black.copy(alpha = 0.55f), RoundedCornerShape(4.dp))
                .padding(horizontal = 6.dp, vertical = 3.dp),
        )
    }
}

/** Reviews from Mangrove, the open review service, with each review's credit. */
@Composable
private fun ReviewsTab(reviews: PlaceReviews?, error: String?, available: Boolean, open: (String) -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        when {
            error != null -> Text(error, style = MaterialTheme.typography.bodyMedium, color = muted)
            reviews == null -> CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
            else -> {
                val average = reviews.summary.average
                if (average != null && reviews.summary.count > 0) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(String.format(androidx.compose.ui.platform.LocalConfiguration.current.locales[0], "%.1f", average), style = MaterialTheme.typography.headlineMedium)
                        Spacer(Modifier.width(8.dp))
                        Column {
                            StarRow(kotlin.math.round(average).toInt())
                            Text("${reviews.summary.count} rating" + if (reviews.summary.count == 1) "" else "s",
                                style = MaterialTheme.typography.bodySmall, color = muted)
                        }
                    }
                }
                if (reviews.reviews.isEmpty()) {
                    Text(if (available) "No reviews yet." else "Reviews show for places from the map's data.",
                        style = MaterialTheme.typography.bodyMedium, color = muted)
                }
                reviews.reviews.forEach { review ->
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(review.nickname?.takeIf { it.isNotBlank() } ?: "Someone", style = MaterialTheme.typography.titleSmall)
                            review.stars?.let { StarRow(it) }
                            review.issued?.let { issued ->
                                runCatching {
                                    java.time.format.DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM)
                                        .format(java.time.Instant.parse(issued).atZone(java.time.ZoneId.systemDefault()))
                                }.getOrNull()?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = muted) }
                            }
                        }
                        review.opinion?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                        Text(review.license, style = MaterialTheme.typography.labelSmall, color = muted)
                    }
                    HorizontalDivider()
                }
                if (reviews.reviews.isNotEmpty()) {
                    TextButton(onClick = { open("https://mangrove.reviews/") }) { Text("Reviews from Mangrove") }
                }
            }
        }
    }
}

@Composable
private fun StarRow(stars: Int) {
    Row(Modifier.semantics(mergeDescendants = true) { contentDescription = "$stars out of 5 stars" }) {
        for (value in 1..5) {
            Icon(
                if (value <= stars) Icons.Filled.Star else Icons.Outlined.StarOutline,
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = MaterialTheme.colorScheme.primary,
            )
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
                val groups = departureGroups(departures)
                groups.forEach { (kind, rows) ->
                    if (groups.size > 1) {
                        Text(kind.group, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    rows.take(8).forEach { dep -> DepartureRow(dep, zone, use24Hour) }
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
    val badgeBg = parseHexColor(dep.colors?.background) ?: MaterialTheme.colorScheme.secondaryContainer
    val badgeFg = parseHexColor(dep.colors?.text) ?: MaterialTheme.colorScheme.onSecondaryContainer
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
                text = dep.lineName.ifBlank { dep.mode.lowercase() },
                style = MaterialTheme.typography.labelMedium,
                fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            )
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(
                text = dep.headsign.ifBlank { dep.stopName },
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
            )
            dep.platform?.let { platform ->
                Text(
                    platform.label,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.width(8.dp))
        Column(horizontalAlignment = Alignment.End) {
            Text(
                text = formatDepartureTime(dep.time, zone ?: dep.timeZone?.let { runCatching { java.time.ZoneId.of(it) }.getOrNull() }, use24Hour),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
            )
            if (dep.isCancelled) {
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
