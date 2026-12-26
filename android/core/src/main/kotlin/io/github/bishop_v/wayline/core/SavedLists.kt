package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

// Saved lists: several named lists of places, kept on this device and private. Mirrors src/saved-lists.ts in the web
// app and ios/Core/Sources/WaylineCore/SavedLists.swift, with the same starter lists, icons, colours and rules.
//
// Lists are stored in the web app's own JSON shape, so the encrypted sync between a person's devices can carry them
// unchanged. Each entry keeps its place as the JSON it was saved with, so fields this app doesn't use (saved on
// the web, say) survive a round trip.

/** A place on a list, as it was when saved. */
@Serializable
data class SavedEntry(val place: JsonObject, val savedAt: Long, val note: String? = null)

@Serializable
data class SavedList(
    val id: String,
    val name: String,
    val description: String = "",
    /** A name from [SavedListRules.iconNames], or an emoji. */
    val icon: String,
    val color: String,
    val shown: Boolean = true,
    /** Set on the four lists everyone starts with. They can be renamed but not deleted. */
    val starter: String? = null,
    val entries: List<SavedEntry> = emptyList(),
)

@Serializable
data class SavedLists(val version: Int = 1, val lists: List<SavedList> = emptyList())

/** A place on a list shown on the map, with that list's look. */
data class SavedPin(val place: Place, val icon: String, val color: String, val listName: String)

/** A saved place within range of the user's location or map view. */
data class NearbySavedPlace(
    val place: Place,
    val listName: String,
    val listIcon: String,
    val listColor: String,
    val distanceMetres: Double,
)

/** A saved place sorted by when it was most recently added to any list. */
data class RecentlySavedPlace(
    val place: Place,
    val listName: String,
    val listIcon: String,
    val listColor: String,
    val savedAt: Long,
    val note: String? = null,
)

/** Search and chip filters for the You tab's Recent places list. */
data class RecentPlacesFilter(
    val query: String = "",
    val savedOnly: Boolean = false,
    val category: String? = null,
    val area: String? = null,
) {
    val isActive: Boolean
        get() = query.isNotBlank() || savedOnly || !category.isNullOrBlank() || !area.isNullOrBlank()
}

object SavedListRules {
    /** Saved places show as pins from this zoom, where other place pins start, as on the web. */
    const val PIN_MIN_ZOOM = 10.5
    const val MAX_NAME = 60
    const val MAX_DESCRIPTION = 300
    const val NEARBY_RADIUS_METRES = 25_000.0
    const val RECENTLY_SAVED_DAYS = 180

    /** Drawn icons in stable order for the list icon picker. */
    val iconOrder = listOf(
        "heart", "flag", "luggage", "bookmark", "star", "utensils", "coffee", "house", "briefcase", "camera", "music",
        "tree-pine", "mountain", "shopping-bag", "dumbbell", "plane", "gift", "book-open", "graduation-cap", "sparkles",
    )

    /** The drawn icons a list can have; any single emoji works too. */
    val iconNames = iconOrder.toSet()

    /** Colours for lists people make, taken in turn. Each is dark enough for a white icon on it. */
    val listColors = listOf("#b45309", "#0e7490", "#7c3aed", "#be123c", "#15803d", "#4338ca", "#a21caf", "#475569")

    /** All colours offered in the list editor picker (starter colours + custom palette). */
    val pickerColors = listOf("#c2185b", "#00796b", "#6a1b9a", "#2f5fb3") + listColors

    private data class Starter(val id: String, val name: String, val icon: String, val color: String)

    private val starters = listOf(
        Starter("favourites", "Favourites", "heart", "#c2185b"),
        Starter("want-to-go", "Want to go", "flag", "#00796b"),
        Starter("trips", "Trips", "luggage", "#6a1b9a"),
        Starter("saved", "Saved places", "bookmark", "#2f5fb3"),
    )

    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true }
    private val colorPattern = Regex("^#[0-9a-fA-F]{6}$")
    private val osmIdPattern = Regex("^(?:osm|motis):((?:node|way|relation)/\\d+)$")
    private val osmColonPattern = Regex("^osm:(node|way|relation):(\\d+)$")
    private val osmReference = Regex("^(node|way|relation)/\\d+$")
    private val tileIdPattern = Regex("^(?:pois|places):(\\d+)$")
    private const val TYPE_STEP = 1L shl 44

    private fun starterList(starter: Starter) =
        SavedList(id = starter.id, name = starter.name, icon = starter.icon, color = starter.color, starter = starter.id)

    fun cleanText(value: String?, limit: Int) = value?.replace(Regex("\\s+"), " ")?.trim()?.take(limit).orEmpty()

    /** One emoji, or a drawn icon's name. Emoji are told apart by having no letters or digits. */
    fun validIcon(icon: String?): Boolean {
        if (icon == null) return false
        if (icon in iconNames) return true
        val value = icon.trim()
        return value == icon && value.isNotEmpty() && value.length <= 16 && value.none { it.isLetterOrDigit() || it.isWhitespace() }
    }

    /** The key a place has on the map and across devices: its OpenStreetMap feature, or its own id. */
    fun placeKey(id: String, osm: String?): String {
        osm?.takeIf { osmReference.matches(it) }?.let { return it }
        osmIdPattern.find(id)?.let { return it.groupValues[1] }
        osmColonPattern.find(id)?.let { return it.groupValues[1] + "/" + it.groupValues[2] }
        // Places picked from the web map's own index carry the OSM type in the high bits of their number.
        tileIdPattern.find(id)?.groupValues?.get(1)?.toLongOrNull()?.let { encoded ->
            val type = listOf("", "node", "way", "relation").getOrNull((encoded / TYPE_STEP).toInt()).orEmpty()
            if (type.isNotEmpty()) return "$type/${encoded % TYPE_STEP}"
        }
        return id
    }

    fun placeKey(place: Place) = placeKey(place.id, place.osmId)

    private fun JsonObject.string(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

    private fun entryKey(entry: SavedEntry) = placeKey(entry.place.string("id").orEmpty(), entry.place.string("osm"))

    /** The place as the web app keeps it: id, name, point, kind and, when known, area, address and OSM feature. */
    fun placeJson(place: Place): JsonObject = buildJsonObject {
        put("id", place.id)
        put("name", place.name)
        put("point", JsonArray(listOf(JsonPrimitive(place.point.lon), JsonPrimitive(place.point.lat))))
        put("kind", place.kind)
        place.area?.let { put("area", it) }
        place.address?.let { put("address", it) }
        placeKey(place).takeIf { osmReference.matches(it) }?.let { put("osm", it) }
    }

    /** The place an entry was saved with, or null when what's stored isn't a place. */
    fun place(entry: SavedEntry): Place? = placeFrom(entry.place)

    private fun placeFrom(value: JsonObject): Place? {
        val id = value.string("id") ?: return null
        val name = value.string("name") ?: return null
        val point = (value["point"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.doubleOrNull } ?: return null
        if (point.size != 2 || point.any { !it.isFinite() }) return null
        return Place(
            id = id,
            name = name,
            point = LonLat(point[0], point[1]),
            kind = value.string("kind") ?: "place",
            area = value.string("area"),
            address = value.string("address"),
            osmId = value.string("osm")?.takeIf { osmReference.matches(it) },
        )
    }

    private fun cleanEntries(value: JsonElement?, now: Long): List<SavedEntry> {
        val entries = mutableListOf<SavedEntry>()
        for (item in (value as? JsonArray).orEmpty()) {
            val obj = item as? JsonObject ?: continue
            val wrapped = obj["place"] as? JsonObject
            val placeObject = wrapped ?: obj
            if (placeFrom(placeObject) == null) continue
            val entry = SavedEntry(
                place = placeObject,
                savedAt = if (wrapped != null) (obj["savedAt"] as? JsonPrimitive)?.longOrNull ?: now else now,
                note = if (wrapped != null) cleanText(obj.string("note"), MAX_DESCRIPTION).ifEmpty { null } else null,
            )
            if (entries.any { entryKey(it) == entryKey(entry) }) continue
            entries += entry
        }
        return entries
    }

    /** Reads stored lists, cleaning what doesn't fit. With nothing stored, it starts the four starter lists. */
    fun read(raw: String?, now: Long = System.currentTimeMillis()): SavedLists {
        val stored = raw?.let { runCatching { json.parseToJsonElement(it) }.getOrNull() } as? JsonObject
        val lists = mutableListOf<SavedList>()
        var counter = 0
        for (item in (stored?.get("lists") as? JsonArray).orEmpty()) {
            val obj = item as? JsonObject ?: continue
            val starter = starters.firstOrNull { it.id == obj.string("starter") }
            if (starter != null && lists.any { it.starter == starter.id }) continue
            val id = obj.string("id")?.takeIf { it.isNotEmpty() } ?: newId(now, counter++)
            if (lists.any { it.id == id }) continue
            val name = cleanText(obj.string("name"), MAX_NAME).ifEmpty { starter?.name.orEmpty() }
            if (name.isEmpty()) continue
            val icon = obj.string("icon")
            val color = obj.string("color")
            lists += SavedList(
                id = id,
                name = name,
                description = cleanText(obj.string("description"), MAX_DESCRIPTION),
                icon = if (validIcon(icon)) icon!! else starter?.icon ?: "bookmark",
                color = if (color != null && colorPattern.matches(color)) color else starter?.color ?: listColors[0],
                shown = (obj["shown"] as? JsonPrimitive)?.contentOrNull != "false",
                starter = starter?.id,
                entries = cleanEntries(obj["entries"], now),
            )
        }
        // A starter list missing from what was kept comes back empty, in its usual place.
        starters.forEachIndexed { index, starter ->
            if (lists.none { it.starter == starter.id }) lists.add(minOf(index, lists.size), starterList(starter))
        }
        return SavedLists(version = 1, lists = lists)
    }

    fun encode(state: SavedLists): String = json.encodeToString(SavedLists.serializer(), state)

    private fun newId(now: Long, salt: Int) =
        "list-" + now.toString(36) + "-" + (kotlin.random.Random.nextLong(0, 36L * 36 * 36 * 36 * 36 * 36) + salt).toString(36)

    private fun update(state: SavedLists, id: String, change: (SavedList) -> SavedList) =
        state.copy(lists = state.lists.map { if (it.id == id) change(it) else it })

    fun listById(state: SavedLists, id: String) = state.lists.firstOrNull { it.id == id }

    fun inList(list: SavedList, place: Place) = list.entries.any { entryKey(it) == placeKey(place) }

    fun listsWith(state: SavedLists, place: Place) = state.lists.filter { inList(it, place) }

    /** Adds a place to a list, or takes it off when it's already there. New places go to the top. */
    fun togglePlace(state: SavedLists, id: String, place: Place, now: Long = System.currentTimeMillis()) = update(state, id) { list ->
        val key = placeKey(place)
        if (list.entries.any { entryKey(it) == key }) list.copy(entries = list.entries.filterNot { entryKey(it) == key })
        else list.copy(entries = listOf(SavedEntry(placeJson(place), now)) + list.entries)
    }

    fun removePlace(state: SavedLists, id: String, place: Place) = update(state, id) { list ->
        list.copy(entries = list.entries.filterNot { entryKey(it) == placeKey(place) })
    }

    /** Makes a new list with the chosen icon/colour/description (or the next colour). Returns null when the name is blank. */
    fun createList(
        state: SavedLists,
        name: String,
        icon: String = "bookmark",
        color: String? = null,
        description: String = "",
        now: Long = System.currentTimeMillis(),
    ): Pair<SavedLists, SavedList>? {
        val clean = cleanText(name, MAX_NAME)
        if (clean.isEmpty()) return null
        val custom = state.lists.count { it.starter == null }
        val chosenColor = if (color != null && colorPattern.matches(color)) color else listColors[custom % listColors.size]
        val list = SavedList(
            id = newId(now, state.lists.size),
            name = clean,
            description = cleanText(description, MAX_DESCRIPTION),
            icon = if (validIcon(icon)) icon else "bookmark",
            color = chosenColor,
        )
        return state.copy(lists = state.lists + list) to list
    }

    /** Updates a list's name, description, icon, and colour. Works on both starter and custom lists. */
    fun editList(
        state: SavedLists,
        id: String,
        name: String,
        description: String,
        icon: String,
        color: String,
    ): SavedLists = update(state, id) { list ->
        val cleanName = cleanText(name, MAX_NAME).ifEmpty { list.name }
        val cleanDescription = cleanText(description, MAX_DESCRIPTION)
        val validIco = if (validIcon(icon)) icon else list.icon
        val validColor = if (colorPattern.matches(color)) color else list.color
        list.copy(name = cleanName, description = cleanDescription, icon = validIco, color = validColor)
    }

    fun renameList(state: SavedLists, id: String, name: String): SavedLists {
        val clean = cleanText(name, MAX_NAME)
        return if (clean.isEmpty()) state else update(state, id) { it.copy(name = clean) }
    }

    fun setShown(state: SavedLists, id: String, shown: Boolean) = update(state, id) { it.copy(shown = shown) }

    /** Deletes a list people made. Starter lists stay. */
    fun deleteList(state: SavedLists, id: String) = state.copy(lists = state.lists.filter { it.id != id || it.starter != null })

    /** A list's places, newest first, as they were saved. */
    fun places(list: SavedList) = list.entries.mapNotNull { place(it) }

    /** Saved places within [radiusMetres] of [from], deduplicated across lists, nearest first. */
    fun savedPlacesNearby(
        state: SavedLists,
        from: LonLat,
        radiusMetres: Double = NEARBY_RADIUS_METRES,
        limit: Int = 12,
    ): List<NearbySavedPlace> {
        val seen = mutableSetOf<String>()
        val results = mutableListOf<NearbySavedPlace>()
        for (list in state.lists) {
            for (entry in list.entries) {
                val place = place(entry) ?: continue
                if (!seen.add(placeKey(place))) continue
                val dist = NavigationCore.distance(from, place.point)
                if (dist <= radiusMetres) {
                    results += NearbySavedPlace(place, list.name, list.icon, list.color, dist)
                }
            }
        }
        return results.sortedBy { it.distanceMetres }.take(limit)
    }

    /** Most recently saved places across all lists within [maxAgeDays], deduplicated keeping newest savedAt. */
    fun recentlySaved(
        state: SavedLists,
        nowMs: Long = System.currentTimeMillis(),
        maxAgeDays: Int = RECENTLY_SAVED_DAYS,
        limit: Int = 12,
    ): List<RecentlySavedPlace> {
        val cutoff = if (maxAgeDays > 0) nowMs - maxAgeDays.toLong() * 86_400_000L else Long.MIN_VALUE
        val best = LinkedHashMap<String, RecentlySavedPlace>()
        for (list in state.lists) {
            for (entry in list.entries) {
                if (entry.savedAt < cutoff) continue
                val place = place(entry) ?: continue
                val key = placeKey(place)
                val existing = best[key]
                if (existing == null || entry.savedAt > existing.savedAt) {
                    best[key] = RecentlySavedPlace(place, list.name, list.icon, list.color, entry.savedAt, entry.note)
                }
            }
        }
        return best.values.sortedByDescending { it.savedAt }.take(limit)
    }

    /** Filters recent places by query (name, subtitle, kind, or saved note), Saved-only, category, and area. */
    fun filterRecentPlaces(
        recents: List<RecentSearch>,
        saved: SavedLists,
        filter: RecentPlacesFilter,
    ): List<RecentSearch> {
        val base = recentPlaces(recents)
        if (!filter.isActive) return base
        val savedKeys = mutableSetOf<String>()
        val notesByKey = mutableMapOf<String, MutableList<String>>()
        for (list in saved.lists) {
            for (entry in list.entries) {
                val key = entryKey(entry)
                savedKeys += key
                entry.note?.takeIf { it.isNotBlank() }?.let { note ->
                    notesByKey.getOrPut(key) { mutableListOf() }.add(note.lowercase())
                }
            }
        }
        val query = filter.query.trim().lowercase()
        val category = filter.category?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val area = filter.area?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        return base.filter { item ->
            val key = item.placeId?.let { placeKey(it, null) }
            if (filter.savedOnly && (key == null || key !in savedKeys)) return@filter false
            if (category != null && item.kind?.trim()?.lowercase() != category) return@filter false
            if (area != null && item.subtitle?.lowercase()?.contains(area) != true) return@filter false
            if (query.isNotEmpty()) {
                val matchesText = item.query.lowercase().contains(query) ||
                    (item.subtitle?.lowercase()?.contains(query) == true) ||
                    (item.kind?.lowercase()?.contains(query) == true)
                val matchesNote = key != null && notesByKey[key]?.any { it.contains(query) } == true
                if (!matchesText && !matchesNote) return@filter false
            }
            true
        }
    }

    /** Distinct categories from recent places for filter chips. */
    fun recentPlaceCategories(recents: List<RecentSearch>, limit: Int = 8): List<String> {
        val seen = LinkedHashMap<String, String>()
        for (item in recentPlaces(recents)) {
            val kind = item.kind?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            val lower = kind.lowercase()
            if (lower == "coordinates" || lower == "place") continue
            seen.putIfAbsent(lower, kind)
        }
        return seen.values.sortedBy { it.lowercase() }.take(limit)
    }

    /** Distinct area tokens from recent place subtitles for filter chips. */
    fun recentPlaceAreas(recents: List<RecentSearch>, limit: Int = 6): List<String> {
        val seen = LinkedHashMap<String, String>()
        for (item in recentPlaces(recents)) {
            val subtitle = item.subtitle?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            val token = subtitle.split('·', ',').lastOrNull()?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            seen.putIfAbsent(token.lowercase(), token)
        }
        return seen.values.sortedBy { it.lowercase() }.take(limit)
    }

    /**
     * Places on lists shown on the map, each with the icon and colour of the first shown list it is on, in the order
     * the lists are kept.
     */
    fun shownPins(state: SavedLists): List<SavedPin> {
        val seen = mutableSetOf<String>()
        val pins = mutableListOf<SavedPin>()
        for (list in state.lists) {
            if (!list.shown) continue
            for (entry in list.entries) {
                val place = place(entry) ?: continue
                if (!seen.add(placeKey(place))) continue
                pins += SavedPin(place, list.icon, list.color, list.name)
            }
        }
        return pins
    }

    /** A short line for a list, as the web app words it: that it's private, and how many places. */
    fun summary(list: SavedList): String {
        val count = list.entries.size
        return "Private · " + if (count == 1) "1 place" else "$count places"
    }
}

/** Places opened or searched for lately that point at a place, newest first. */
fun recentPlaces(recents: List<RecentSearch>): List<RecentSearch> =
    recents.filter { it.placeId != null && it.lat != null && it.lon != null }
