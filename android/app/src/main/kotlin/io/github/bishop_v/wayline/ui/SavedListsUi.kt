package io.github.bishop_v.wayline.ui

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.CardGiftcard
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FitnessCenter
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.Flight
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.LocalCafe
import androidx.compose.material.icons.filled.Luggage
import androidx.compose.material.icons.filled.MusicNote
import androidx.compose.material.icons.filled.Park
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.Restaurant
import androidx.compose.material.icons.filled.School
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.ShoppingBag
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Terrain
import androidx.compose.material.icons.filled.Work
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.bishop_v.wayline.core.Format
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.NearbySavedPlace
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.RecentPlacesFilter
import io.github.bishop_v.wayline.core.RecentSearch
import io.github.bishop_v.wayline.core.RecentlySavedPlace
import io.github.bishop_v.wayline.core.SavedList
import io.github.bishop_v.wayline.core.SavedListRules
import io.github.bishop_v.wayline.core.SavedLists

/** Keeps the saved lists on this device only, in the web app's shape. */
class SavedListStore(context: Context) {
    private val prefs = context.getSharedPreferences("wayline_saved_lists", Context.MODE_PRIVATE)

    fun load(): SavedLists = SavedListRules.read(prefs.getString("lists", null))

    fun save(state: SavedLists) {
        prefs.edit().putString("lists", SavedListRules.encode(state)).apply()
    }
}

private val drawnIcons: Map<String, ImageVector> = mapOf(
    "heart" to Icons.Filled.Favorite, "flag" to Icons.Filled.Flag, "luggage" to Icons.Filled.Luggage,
    "bookmark" to Icons.Filled.Bookmark, "star" to Icons.Filled.Star, "utensils" to Icons.Filled.Restaurant,
    "coffee" to Icons.Filled.LocalCafe, "house" to Icons.Filled.Home, "briefcase" to Icons.Filled.Work,
    "camera" to Icons.Filled.PhotoCamera, "music" to Icons.Filled.MusicNote, "tree-pine" to Icons.Filled.Park,
    "mountain" to Icons.Filled.Terrain, "shopping-bag" to Icons.Filled.ShoppingBag, "dumbbell" to Icons.Filled.FitnessCenter,
    "plane" to Icons.Filled.Flight, "gift" to Icons.Filled.CardGiftcard, "book-open" to Icons.AutoMirrored.Filled.MenuBook,
    "graduation-cap" to Icons.Filled.School, "sparkles" to Icons.Filled.AutoAwesome,
)

fun listColor(hex: String): Color = runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(Color(0xFF2F5FB3))

@Composable
fun IconBadge(iconName: String, colorHex: String, size: Int = 34) {
    Surface(shape = CircleShape, color = listColor(colorHex), modifier = Modifier.size(size.dp)) {
        Box(contentAlignment = Alignment.Center) {
            val icon = drawnIcons[iconName]
            if (icon != null) Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size((size / 2).dp))
            else Text(iconName, fontSize = (size / 2).sp)
        }
    }
}

/** A list's icon on its colour, as the web app draws it: a drawn icon, or the list's emoji. */
@Composable
fun ListBadge(list: SavedList, size: Int = 34) = IconBadge(list.icon, list.color, size)

/**
 * The You tab: the person's lists, saved places nearby, recently saved places, and searchable/filterable recent places.
 * Opening a list shows its places, which the map shows too.
 */
@Composable
fun YouTabContent(
    lists: SavedLists,
    openList: SavedList?,
    recentPlaces: List<RecentSearch>,
    referencePoint: LonLat? = null,
    /** How the lists sync with an account, for the list page's note. */
    syncMode: ListSyncMode = ListSyncMode.OFF,
    expanded: Boolean,
    onOpenList: (String?) -> Unit,
    onNewList: (name: String, description: String, icon: String, color: String?) -> Unit,
    onEditList: (id: String, name: String, description: String, icon: String, color: String) -> Unit = { _, _, _, _, _ -> },
    onSetShown: (String, Boolean) -> Unit,
    onDeleteList: (String) -> Unit,
    onRemovePlace: (String, Place) -> Unit,
    onSelectPlace: (Place) -> Unit,
    onChooseRecent: (RecentSearch) -> Unit,
    onClearRecents: () -> Unit,
) {
    if (openList != null) {
        BackHandler { onOpenList(null) }
        ListContent(
            list = openList,
            syncMode = syncMode,
            onBack = { onOpenList(null) },
            onEditList = onEditList,
            onSetShown = onSetShown,
            onDelete = onDeleteList,
            onRemovePlace = onRemovePlace,
            onSelectPlace = onSelectPlace,
        )
        return
    }
    var creating by remember { mutableStateOf(false) }
    var confirmClear by remember { mutableStateOf(false) }
    var recentFilter by remember { mutableStateOf(RecentPlacesFilter()) }
    val nearbySaved = remember(lists, referencePoint) {
        referencePoint?.let { SavedListRules.savedPlacesNearby(lists, it) }.orEmpty()
    }
    val recentlySaved = remember(lists) { SavedListRules.recentlySaved(lists) }
    val categories = remember(recentPlaces) { SavedListRules.recentPlaceCategories(recentPlaces) }
    val areas = remember(recentPlaces) { SavedListRules.recentPlaceAreas(recentPlaces) }
    val filteredRecents = remember(recentPlaces, lists, recentFilter) {
        SavedListRules.filterRecentPlaces(recentPlaces, lists, recentFilter)
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 16.dp)) {
        item {
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Your lists", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                TextButton(onClick = { creating = true }) {
                    Icon(Icons.Filled.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.size(6.dp))
                    Text("New list")
                }
            }
        }
        if (!expanded) return@LazyColumn
        items(lists.lists, key = { it.id }) { list ->
            Row(
                Modifier.fillMaxWidth().clickable { onOpenList(list.id) }.padding(horizontal = 20.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                ListBadge(list)
                Column(Modifier.weight(1f)) {
                    Text(list.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(SavedListRules.summary(list), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (list.description.isNotBlank()) {
                        Text(
                            list.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
        if (nearbySaved.isNotEmpty()) {
            item {
                HorizontalDivider(Modifier.padding(vertical = 8.dp))
                NearbySavedSection(nearbySaved, onSelectPlace = onSelectPlace)
            }
        }
        if (recentlySaved.isNotEmpty()) {
            item {
                HorizontalDivider(Modifier.padding(vertical = 8.dp))
                RecentlySavedSection(recentlySaved, onSelectPlace = onSelectPlace)
            }
        }
        item {
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Recent places", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                if (recentPlaces.isNotEmpty()) TextButton(onClick = { confirmClear = true }) { Text("Clear") }
            }
            if (recentPlaces.isEmpty()) {
                Text(
                    "Places you open show here. They stay on this device.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                )
            } else {
                RecentPlacesFilterBar(
                    filter = recentFilter,
                    categories = categories,
                    areas = areas,
                    onFilterChange = { recentFilter = it },
                )
            }
        }
        if (recentPlaces.isNotEmpty() && filteredRecents.isEmpty() && recentFilter.isActive) {
            item {
                Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                    Text(
                        "No recent places match those filters.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    TextButton(onClick = { recentFilter = RecentPlacesFilter() }) {
                        Text("Clear filters")
                    }
                }
            }
        }
        items(filteredRecents, key = { "recent:" + it.id }) { recent ->
            Row(
                Modifier.fillMaxWidth().clickable { onChooseRecent(recent) }.padding(horizontal = 20.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Icon(Icons.Filled.History, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Column(Modifier.weight(1f)) {
                    Text(recent.query, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    recent.subtitle?.let {
                        Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
    if (creating) {
        val defaultColor = SavedListRules.listColors[lists.lists.count { it.starter == null } % SavedListRules.listColors.size]
        ListEditorDialog(
            title = "New list",
            confirmLabel = "Create",
            initialName = "",
            initialDescription = "",
            initialIcon = "bookmark",
            initialColor = defaultColor,
            onDismiss = { creating = false },
            onSave = { name, description, icon, color ->
                creating = false
                onNewList(name, description, icon, color)
            },
        )
    }
    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear recent places?") },
            text = { Text("They're removed from this device for good. Your recent searches go too.") },
            confirmButton = { TextButton(onClick = { confirmClear = false; onClearRecents() }) { Text("Clear") } },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun NearbySavedSection(items: List<NearbySavedPlace>, onSelectPlace: (Place) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Saved places nearby", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Text("Within 25 km", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        LazyRow(
            contentPadding = PaddingValues(horizontal = 20.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(items, key = { "nearby:" + SavedListRules.placeKey(it.place) }) { item ->
                Surface(
                    onClick = { onSelectPlace(item.place) },
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                    modifier = Modifier.width(172.dp),
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            IconBadge(item.listIcon, item.listColor, size = 26)
                            Text(
                                Format.distance(item.distanceMetres),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Text(
                            item.place.name,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            item.listName,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RecentlySavedSection(items: List<RecentlySavedPlace>, onSelectPlace: (Place) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            "Recently saved",
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(horizontal = 20.dp),
        )
        LazyRow(
            contentPadding = PaddingValues(horizontal = 20.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(items, key = { "recent-saved:" + SavedListRules.placeKey(it.place) }) { item ->
                Surface(
                    onClick = { onSelectPlace(item.place) },
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                    modifier = Modifier.width(172.dp),
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        IconBadge(item.listIcon, item.listColor, size = 26)
                        Text(
                            item.place.name,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            item.listName,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RecentPlacesFilterBar(
    filter: RecentPlacesFilter,
    categories: List<String>,
    areas: List<String>,
    onFilterChange: (RecentPlacesFilter) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(bottom = 6.dp)) {
        OutlinedTextField(
            value = filter.query,
            onValueChange = { onFilterChange(filter.copy(query = it)) },
            placeholder = { Text("Search recent places") },
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
            trailingIcon = {
                if (filter.query.isNotEmpty()) {
                    IconButton(onClick = { onFilterChange(filter.copy(query = "")) }) {
                        Icon(Icons.Filled.Close, contentDescription = "Clear search", modifier = Modifier.size(18.dp))
                    }
                }
            },
            singleLine = true,
            shape = RoundedCornerShape(24.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
        )
        LazyRow(
            contentPadding = PaddingValues(horizontal = 20.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                FilterChip(
                    selected = filter.savedOnly,
                    onClick = { onFilterChange(filter.copy(savedOnly = !filter.savedOnly)) },
                    label = { Text("Saved") },
                )
            }
            items(categories, key = { "cat:$it" }) { cat ->
                val active = filter.category.equals(cat, ignoreCase = true)
                FilterChip(
                    selected = active,
                    onClick = { onFilterChange(filter.copy(category = if (active) null else cat)) },
                    label = { Text(cat) },
                )
            }
            items(areas, key = { "area:$it" }) { area ->
                val active = filter.area.equals(area, ignoreCase = true)
                FilterChip(
                    selected = active,
                    onClick = { onFilterChange(filter.copy(area = if (active) null else area)) },
                    label = { Text(area) },
                )
            }
            if (filter.isActive) {
                item {
                    TextButton(onClick = { onFilterChange(RecentPlacesFilter()) }) {
                        Text("Clear")
                    }
                }
            }
        }
    }
}

@Composable
private fun ListContent(
    list: SavedList,
    syncMode: ListSyncMode,
    onBack: () -> Unit,
    onEditList: (id: String, name: String, description: String, icon: String, color: String) -> Unit,
    onSetShown: (String, Boolean) -> Unit,
    onDelete: (String) -> Unit,
    onRemovePlace: (String, Place) -> Unit,
    onSelectPlace: (Place) -> Unit,
) {
    var confirmDelete by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    val places = remember(list) { SavedListRules.places(list) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 12.dp)) {
        item {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "All lists") }
                ListBadge(list, size = 28)
                Spacer(Modifier.size(10.dp))
                Text(list.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                IconButton(onClick = { editing = true }) {
                    Icon(Icons.Filled.Edit, contentDescription = "Edit list")
                }
            }
            Text(
                SavedListRules.summary(list) + when (syncMode) {
                    ListSyncMode.SERVER -> " · synced to your account"
                    ListSyncMode.PRIVATE -> " · not syncing on this phone"
                    ListSyncMode.OFF -> " · only on this device"
                },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 20.dp),
            )
            if (syncMode != ListSyncMode.OFF) {
                Text(
                    if (syncMode == ListSyncMode.SERVER) {
                        "Whoever runs this Wayline server could read your synced lists."
                    } else {
                        "Private sync is on for your account. This phone can't unlock it yet, so your lists don't sync here."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 2.dp),
                )
            }
            if (list.description.isNotBlank()) {
                Text(list.description, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Show on map", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                Switch(checked = list.shown, onCheckedChange = { onSetShown(list.id, it) })
            }
            if (list.starter == null) {
                TextButton(onClick = { confirmDelete = true }, modifier = Modifier.padding(horizontal = 8.dp)) { Text("Delete list") }
            }
            HorizontalDivider(Modifier.padding(vertical = 6.dp))
            if (places.isEmpty()) {
                Text(
                    "Use Save on a place to add it here.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                )
            }
        }
        items(places, key = { SavedListRules.placeKey(it) }) { place ->
            Row(
                Modifier.fillMaxWidth().clickable { onSelectPlace(place) }.padding(start = 20.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(place.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (place.subtitle.isNotBlank()) {
                        Text(place.subtitle, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                IconButton(onClick = { onRemovePlace(list.id, place) }) {
                    Icon(Icons.Filled.Close, contentDescription = "Remove ${place.name} from ${list.name}")
                }
            }
        }
    }
    if (editing) {
        ListEditorDialog(
            title = "Edit list",
            confirmLabel = "Save",
            initialName = list.name,
            initialDescription = list.description,
            initialIcon = list.icon,
            initialColor = list.color,
            onDismiss = { editing = false },
            onSave = { name, description, icon, color ->
                editing = false
                onEditList(list.id, name, description, icon, color)
            },
        )
    }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Delete ${list.name}?") },
            text = { Text("Its places stay on any other lists.") },
            confirmButton = { TextButton(onClick = { confirmDelete = false; onDelete(list.id) }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun ListEditorDialog(
    title: String,
    confirmLabel: String,
    initialName: String,
    initialDescription: String,
    initialIcon: String,
    initialColor: String,
    onDismiss: () -> Unit,
    onSave: (name: String, description: String, icon: String, color: String) -> Unit,
) {
    var name by remember { mutableStateOf(initialName) }
    var description by remember { mutableStateOf(initialDescription) }
    var icon by remember { mutableStateOf(initialIcon) }
    var emojiInput by remember { mutableStateOf(if (initialIcon in SavedListRules.iconNames) "" else initialIcon) }
    var color by remember { mutableStateOf(initialColor) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    IconBadge(icon, color, size = 48)
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(SavedListRules.MAX_NAME) },
                    label = { Text("List name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = description,
                    onValueChange = { description = it.take(SavedListRules.MAX_DESCRIPTION) },
                    label = { Text("Description (optional)") },
                    maxLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text("Icon", style = MaterialTheme.typography.labelLarge)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(SavedListRules.iconOrder, key = { it }) { nameOption ->
                        val selected = icon == nameOption
                        Surface(
                            onClick = {
                                icon = nameOption
                                emojiInput = ""
                            },
                            shape = CircleShape,
                            color = if (selected) listColor(color) else MaterialTheme.colorScheme.surfaceVariant,
                            modifier = Modifier.size(38.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                val vec = drawnIcons[nameOption]
                                if (vec != null) {
                                    Icon(
                                        vec,
                                        contentDescription = nameOption,
                                        tint = if (selected) Color.White else MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                            }
                        }
                    }
                }
                OutlinedTextField(
                    value = emojiInput,
                    onValueChange = { raw ->
                        val trimmed = raw.trim()
                        emojiInput = trimmed
                        if (SavedListRules.validIcon(trimmed)) {
                            icon = trimmed
                        }
                    },
                    label = { Text("Or enter an emoji") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text("Colour", style = MaterialTheme.typography.labelLarge)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(SavedListRules.pickerColors, key = { it }) { hex ->
                        val selected = color.equals(hex, ignoreCase = true)
                        Surface(
                            onClick = { color = hex },
                            shape = CircleShape,
                            color = listColor(hex),
                            modifier = Modifier
                                .size(34.dp)
                                .then(
                                    if (selected) Modifier.border(2.dp, MaterialTheme.colorScheme.onSurface, CircleShape)
                                    else Modifier,
                                ),
                        ) {
                            if (selected) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(Icons.Filled.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onSave(name, description, icon, color) },
                enabled = name.isNotBlank(),
            ) {
                Text(confirmLabel)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/** Save on a place: every list with a tick where the place is, and a way to make a new list for it. */
@Composable
fun SavePickerDialog(
    place: Place,
    lists: SavedLists,
    onToggle: (String) -> Unit,
    onNewList: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var naming by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Save to a list") },
        text = {
            LazyColumn(Modifier.heightIn(max = 420.dp)) {
                items(lists.lists, key = { it.id }) { list ->
                    val on = SavedListRules.inList(list, place)
                    Row(
                        Modifier.fillMaxWidth().clickable { onToggle(list.id) }.padding(vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        ListBadge(list, size = 30)
                        Column(Modifier.weight(1f)) {
                            Text(list.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("Private", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Checkbox(checked = on, onCheckedChange = { onToggle(list.id) })
                    }
                }
                item {
                    if (naming) {
                        Column(Modifier.padding(top = 8.dp)) {
                            OutlinedTextField(
                                value = name,
                                onValueChange = { name = it.take(SavedListRules.MAX_NAME) },
                                label = { Text("New list name") },
                                singleLine = true,
                            )
                            Spacer(Modifier.height(6.dp))
                            TextButton(onClick = { onNewList(name); name = ""; naming = false }, enabled = name.isNotBlank()) {
                                Text("Create and save")
                            }
                        }
                    } else {
                        TextButton(onClick = { naming = true }) {
                            Icon(Icons.Filled.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.size(6.dp))
                            Text("New list")
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
    )
}
