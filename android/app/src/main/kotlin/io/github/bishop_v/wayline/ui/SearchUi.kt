package io.github.bishop_v.wayline.ui

import android.content.Context
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DirectionsTransit
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.LocalCafe
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Park
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Restaurant
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Train
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.QuickCategories
import io.github.bishop_v.wayline.core.QuickCategory
import io.github.bishop_v.wayline.core.RecentSearch
import io.github.bishop_v.wayline.core.RecentSearches
import io.github.bishop_v.wayline.core.SearchFilter

/** On-device storage for recent searches. Recent searches never leave the device. */
class RecentSearchStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(): List<RecentSearch> = RecentSearches.decode(prefs.getString(KEY_ITEMS, null))

    fun save(items: List<RecentSearch>) {
        prefs.edit().putString(KEY_ITEMS, RecentSearches.encode(items)).apply()
    }

    private companion object {
        const val PREFS_NAME = "wayline_recent_searches"
        const val KEY_ITEMS = "items"
    }
}

@Composable
fun SearchBar(
    query: String,
    open: Boolean,
    placeholder: String,
    onQueryChange: (String) -> Unit,
    onOpen: () -> Unit,
    onBack: () -> Unit,
    onClear: () -> Unit,
    onSubmit: () -> Unit,
    onAccountClick: (() -> Unit)? = null,
    showBack: Boolean = open,
    modifier: Modifier = Modifier,
) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(open) { if (open) runCatching { focus.requestFocus() } }
    Surface(
        modifier = modifier.fillMaxWidth().heightIn(min = 52.dp),
        shape = RoundedCornerShape(26.dp),
        shadowElevation = if (open) 0.dp else 4.dp,
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (showBack) {
                IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
            } else {
                Icon(
                    Icons.Filled.Search, contentDescription = null,
                    modifier = Modifier.padding(start = 16.dp, end = 12.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (query.isEmpty()) {
                    Text(placeholder, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge)
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus).onFocusChanged { if (it.isFocused && !open) onOpen() },
                )
            }
            if (query.isNotEmpty()) {
                IconButton(onClick = onClear) { Icon(Icons.Filled.Close, contentDescription = "Clear search") }
            } else if (!open && onAccountClick != null) {
                IconButton(onClick = onAccountClick) {
                    Icon(
                        Icons.Filled.AccountCircle,
                        contentDescription = "Account and settings",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                Box(Modifier.size(12.dp))
            }
        }
    }
}

@Composable
fun CategoryChips(
    activeCategoryId: String?,
    onSelect: (QuickCategory) -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyRow(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(QuickCategories.all, key = { it.id }) { category ->
            val selected = category.id == activeCategoryId
            val icon = when (category.id) {
                "food" -> Icons.Filled.Restaurant
                "coffee" -> Icons.Filled.LocalCafe
                "parks" -> Icons.Filled.Park
                "transit" -> Icons.Filled.DirectionsTransit
                else -> Icons.Filled.Place
            }
            FilterChip(
                selected = selected,
                onClick = { onSelect(category) },
                label = { Text(category.title) },
                leadingIcon = {
                    Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp))
                },
                colors = FilterChipDefaults.filterChipColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                    labelColor = MaterialTheme.colorScheme.onSurface,
                    iconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    selectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
                    selectedLabelColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    selectedLeadingIconColor = MaterialTheme.colorScheme.onPrimaryContainer,
                ),
                elevation = FilterChipDefaults.filterChipElevation(elevation = 3.dp, pressedElevation = 6.dp),
            )
        }
    }
}

/** Full-screen search page with on-device recent searches and live suggestions while typing. */
@Composable
fun SearchResults(
    query: String,
    results: List<Place>,
    recentSearches: List<RecentSearch>,
    searching: Boolean,
    error: String?,
    offerMyLocation: Boolean,
    onChoose: (Place) -> Unit,
    onChooseRecent: (RecentSearch) -> Unit,
    onRemoveRecent: (String) -> Unit,
    onClearRecents: () -> Unit,
    onChooseMyLocation: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier) {
        if (searching) LinearProgressIndicator(Modifier.fillMaxWidth())
        LazyColumn {
            if (offerMyLocation) {
                item {
                    ResultRow(Icons.Filled.MyLocation, "Your location", null, onClick = onChooseMyLocation)
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
            }
            if (query.isBlank() && recentSearches.isNotEmpty()) {
                item {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "Recent searches",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = onClearRecents) {
                            Text("Clear all")
                        }
                    }
                }
                items(recentSearches, key = { "recent:${it.id}" }) { recent ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onChooseRecent(recent) }
                            .padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.size(36.dp)) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(Icons.Filled.History, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
                            }
                        }
                        Column(Modifier.weight(1f)) {
                            Text(recent.query, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            val recentSubtitle = recent.subtitle
                            if (!recentSubtitle.isNullOrBlank()) {
                                Text(
                                    recentSubtitle,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        IconButton(onClick = { onRemoveRecent(recent.id) }) {
                            Icon(Icons.Filled.Close, contentDescription = "Remove recent search", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
            items(results, key = { it.id }) { place ->
                val icon = if (place.kind == "station" || place.kind == "stop") Icons.Filled.Train else Icons.Filled.Place
                val subtitle = buildString {
                    append(place.subtitle)
                    if (place.foundWorldwide) {
                        if (isNotEmpty()) append(" · ")
                        append("Worldwide")
                    }
                }.ifBlank { null }
                ResultRow(icon, place.name, subtitle) { onChoose(place) }
            }
            if (error != null && !searching) {
                item {
                    Text(
                        error, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 16.dp),
                    )
                }
            }
        }
    }
}

/** Floating button shown when the map moves after a search. */
@Composable
fun SearchThisAreaButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = 4.dp,
        modifier = modifier,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(8.dp))
            Text("Search this area", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        }
    }
}

/** Bottom results list sheet with filter chips for open now, rating, price, and category. */
@Composable
fun SearchResultsSheet(
    title: String,
    allResults: List<Place>,
    filteredResults: List<Place>,
    filter: SearchFilter,
    loading: Boolean,
    error: String?,
    detent: io.github.bishop_v.wayline.core.SheetDetent = io.github.bishop_v.wayline.core.SheetDetent.HALF,
    availableHeight: androidx.compose.ui.unit.Dp = 640.dp,
    onDetentChange: (io.github.bishop_v.wayline.core.SheetDetent) -> Unit = {},
    onToggleOpenNow: () -> Unit,
    onCycleRating: () -> Unit,
    onCyclePrice: () -> Unit,
    onToggleCategory: (String) -> Unit,
    onClearFilters: () -> Unit,
    onChoose: (Place) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val availablePrices = remember(allResults) { SearchFilter.availablePrices(allResults) }
    val showRating = remember(allResults) { SearchFilter.hasRatings(allResults) }
    val categories = remember(allResults) { SearchFilter.availableCategories(allResults) }

    DraggableSheetContainer(
        detent = detent,
        availableHeight = availableHeight,
        minHeight = 148.dp,
        onDetentChange = onDetentChange,
        modifier = modifier,
        header = {
            Column(Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            if (filteredResults.size == 1) "1 result" else "${filteredResults.size} results",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    IconButton(onClick = onClose) {
                        Icon(Icons.Filled.Close, contentDescription = "Close results")
                    }
                }
                if (loading) LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp))
                LazyRow(
                    modifier = Modifier.fillMaxWidth(),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item {
                        FilterChip(
                            selected = filter.openNow,
                            onClick = onToggleOpenNow,
                            label = { Text("Open now") },
                            leadingIcon = { Icon(Icons.Filled.Schedule, contentDescription = null, modifier = Modifier.size(16.dp)) },
                        )
                    }
                    if (showRating) {
                        item {
                            val label = filter.minRating?.let { "${String.format(java.util.Locale.ROOT, "%.1f", it).removeSuffix(".0")}+" } ?: "Rating"
                            FilterChip(
                                selected = filter.minRating != null,
                                onClick = onCycleRating,
                                label = { Text(label) },
                                leadingIcon = { Icon(Icons.Filled.Star, contentDescription = null, modifier = Modifier.size(16.dp)) },
                            )
                        }
                    }
                    if (availablePrices.isNotEmpty()) {
                        item {
                            val label = filter.maxPrice?.let { "$".repeat(it) } ?: "Price"
                            FilterChip(
                                selected = filter.maxPrice != null,
                                onClick = onCyclePrice,
                                label = { Text(label) },
                            )
                        }
                    }
                    items(categories, key = { "cat:$it" }) { kind ->
                        val pretty = if (kind == "cafe") "Café" else kind.replace('_', ' ').replaceFirstChar { it.uppercase() }
                        FilterChip(
                            selected = filter.category.equals(kind, ignoreCase = true),
                            onClick = { onToggleCategory(kind) },
                            label = { Text(pretty) },
                        )
                    }
                }
            }
        },
    ) {
        if (detent != io.github.bishop_v.wayline.core.SheetDetent.SMALL) {
            LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f),
                contentPadding = PaddingValues(bottom = 16.dp),
            ) {
                items(filteredResults, key = { it.id }) { place ->
                    val icon = if (place.kind == "station" || place.kind == "stop") Icons.Filled.Train else Icons.Filled.Place
                    val subtitle = buildString {
                        append(place.subtitle)
                        place.rating?.let {
                            if (isNotEmpty()) append(" · ")
                            append(String.format(java.util.Locale.ROOT, "%.1f", it))
                        }
                        place.priceLevel?.let {
                            if (isNotEmpty()) append(" · ")
                            append("$".repeat(it))
                        }
                        if (place.foundWorldwide) {
                            if (isNotEmpty()) append(" · ")
                            append("Worldwide")
                        }
                    }.ifBlank { null }
                    ResultRow(icon, place.name, subtitle) { onChoose(place) }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
                if (!loading && filteredResults.isEmpty()) {
                    item {
                        Column(Modifier.padding(horizontal = 20.dp, vertical = 16.dp)) {
                            Text(
                                error ?: "No matching places found.",
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            if (!filter.isEmpty) {
                                TextButton(onClick = onClearFilters) {
                                    Text("Clear filters")
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ResultRow(icon: ImageVector, title: String, subtitle: String?, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.size(36.dp)) {
            Box(contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
            }
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) {
                Text(
                    subtitle, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}
