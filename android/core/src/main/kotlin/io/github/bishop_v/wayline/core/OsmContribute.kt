package io.github.bishop_v.wayline.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Base64
import java.util.Locale
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max

/** Settings shared with the web app via config/contributions.json. */
@Serializable
data class ContributionsConfig(
    val enabled: Boolean = true,
    val notes: Boolean = true,
    val osmWebsite: String = "https://www.openstreetmap.org",
    val osmApi: String = "https://api.openstreetmap.org",
    val clientId: String = "",
    val staleAfterDays: Int = 365,
    val addPlaces: Boolean = true,
    val movePlaces: Boolean = true,
    val placeQuestions: Boolean = true,
    val testWebsite: String = "https://master.apis.dev.openstreetmap.org",
    val testApi: String = "https://master.apis.dev.openstreetmap.org",
    val testClientId: String = "",
) {
    fun endpoint(useTestServer: Boolean): OsmEndpoint {
        val rawWebsite = if (useTestServer) testWebsite else osmWebsite
        val rawApi = if (useTestServer) testApi else osmApi
        val rawClient = if (useTestServer) testClientId else clientId
        return OsmEndpoint(
            website = rawWebsite.trim().trimEnd('/'),
            api = rawApi.trim().trimEnd('/'),
            clientId = rawClient.trim(),
            isTestServer = useTestServer,
        )
    }

    companion object {
        const val MOBILE_REDIRECT_URI = "wayline://osm-login"
        const val OAUTH_SCOPE = "read_prefs write_api write_notes"

        private val json = Json { ignoreUnknownKeys = true }

        fun parse(text: String): ContributionsConfig =
            runCatching { json.decodeFromString<ContributionsConfig>(text) }.getOrDefault(ContributionsConfig())
    }
}

data class OsmEndpoint(
    val website: String,
    val api: String,
    val clientId: String,
    val isTestServer: Boolean,
) {
    val loginAvailable: Boolean get() = clientId.isNotEmpty()
}

@Serializable
data class OsmSession(
    val token: String,
    val userId: Long,
    val userName: String,
    val server: String,
)

sealed interface OsmAuthCallbackResult {
    data class Code(val code: String) : OsmAuthCallbackResult
    data object Cancelled : OsmAuthCallbackResult
    data class Error(val message: String) : OsmAuthCallbackResult
}

/** OAuth 2.0 PKCE helpers matching src/osm-api.ts. */
object OsmPkce {
    private val random = SecureRandom()
    private val encoder = Base64.getUrlEncoder().withoutPadding()

    fun base64Url(bytes: ByteArray): String = encoder.encodeToString(bytes)

    fun generateState(): String = base64Url(ByteArray(16).also(random::nextBytes))

    fun generateVerifier(): String = base64Url(ByteArray(32).also(random::nextBytes))

    fun codeChallenge(verifier: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.UTF_8))
        return base64Url(digest)
    }

    fun authorizeUrl(
        endpoint: OsmEndpoint,
        state: String,
        challenge: String,
        redirectUri: String = ContributionsConfig.MOBILE_REDIRECT_URI,
    ): String {
        val base = (endpoint.website.trimEnd('/') + "/oauth2/authorize").toHttpUrl()
        return base.newBuilder()
            .addQueryParameter("response_type", "code")
            .addQueryParameter("client_id", endpoint.clientId)
            .addQueryParameter("redirect_uri", redirectUri)
            .addQueryParameter("scope", ContributionsConfig.OAUTH_SCOPE)
            .addQueryParameter("state", state)
            .addQueryParameter("code_challenge", challenge)
            .addQueryParameter("code_challenge_method", "S256")
            .build()
            .toString()
    }

    fun parseCallback(urlString: String, expectedState: String): OsmAuthCallbackResult {
        // HttpUrl only parses http/https; swap the custom scheme temporarily.
        val normalized = if (urlString.startsWith("wayline://", ignoreCase = true)) {
            "https://" + urlString.removePrefix("wayline://").removePrefix("WAYLINE://")
        } else {
            urlString
        }
        val url = normalized.toHttpUrlOrNull()
            ?: return OsmAuthCallbackResult.Error("This sign-in link could not be read.")
        val error = url.queryParameter("error")
        if (!error.isNullOrBlank()) {
            return if (error == "access_denied") {
                OsmAuthCallbackResult.Cancelled
            } else {
                OsmAuthCallbackResult.Error("OpenStreetMap could not sign you in.")
            }
        }
        val code = url.queryParameter("code")
        val state = url.queryParameter("state")
        if (code.isNullOrBlank() || state.isNullOrBlank() || state != expectedState) {
            return OsmAuthCallbackResult.Error("This sign-in link has expired. Start again from Wayline.")
        }
        return OsmAuthCallbackResult.Code(code)
    }
}

enum class PlaceQuestionKind { STILL_OPEN, WHEELCHAIR, OPENING_HOURS }

data class PlaceQuestionChoice(
    val id: String,
    val label: String,
    val tagChanges: Map<String, String?> = emptyMap(),
    val comment: String? = null,
    val noteReport: String? = null,
    val onlyIfMissingKey: String? = null,
    val opensHoursEditor: Boolean = false,
)

data class PlaceQuestion(
    val kind: PlaceQuestionKind,
    val osmId: String,
    val prompt: String,
    val choices: List<PlaceQuestionChoice>,
)

/** One quiet place question at a time, mirroring src/contribute.ts pickQuestion. */
object PlaceQuestionPicker {
    private val nonBusinessKinds = setOf(
        "country", "region", "state", "province", "locality", "city", "town", "village", "hamlet",
        "suburb", "neighbourhood", "quarter", "macrohood", "aboriginal_lands",
        "station", "stop", "bus_stop", "bus_station", "tram_stop", "light_rail", "railway_station",
        "subway_entrance", "platform", "Coordinates", "address", "park", "playground", "river",
        "lake", "water", "forest", "wood", "meadow", "peak", "parking", "bus", "rail", "bridge",
    )

    private val accessLabels = mapOf(
        "yes" to "step-free entry",
        "limited" to "partly step-free entry",
        "no" to "no step-free entry",
    )

    fun isEditableBusiness(place: Place): Boolean {
        if (place.isDroppedPin || place.isTransitStop) return false
        val kind = place.kind.trim().lowercase(Locale.ROOT)
        if (kind.isEmpty() || kind in nonBusinessKinds) return false
        return true
    }

    fun isValidOsmId(raw: String?): Boolean {
        val value = raw?.trim() ?: return false
        return Regex("^(node|way|relation)/\\d+$").matches(value)
    }

    fun isStale(checkDate: String?, staleAfterDays: Int, todayIso: String = todayIso()): Boolean {
        val parsed = parseOsmDate(checkDate) ?: return false
        val today = runCatching { LocalDate.parse(todayIso) }.getOrNull() ?: return false
        val days = ChronoUnit.DAYS.between(parsed, today)
        return days > staleAfterDays
    }

    fun parseOsmDate(raw: String?): LocalDate? {
        val text = raw?.trim() ?: return null
        val full = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").matchEntire(text)
        if (full != null) {
            return runCatching {
                LocalDate.of(full.groupValues[1].toInt(), full.groupValues[2].toInt(), full.groupValues[3].toInt())
            }.getOrNull()
        }
        val month = Regex("^(\\d{4})-(\\d{2})$").matchEntire(text)
        if (month != null) {
            return runCatching {
                LocalDate.of(month.groupValues[1].toInt(), month.groupValues[2].toInt(), 1)
            }.getOrNull()
        }
        return null
    }

    fun todayIso(): String = LocalDate.now().format(DateTimeFormatter.ISO_LOCAL_DATE)

    fun formatNoteText(
        placeName: String?,
        osmId: String?,
        report: String,
        todayIso: String,
        osmWebsite: String,
    ): String {
        val trimmed = report.trim()
        val site = osmWebsite.trim().trimEnd('/')
        return if (!placeName.isNullOrBlank() && !osmId.isNullOrBlank()) {
            "$trimmed\n\nPlace: $placeName ($site/$osmId)\nSent from Wayline by a visitor on $todayIso."
        } else {
            "$trimmed\n\nSent from Wayline by a visitor on $todayIso."
        }
    }

    fun pick(
        place: Place,
        config: ContributionsConfig,
        handledOsmIds: Set<String>,
        todayIso: String = todayIso(),
    ): PlaceQuestion? {
        if (!config.enabled) return null
        val osmId = place.osmId?.takeIf { isValidOsmId(it) } ?: return null
        if (osmId in handledOsmIds) return null
        if (!isEditableBusiness(place)) return null

        if (isStale(place.checkDate, config.staleAfterDays, todayIso)) {
            return PlaceQuestion(
                kind = PlaceQuestionKind.STILL_OPEN,
                osmId = osmId,
                prompt = "Is ${place.name} still open?",
                choices = listOf(
                    PlaceQuestionChoice(
                        id = "yes",
                        label = "Yes",
                        tagChanges = mapOf("check_date" to todayIso),
                        comment = "Confirm ${place.name} is open",
                    ),
                    PlaceQuestionChoice(
                        id = "closed",
                        label = "No, it closed",
                        noteReport = "${place.name} has closed.",
                    ),
                ),
            )
        }

        if (place.wheelchair.isNullOrBlank()) {
            return PlaceQuestion(
                kind = PlaceQuestionKind.WHEELCHAIR,
                osmId = osmId,
                prompt = "Can you get into ${place.name} without steps?",
                choices = listOf("yes" to "Yes", "limited" to "Partly", "no" to "No").map { (value, label) ->
                    PlaceQuestionChoice(
                        id = value,
                        label = label,
                        tagChanges = mapOf("wheelchair" to value),
                        comment = "Add step-free access for ${place.name}",
                        noteReport = "Wheelchair access: ${accessLabels[value]}.",
                        onlyIfMissingKey = "wheelchair",
                    )
                },
            )
        }

        if (place.openingHours.isNullOrBlank()) {
            return PlaceQuestion(
                kind = PlaceQuestionKind.OPENING_HOURS,
                osmId = osmId,
                prompt = "Know when ${place.name} is open?",
                choices = listOf(
                    PlaceQuestionChoice(
                        id = "hours",
                        label = "Add hours",
                        opensHoursEditor = true,
                    ),
                ),
            )
        }

        return null
    }
}

/** Editable place details draft. `comment` always starts empty and is required before saving. */
data class PlaceEditDraft(
    val name: String = "",
    val altName: String = "",
    val openingHours: String = "",
    val phone: String = "",
    val website: String = "",
    val menuUrl: String = "",
    val wheelchair: String = "",
    val outdoorSeating: String = "",
    val internetAccess: String = "",
    val takeaway: String = "",
    val comment: String = "",
    val survey: Boolean = true,
)

object OsmEditRules {
    val servesFoodOrDrink = setOf(
        "restaurant", "cafe", "fast_food", "bar", "pub", "food_court", "ice_cream", "biergarten",
    )

    fun isFoodOrDrink(tags: Map<String, String>): Boolean = tags["amenity"] in servesFoodOrDrink

    fun draftFromTags(tags: Map<String, String>): PlaceEditDraft = PlaceEditDraft(
        name = tags["name"].orEmpty(),
        altName = tags["alt_name"].orEmpty(),
        openingHours = tags["opening_hours"].orEmpty(),
        phone = tags["contact:phone"] ?: tags["phone"].orEmpty(),
        website = tags["contact:website"] ?: tags["website"].orEmpty(),
        menuUrl = tags["website:menu"].orEmpty(),
        wheelchair = tags["wheelchair"].orEmpty(),
        outdoorSeating = tags["outdoor_seating"].orEmpty(),
        internetAccess = tags["internet_access"].orEmpty(),
        takeaway = tags["takeaway"].orEmpty(),
        comment = "",
        survey = true,
    )

    fun validateWebsiteUrl(raw: String, label: String = "website"): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (!trimmed.startsWith("http://", ignoreCase = true) && !trimmed.startsWith("https://", ignoreCase = true)) {
            return "Enter the full $label address, starting with https://"
        }
        return null
    }

    fun buildEditTagChanges(currentTags: Map<String, String>, draft: PlaceEditDraft): Map<String, String?> {
        val changes = linkedMapOf<String, String?>()
        fun applyText(key: String, value: String) {
            val trimmed = value.trim()
            val existing = currentTags[key]
            if (trimmed.isNotEmpty() || !existing.isNullOrEmpty()) {
                if (trimmed != (existing ?: "")) {
                    changes[key] = trimmed.ifEmpty { null }
                }
            }
        }
        fun applyOptionalChoice(key: String, value: String) {
            val trimmed = value.trim()
            if (trimmed.isNotEmpty() && trimmed != currentTags[key]) {
                changes[key] = trimmed
            }
        }
        applyText("name", draft.name)
        applyText("alt_name", draft.altName)
        applyText("opening_hours", draft.openingHours)
        val phoneKey = if (currentTags.containsKey("contact:phone")) "contact:phone" else "phone"
        applyText(phoneKey, draft.phone)
        val websiteKey = if (currentTags.containsKey("contact:website")) "contact:website" else "website"
        applyText(websiteKey, draft.website)
        if (isFoodOrDrink(currentTags) || currentTags.containsKey("website:menu")) {
            applyText("website:menu", draft.menuUrl)
        }
        applyOptionalChoice("wheelchair", draft.wheelchair)
        applyOptionalChoice("outdoor_seating", draft.outdoorSeating)
        applyOptionalChoice("internet_access", draft.internetAccess)
        applyOptionalChoice("takeaway", draft.takeaway)
        return changes
    }

    fun nameWarnings(name: String, categoryLabel: String): List<String> {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return emptyList()
        val warnings = mutableListOf<String>()
        val letters = trimmed.filter { it.isLetter() }
        if (letters.length >= 4 && letters.all { it.isUpperCase() }) {
            warnings += "This name is in all capitals. Use normal capitalisation unless the sign is an acronym."
        }
        if (trimmed.equals(categoryLabel.trim(), ignoreCase = true)) {
            warnings += "This looks like the kind of place rather than its name."
        }
        val lower = trimmed.lowercase(Locale.ROOT)
        if (lower.contains("http://") || lower.contains("https://") || lower.contains("www.")) {
            warnings += "Put web addresses in the Website field instead of the name."
        }
        return warnings
    }
}

/** Curated everyday POI categories for "Add a missing place". */
data class MissingPlaceCategory(
    val id: String,
    val label: String,
    val keywords: List<String>,
    val tags: Map<String, String>,
    val servesFoodOrDrink: Boolean = false,
    val namedPlace: Boolean = true,
) {
    companion object {
        val all: List<MissingPlaceCategory> = listOf(
            MissingPlaceCategory("cafe", "Café", listOf("coffee", "espresso", "tea", "matcha", "roaster"), mapOf("amenity" to "cafe"), servesFoodOrDrink = true),
            MissingPlaceCategory("restaurant", "Restaurant", listOf("food", "dining", "diner", "bistro", "eatery", "dinner", "lunch"), mapOf("amenity" to "restaurant"), servesFoodOrDrink = true),
            MissingPlaceCategory("fast_food", "Fast food", listOf("burger", "pizza", "tacos", "takeout", "quick"), mapOf("amenity" to "fast_food"), servesFoodOrDrink = true),
            MissingPlaceCategory("bakery", "Bakery", listOf("bread", "pastry", "cake", "croissant", "donut"), mapOf("shop" to "bakery")),
            MissingPlaceCategory("bar", "Bar", listOf("drinks", "cocktail", "lounge"), mapOf("amenity" to "bar"), servesFoodOrDrink = true),
            MissingPlaceCategory("pub", "Pub", listOf("beer", "tavern", "ale"), mapOf("amenity" to "pub"), servesFoodOrDrink = true),
            MissingPlaceCategory("ice_cream", "Ice cream shop", listOf("gelato", "dessert", "frozen yogurt"), mapOf("amenity" to "ice_cream"), servesFoodOrDrink = true),
            MissingPlaceCategory("supermarket", "Supermarket", listOf("grocery", "groceries", "market", "food store"), mapOf("shop" to "supermarket")),
            MissingPlaceCategory("convenience", "Convenience store", listOf("corner store", "snacks", "bodega"), mapOf("shop" to "convenience")),
            MissingPlaceCategory("pharmacy", "Pharmacy", listOf("drugstore", "medicine", "chemist", "prescriptions"), mapOf("amenity" to "pharmacy")),
            MissingPlaceCategory("dentist", "Dentist", listOf("teeth", "dental", "orthodontist"), mapOf("amenity" to "dentist")),
            MissingPlaceCategory("doctors", "Doctor's office", listOf("clinic", "medical", "physician", "health"), mapOf("amenity" to "doctors")),
            MissingPlaceCategory("hairdresser", "Hair salon", listOf("haircut", "barber", "stylist"), mapOf("shop" to "hairdresser")),
            MissingPlaceCategory("bank", "Bank", listOf("atm", "credit union", "finance"), mapOf("amenity" to "bank")),
            MissingPlaceCategory("atm", "ATM", listOf("cash", "bank machine"), mapOf("amenity" to "atm"), namedPlace = false),
            MissingPlaceCategory("library", "Library", listOf("books", "reading"), mapOf("amenity" to "library")),
            MissingPlaceCategory("bookshop", "Bookstore", listOf("books", "comics"), mapOf("shop" to "books")),
            MissingPlaceCategory("hardware", "Hardware store", listOf("tools", "diy", "paint"), mapOf("shop" to "hardware")),
            MissingPlaceCategory("clothes", "Clothing store", listOf("apparel", "fashion", "boutique"), mapOf("shop" to "clothes")),
            MissingPlaceCategory("bicycle_shop", "Bike shop", listOf("cycling", "bicycle", "repair"), mapOf("shop" to "bicycle")),
            MissingPlaceCategory("gym", "Gym / Fitness centre", listOf("workout", "exercise", "weights"), mapOf("leisure" to "fitness_centre")),
            MissingPlaceCategory("toilets", "Public restroom", listOf("toilet", "washroom", "bathroom", "wc"), mapOf("amenity" to "toilets"), namedPlace = false),
            MissingPlaceCategory("bench", "Bench", listOf("seat", "seating"), mapOf("amenity" to "bench"), namedPlace = false),
            MissingPlaceCategory("drinking_water", "Drinking fountain", listOf("water", "bottle refill"), mapOf("amenity" to "drinking_water"), namedPlace = false),
        )

        fun search(query: String): List<MissingPlaceCategory> {
            val q = query.trim().lowercase(Locale.ROOT)
            if (q.isEmpty()) return all
            return all.filter { cat ->
                cat.label.lowercase(Locale.ROOT).contains(q) ||
                    cat.id.contains(q) ||
                    cat.keywords.any { it.contains(q) }
            }
        }
    }
}

data class TagDifference(val key: String, val from: String? = null, val to: String? = null)

data class OsmMember(val type: String, val ref: Long, val role: String)

data class LoadedOsmElement(
    val type: String,
    val id: Long,
    val version: Int,
    val lat: Double? = null,
    val lon: Double? = null,
    val nodes: List<Long> = emptyList(),
    val members: List<OsmMember> = emptyList(),
    val tags: Map<String, String> = emptyMap(),
) {
    val osmId: String get() = "$type/$id"
}

data class NearbyOsmFeature(
    val osmId: String,
    val name: String,
    val point: LonLat,
    val tags: Map<String, String>,
    val distanceMeters: Double,
)

data class OsmUploadResult(
    val changesetId: Long,
    val changesetUrl: String,
    val createdFeature: String? = null,
    val featureUrl: String? = null,
)

data class OsmNoteResult(
    val noteId: Long? = null,
    val url: String? = null,
)

class OsmContributeException(val status: Int, message: String) : Exception(message)

/** Exact OSM v0.6 XML builders matching src/osm-api.ts. */
object OsmChangeBuilder {
    fun tagDifferences(current: Map<String, String>, changes: Map<String, String?>): List<TagDifference> {
        val diffs = mutableListOf<TagDifference>()
        for ((key, raw) in changes) {
            val value = raw?.trim()?.takeIf { it.isNotEmpty() }
            val from = if (current.containsKey(key)) current[key] else null
            if (value != from) {
                diffs += TagDifference(key = key, from = from, to = value)
            }
        }
        return diffs
    }

    fun xmlEscape(value: String): String = buildString(value.length) {
        for (ch in value) {
            when (ch) {
                '&' -> append("&amp;")
                '<' -> append("&lt;")
                '>' -> append("&gt;")
                '"' -> append("&quot;")
                '\'' -> append("&apos;")
                else -> append(ch)
            }
        }
    }

    fun formatCoordinate(value: Double): String = String.format(Locale.ROOT, "%.7f", value)

    fun changesetXml(comment: String, survey: Boolean, locale: String? = null): String {
        val tags = linkedMapOf(
            "created_by" to "Wayline",
            "comment" to comment.trim().take(255),
        )
        if (survey) tags["source"] = "survey"
        if (!locale.isNullOrBlank()) tags["locale"] = locale.trim().take(255)
        return buildString {
            append("<osm><changeset>")
            for ((k, v) in tags) {
                append("""<tag k="${xmlEscape(k)}" v="${xmlEscape(v)}"/>""")
            }
            append("</changeset></osm>")
        }
    }

    fun modifyElementXml(
        loaded: LoadedOsmElement,
        differences: List<TagDifference>,
        changesetId: Long,
    ): String {
        val updated = LinkedHashMap(loaded.tags)
        for (diff in differences) {
            if (diff.to == null) updated.remove(diff.key) else updated[diff.key] = diff.to
        }
        return buildString {
            append("""<osmChange version="0.6" generator="Wayline"><modify>""")
            append("""<${loaded.type} id="${loaded.id}" version="${loaded.version}" changeset="$changesetId"""")
            if (loaded.type == "node" && loaded.lat != null && loaded.lon != null) {
                append(""" lat="${formatCoordinate(loaded.lat)}" lon="${formatCoordinate(loaded.lon)}"""")
            }
            append(">")
            if (loaded.type == "way") {
                for (ref in loaded.nodes) {
                    append("""<nd ref="$ref"/>""")
                }
            } else if (loaded.type == "relation") {
                for (member in loaded.members) {
                    append("""<member type="${xmlEscape(member.type)}" ref="${member.ref}" role="${xmlEscape(member.role)}"/>""")
                }
            }
            for ((k, v) in updated) {
                val trimmed = v.trim()
                if (k.isEmpty() || trimmed.isEmpty()) continue
                append("""<tag k="${xmlEscape(k)}" v="${xmlEscape(trimmed.take(255))}"/>""")
            }
            append("</${loaded.type}></modify></osmChange>")
        }
    }

    fun newNodeXml(point: LonLat, tags: Map<String, String>, changesetId: Long): String = buildString {
        append("""<osmChange version="0.6" generator="Wayline"><create>""")
        append("""<node id="-1" lat="${formatCoordinate(point.lat)}" lon="${formatCoordinate(point.lon)}" changeset="$changesetId">""")
        for ((k, v) in tags) {
            val trimmed = v.trim()
            if (k.isEmpty() || trimmed.isEmpty()) continue
            append("""<tag k="${xmlEscape(k)}" v="${xmlEscape(trimmed.take(255))}"/>""")
        }
        append("</node></create></osmChange>")
    }

    fun parseCreatedNodeId(diffXml: String): String? {
        val match = Regex("""<node[^>]*\bold_id="-1"[^>]*\bnew_id="(\d+)"|<node[^>]*\bnew_id="(\d+)"[^>]*\bold_id="-1"""").find(diffXml)
            ?: return null
        val id = match.groupValues[1].ifEmpty { match.groupValues[2] }
        return if (id.isNotEmpty()) "node/$id" else null
    }
}

/** HTTP client for OpenStreetMap OAuth 2.0, Notes, and v0.6 edits. */
class OsmContributeClient(
    private val client: OkHttpClient,
    private val userAgent: String,
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val xmlMediaType = "text/xml; charset=utf-8".toMediaType()
    private val conflictMessage = "Someone changed this place on OpenStreetMap a moment ago. Open it again to see the new details."

    suspend fun exchangeCode(
        endpoint: OsmEndpoint,
        code: String,
        verifier: String,
        redirectUri: String = ContributionsConfig.MOBILE_REDIRECT_URI,
    ): OsmSession = withContext(Dispatchers.IO) {
        val tokenBody = FormBody.Builder()
            .add("grant_type", "authorization_code")
            .add("code", code)
            .add("redirect_uri", redirectUri)
            .add("client_id", endpoint.clientId)
            .add("code_verifier", verifier)
            .build()
        val tokenRequest = Request.Builder()
            .url(endpoint.website.trimEnd('/') + "/oauth2/token")
            .header("User-Agent", userAgent)
            .header("Accept", "application/json")
            .post(tokenBody)
            .build()
        val tokenText = execute(tokenRequest, "The sign-in could not be completed.")
        val tokenObj = json.parseToJsonElement(tokenText).jsonObject
        val token = tokenObj["access_token"]?.jsonPrimitive?.contentOrNull
            ?: throw OsmContributeException(500, "The sign-in could not be completed.")

        val userRequest = Request.Builder()
            .url(endpoint.api.trimEnd('/') + "/api/0.6/user/details.json")
            .header("User-Agent", userAgent)
            .header("Accept", "application/json")
            .header("Authorization", "Bearer $token")
            .get()
            .build()
        val userText = execute(userRequest, "Your OpenStreetMap account details are unavailable.")
        val userObj = json.parseToJsonElement(userText).jsonObject["user"]?.jsonObject
            ?: throw OsmContributeException(500, "Your OpenStreetMap account details are unavailable.")
        val userId = userObj["id"]?.jsonPrimitive?.longOrNull
            ?: throw OsmContributeException(500, "Your OpenStreetMap account details are unavailable.")
        val userName = userObj["display_name"]?.jsonPrimitive?.contentOrNull ?: "OpenStreetMap user"
        OsmSession(token = token, userId = userId, userName = userName, server = endpoint.api.trimEnd('/'))
    }

    suspend fun revokeToken(endpoint: OsmEndpoint, token: String) = withContext(Dispatchers.IO) {
        val body = FormBody.Builder()
            .add("token", token)
            .add("client_id", endpoint.clientId)
            .build()
        val request = Request.Builder()
            .url(endpoint.website.trimEnd('/') + "/oauth2/revoke")
            .header("User-Agent", userAgent)
            .post(body)
            .build()
        runCatching { client.newCall(request).execute().close() }
        Unit
    }

    suspend fun loadElement(endpoint: OsmEndpoint, osmId: String): LoadedOsmElement = withContext(Dispatchers.IO) {
        val parts = osmId.trim().split('/')
        if (parts.size != 2 || parts[0] !in setOf("node", "way", "relation") || parts[1].toLongOrNull() == null) {
            throw OsmContributeException(400, "This place is not linked to OpenStreetMap.")
        }
        val request = Request.Builder()
            .url("${endpoint.api.trimEnd('/')}/api/0.6/${parts[0]}/${parts[1]}.json")
            .header("User-Agent", userAgent)
            .header("Accept", "application/json")
            .get()
            .build()
        val body = try {
            execute(request, "Could not load this place from OpenStreetMap.")
        } catch (err: OsmContributeException) {
            if (err.status == 410) throw OsmContributeException(410, "This place was removed from OpenStreetMap.")
            throw err
        }
        val elements = json.parseToJsonElement(body).jsonObject["elements"]?.jsonArray
            ?: throw OsmContributeException(404, "This place was removed from OpenStreetMap.")
        val el = elements.firstOrNull()?.jsonObject
            ?: throw OsmContributeException(404, "This place was removed from OpenStreetMap.")
        parseElement(el)
    }

    suspend fun saveTags(
        endpoint: OsmEndpoint,
        token: String,
        loaded: LoadedOsmElement,
        changes: Map<String, String?>,
        comment: String,
        survey: Boolean,
        locale: String? = null,
    ): OsmUploadResult? = withContext(Dispatchers.IO) {
        val diffs = OsmChangeBuilder.tagDifferences(loaded.tags, changes)
        if (diffs.isEmpty()) return@withContext null
        uploadChange(endpoint, token, comment, survey, locale) { changesetId ->
            OsmChangeBuilder.modifyElementXml(loaded, diffs, changesetId)
        }
    }

    suspend fun createPlace(
        endpoint: OsmEndpoint,
        token: String,
        point: LonLat,
        tags: Map<String, String>,
        comment: String,
        survey: Boolean,
        locale: String? = null,
    ): OsmUploadResult = withContext(Dispatchers.IO) {
        uploadChange(endpoint, token, comment, survey, locale) { changesetId ->
            OsmChangeBuilder.newNodeXml(point, tags, changesetId)
        }
    }

    suspend fun createNote(
        endpoint: OsmEndpoint,
        token: String?,
        point: LonLat,
        text: String,
    ): OsmNoteResult = withContext(Dispatchers.IO) {
        val body = FormBody.Builder()
            .add("lat", OsmChangeBuilder.formatCoordinate(point.lat))
            .add("lon", OsmChangeBuilder.formatCoordinate(point.lon))
            .add("text", text)
            .build()
        val builder = Request.Builder()
            .url(endpoint.api.trimEnd('/') + "/api/0.6/notes.json")
            .header("User-Agent", userAgent)
            .header("Accept", "application/json")
            .post(body)
        if (!token.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $token")
        }
        val responseText = execute(builder.build(), "Could not send note to OpenStreetMap.")
        val id = runCatching {
            json.parseToJsonElement(responseText).jsonObject["properties"]?.jsonObject?.get("id")?.jsonPrimitive?.longOrNull
        }.getOrNull()
        OsmNoteResult(noteId = id, url = id?.let { "${endpoint.website.trimEnd('/')}/note/$it" })
    }

    suspend fun featuresNear(
        endpoint: OsmEndpoint,
        point: LonLat,
        metres: Double = 60.0,
    ): List<NearbyOsmFeature> = withContext(Dispatchers.IO) {
        val dLat = metres / 111_320.0
        val dLon = dLat / max(0.2, cos(point.lat * PI / 180.0))
        val bbox = listOf(point.lon - dLon, point.lat - dLat, point.lon + dLon, point.lat + dLat)
            .joinToString(",") { OsmChangeBuilder.formatCoordinate(it) }
        val request = Request.Builder()
            .url("${endpoint.api.trimEnd('/')}/api/0.6/map.json?bbox=$bbox")
            .header("User-Agent", userAgent)
            .header("Accept", "application/json")
            .get()
            .build()
        val text = execute(request, "Could not check nearby places on OpenStreetMap.")
        val elements = json.parseToJsonElement(text).jsonObject["elements"]?.jsonArray ?: return@withContext emptyList()
        val nodes = mutableMapOf<Long, LonLat>()
        for (raw in elements) {
            val obj = raw.jsonObject
            if (obj["type"]?.jsonPrimitive?.contentOrNull == "node") {
                val id = obj["id"]?.jsonPrimitive?.longOrNull ?: continue
                val lat = obj["lat"]?.jsonPrimitive?.doubleOrNull ?: continue
                val lon = obj["lon"]?.jsonPrimitive?.doubleOrNull ?: continue
                nodes[id] = LonLat(lon, lat)
            }
        }
        val found = mutableListOf<NearbyOsmFeature>()
        for (raw in elements) {
            val obj = raw.jsonObject
            val type = obj["type"]?.jsonPrimitive?.contentOrNull ?: continue
            if (type == "relation") continue
            val tagsObj = obj["tags"] as? JsonObject ?: continue
            val tags = tagsObj.entries.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.contentOrNull?.let { k to it } }.toMap()
            val name = tags["name"]?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            val id = obj["id"]?.jsonPrimitive?.longOrNull ?: continue
            val featurePoint = if (type == "node") {
                nodes[id]
            } else {
                val refs = (obj["nodes"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.longOrNull } ?: emptyList()
                val corners = refs.mapNotNull { nodes[it] }
                if (corners.isEmpty()) null else LonLat(corners.map { it.lon }.average(), corners.map { it.lat }.average())
            } ?: continue
            val dist = approximateMeters(point, featurePoint)
            if (dist <= metres) {
                found += NearbyOsmFeature(osmId = "$type/$id", name = name, point = featurePoint, tags = tags, distanceMeters = dist)
            }
        }
        found.sortedBy { it.distanceMeters }
    }

    private fun uploadChange(
        endpoint: OsmEndpoint,
        token: String,
        comment: String,
        survey: Boolean,
        locale: String?,
        buildXml: (Long) -> String,
    ): OsmUploadResult {
        val createReq = Request.Builder()
            .url(endpoint.api.trimEnd('/') + "/api/0.6/changeset/create")
            .header("User-Agent", userAgent)
            .header("Authorization", "Bearer $token")
            .put(OsmChangeBuilder.changesetXml(comment, survey, locale).toRequestBody(xmlMediaType))
            .build()
        val id = execute(createReq, "OpenStreetMap did not open a changeset.").trim().toLongOrNull()
            ?: throw OsmContributeException(500, "OpenStreetMap did not open a changeset.")
        try {
            val uploadReq = Request.Builder()
                .url("${endpoint.api.trimEnd('/')}/api/0.6/changeset/$id/upload")
                .header("User-Agent", userAgent)
                .header("Authorization", "Bearer $token")
                .post(buildXml(id).toRequestBody(xmlMediaType))
                .build()
            val diff = try {
                execute(uploadReq, "OpenStreetMap did not accept the change.")
            } catch (err: OsmContributeException) {
                if (err.status == 409) throw OsmContributeException(409, conflictMessage)
                throw err
            }
            val created = OsmChangeBuilder.parseCreatedNodeId(diff)
            val site = endpoint.website.trimEnd('/')
            return OsmUploadResult(
                changesetId = id,
                changesetUrl = "$site/changeset/$id",
                createdFeature = created,
                featureUrl = created?.let { "$site/$it" },
            )
        } finally {
            val closeReq = Request.Builder()
                .url("${endpoint.api.trimEnd('/')}/api/0.6/changeset/$id/close")
                .header("User-Agent", userAgent)
                .header("Authorization", "Bearer $token")
                .put(ByteArray(0).toRequestBody(null))
                .build()
            runCatching { client.newCall(closeReq).execute().close() }
        }
    }

    private fun parseElement(obj: JsonObject): LoadedOsmElement {
        val type = obj["type"]?.jsonPrimitive?.contentOrNull ?: "node"
        val id = obj["id"]?.jsonPrimitive?.longOrNull ?: 0L
        val version = obj["version"]?.jsonPrimitive?.intOrNull ?: 1
        val lat = obj["lat"]?.jsonPrimitive?.doubleOrNull
        val lon = obj["lon"]?.jsonPrimitive?.doubleOrNull
        val nodes = (obj["nodes"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.longOrNull }.orEmpty()
        val members = (obj["members"] as? JsonArray)?.mapNotNull { item ->
            val m = item.jsonObject
            val mType = m["type"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val ref = m["ref"]?.jsonPrimitive?.longOrNull ?: return@mapNotNull null
            val role = m["role"]?.jsonPrimitive?.contentOrNull.orEmpty()
            OsmMember(mType, ref, role)
        }.orEmpty()
        val tags = (obj["tags"] as? JsonObject)?.entries?.mapNotNull { (k, v) ->
            (v as? JsonPrimitive)?.contentOrNull?.let { k to it }
        }?.toMap().orEmpty()
        return LoadedOsmElement(type, id, version, lat, lon, nodes, members, tags)
    }

    private fun execute(request: Request, fallbackMessage: String): String {
        return try {
            client.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    val friendly = when (response.code) {
                        401, 403 -> "OpenStreetMap needs you to sign in again."
                        429 -> "OpenStreetMap is limiting requests right now. Try again in a few minutes."
                        in 500..599 -> "OpenStreetMap is unavailable right now. Try again later."
                        else -> text.take(240).ifBlank { fallbackMessage }
                    }
                    throw OsmContributeException(response.code, friendly)
                }
                text
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (err: OsmContributeException) {
            throw err
        } catch (err: IOException) {
            throw OsmContributeException(0, "OpenStreetMap could not be reached. Check your connection.")
        }
    }
}
