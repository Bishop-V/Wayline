package io.github.bishop_v.wayline.core

import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.time.Instant
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal const val NO_ROUTE = "No route found between these points."

/** A message that can be shown to the person as it is. */
class WaylineException(message: String, cause: Throwable? = null) : Exception(message, cause)

@Serializable
internal data class GeocodeArea(val name: String = "")

@Serializable
internal data class GeocodeMatch(
    val id: String = "",
    val name: String = "",
    val lat: Double = Double.NaN,
    val lon: Double = Double.NaN,
    val type: String = "",
    val category: String? = null,
    val areas: List<GeocodeArea> = emptyList(),
    val street: String? = null,
    val houseNumber: String? = null,
    val modes: List<String> = emptyList(),
)

@Serializable
internal data class OfflineAssets(val files: List<String> = emptyList())

@Serializable
internal data class PlaceSummaryDto(
    val id: String = "",
    val name: String = "",
    val kind: String = "",
    val lat: Double = Double.NaN,
    val lon: Double = Double.NaN,
    val area: String? = null,
    val address: String? = null,
)

@Serializable
internal data class PlacesInAreaResponse(
    val places: List<PlaceSummaryDto> = emptyList(),
)

@Serializable
internal data class SearchResultDto(
    val id: String = "",
    val type: String = "place",
    val name: String = "",
    val kind: String? = null,
    val lat: Double = Double.NaN,
    val lon: Double = Double.NaN,
    val areas: List<String> = emptyList(),
    val found_in: String = "local",
)

@Serializable
internal data class SearchResultsResponse(
    val results: List<SearchResultDto> = emptyList(),
)

/**
 * Talks to a Wayline server: the same endpoints the web app uses, relative to the site's address
 * (for example https://example.org/wayline/). See config/Caddyfile in the repository.
 */
/** The server no longer knows this device's sign-in, so the app forgets it. */
class SignedOutException : Exception("You're signed out.")

/** A device's sign-in: the token it sends, and which account it is. */
data class DeviceSignIn(val token: String, val accountId: Long, val username: String?)

@Serializable
internal data class AccountDto(val id: Long = 0, val username: String? = null)

@Serializable
internal data class AccountStateDto(
    val account: AccountDto? = null,
    @kotlinx.serialization.SerialName("device_token") val deviceToken: String? = null,
)

@Serializable
internal data class SyncKeyDto(val key: String = "")

@Serializable
internal data class SyncChangeInput(val item: String, val data: String?)

@Serializable
internal data class SyncChangesRequest(val changes: List<SyncChangeInput>)

class WaylineApi(
    serverBase: String,
    private val client: OkHttpClient = OkHttpClient(),
    private val userAgent: String = "Wayline-Android (+https://github.com/Bishop-V/Wayline)",
) {
    val base: HttpUrl = (if (serverBase.endsWith("/")) serverBase else "$serverBase/").toHttpUrl()
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    private fun url(path: String, params: Map<String, String> = emptyMap()): HttpUrl =
        base.resolve(path)!!.newBuilder().apply { params.forEach { (key, value) -> addQueryParameter(key, value) } }.build()

    private suspend fun getText(url: HttpUrl, unavailable: String): String {
        val request = Request.Builder().url(url)
            .header("Accept", "application/json")
            .header("User-Agent", userAgent)
            .header("Cache-Control", "no-store")
            .build()
        val response = try {
            client.newCall(request).await()
        } catch (error: IOException) {
            throw WaylineException(unavailable, error)
        }
        return response.use {
            when {
                it.code == 400 -> throw WaylineException("The server couldn't use these places.")
                it.code == 429 -> throw WaylineException("The server is busy. Try again in a moment.")
                !it.isSuccessful -> throw WaylineException(unavailable)
                it.header("Content-Type")?.contains("json") != true -> throw WaylineException(unavailable)
                else -> it.body?.string() ?: throw WaylineException(unavailable)
            }
        }
    }

    private suspend inline fun <reified T> get(path: String, params: Map<String, String>, unavailable: String): T {
        val text = getText(url(path, params), unavailable)
        return try {
            json.decodeFromString<T>(text)
        } catch (error: IllegalArgumentException) {
            throw WaylineException(unavailable, error)
        }
    }

    /** Searches addresses, places and stops near a point, as the web app's search box does. */
    suspend fun geocode(text: String, near: LonLat): List<Place> {
        val matches = get<List<GeocodeMatch>>(
            "api/v1/geocode",
            mapOf("text" to text, "place" to near.toLatLonParam(), "language" to "en", "numResults" to "10"),
            "Search is unavailable right now.",
        )
        return matches.filter { it.name.isNotBlank() && it.lat.isFinite() && it.lon.isFinite() }.map { it.toPlace() }
    }

    /**
     * Live suggestions while typing via `api/wayline/v1/search/suggest` (server-ranked, index-only).
     * Falls back to `api/v1/geocode` when the v1 search module is not enabled.
     */
    suspend fun suggest(query: String, near: LonLat?, limit: Int = 5): List<Place> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()
        val params = buildMap {
            put("q", trimmed)
            put("limit", limit.coerceIn(1, 10).toString())
            if (near != null) {
                put("lat", String.format(java.util.Locale.ROOT, "%.4f", near.lat))
                put("lon", String.format(java.util.Locale.ROOT, "%.4f", near.lon))
            }
        }
        return try {
            val response = get<SearchResultsResponse>(
                "api/wayline/v1/search/suggest",
                params,
                "Search is unavailable right now.",
            )
            response.results.mapNotNull { it.toPlace() }
        } catch (error: WaylineException) {
            if (near != null) geocode(trimmed, near).take(limit.coerceIn(1, 10)) else throw error
        }
    }

    /**
     * Full search via `api/wayline/v1/search` (server-ranked, worldwide fallback handled server-side).
     * Falls back to `api/v1/geocode` when the v1 search module is not enabled.
     */
    suspend fun search(query: String, near: LonLat?, category: String? = null, limit: Int = 20): List<Place> {
        val trimmed = query.trim()
        if (trimmed.isEmpty() && category.isNullOrBlank()) return emptyList()
        val params = buildMap {
            if (trimmed.isNotEmpty()) put("q", trimmed)
            if (!category.isNullOrBlank()) put("category", category)
            put("limit", limit.coerceIn(1, 20).toString())
            if (near != null) {
                put("lat", String.format(java.util.Locale.ROOT, "%.4f", near.lat))
                put("lon", String.format(java.util.Locale.ROOT, "%.4f", near.lon))
            }
        }
        return try {
            val response = get<SearchResultsResponse>(
                "api/wayline/v1/search",
                params,
                "Search is unavailable right now.",
            )
            response.results.mapNotNull { it.toPlace() }
        } catch (error: WaylineException) {
            val fallbackQuery = trimmed.ifEmpty { category.orEmpty() }
            if (near != null && fallbackQuery.isNotEmpty()) geocode(fallbackQuery, near) else throw error
        }
    }

    /** The street address at a point, when one is within 80 metres. */
    suspend fun nearbyAddress(point: LonLat): String? {
        val matches = get<List<GeocodeMatch>>(
            "api/v1/reverse-geocode",
            mapOf("place" to point.toLatLonParam(), "type" to "ADDRESS", "numResults" to "1"),
            "Address lookup is unavailable right now.",
        )
        val match = matches.firstOrNull() ?: return null
        val street = match.street ?: return null
        val number = match.houseNumber ?: return null
        return if (approximateMeters(point, LonLat(match.lon, match.lat)) <= 80) "$number $street" else null
    }

    /**
     * Notable places near [near] from open data. Tries `api/wayline/v1/places` first and falls back to
     * `api/v1/reverse-geocode` when the server does not serve v1 places yet.
     */
    suspend fun nearbyPlaces(near: LonLat, limit: Int = 10): List<Place> {
        val clampedLimit = limit.coerceIn(1, 50)
        val deltaLat = 0.015
        val cosLat = kotlin.math.max(0.2, kotlin.math.cos(near.lat * kotlin.math.PI / 180.0))
        val deltaLon = 0.015 / cosLat
        val bbox = String.format(
            java.util.Locale.ROOT,
            "%.5f,%.5f,%.5f,%.5f",
            near.lon - deltaLon,
            near.lat - deltaLat,
            near.lon + deltaLon,
            near.lat + deltaLat,
        )
        val unavailable = "Nearby places are unavailable right now."
        val rawPlaces = try {
            val response = get<PlacesInAreaResponse>(
                "api/wayline/v1/places",
                mapOf("bbox" to bbox, "limit" to clampedLimit.toString()),
                unavailable,
            )
            response.places
                .filter { it.name.isNotBlank() && it.lat.isFinite() && it.lon.isFinite() }
                .map { dto ->
                    Place(
                        id = dto.id.ifBlank { "nearby:${dto.name}:${dto.lon}:${dto.lat}" },
                        name = dto.name,
                        point = LonLat(dto.lon, dto.lat),
                        kind = dto.kind.ifBlank { "place" },
                        area = dto.area?.takeIf { it.isNotBlank() },
                        address = dto.address?.takeIf { it.isNotBlank() && it != dto.name },
                    )
                }
        } catch (error: WaylineException) {
            val matches = get<List<GeocodeMatch>>(
                "api/v1/reverse-geocode",
                mapOf("place" to near.toLatLonParam()),
                unavailable,
            )
            matches
                .filter { it.name.isNotBlank() && it.lat.isFinite() && it.lon.isFinite() }
                .map { it.toPlace() }
        }
        val seen = HashSet<String>()
        return rawPlaces.filter { seen.add(it.name.trim().lowercase(java.util.Locale.ROOT)) }.take(clampedLimit)
    }

    /** Up to six ways to make the trip. Transit uses timetables; the other modes are street routes. */
    suspend fun plan(from: LonLat, to: LonLat, mode: TravelMode, departAt: Instant? = null): List<Journey> =
        plan(from, to, mode, departAt?.let { TripTiming.DepartAt(it) } ?: TripTiming.Now)

    /** Up to six ways to make the trip, leaving or arriving at a time, step-free if asked. */
    suspend fun plan(from: LonLat, to: LonLat, mode: TravelMode, timing: TripTiming, options: TripOptions = TripOptions()): List<Journey> {
        if (mode == TravelMode.TRANSIT) return planTransit(from, to, timing, options)
        val params = buildMap {
            put("fromPlace", from.toLatLonParam())
            put("toPlace", to.toLatLonParam())
            put("transitModes", "")
            put("directModes", mode.motisMode)
            put("maxDirectTime", "14400")
            if (options.wheelchair && mode != TravelMode.CAR && mode != TravelMode.BIKE) put("pedestrianProfile", "WHEELCHAIR")
            when (timing) {
                TripTiming.Now -> Unit
                is TripTiming.DepartAt -> {
                    put("time", timing.time.toString())
                    put("arriveBy", "false")
                }
                is TripTiming.ArriveBy -> {
                    put("time", timing.time.toString())
                    put("arriveBy", "true")
                }
            }
        }
        return get<PlanResponse>("api/v6/plan", params, "Directions are unavailable right now.").direct.take(6)
    }

    /** Up to six transit trips from the server, in the order its planner suggests. */
    private suspend fun planTransit(from: LonLat, to: LonLat, timing: TripTiming, options: TripOptions): List<Journey> {
        val unavailable = "Transit directions are unavailable right now."
        val body = buildJsonObject {
            put("from", buildJsonArray { add(JsonPrimitive(from.lon)); add(JsonPrimitive(from.lat)) })
            put("to", buildJsonArray { add(JsonPrimitive(to.lon)); add(JsonPrimitive(to.lat)) })
            when (timing) {
                TripTiming.Now -> Unit
                is TripTiming.DepartAt -> put("timing", buildJsonObject { put("kind", "depart"); put("time", timing.time.toString()) })
                is TripTiming.ArriveBy -> put("timing", buildJsonObject { put("kind", "arrive"); put("time", timing.time.toString()) })
            }
            if (options.wheelchair) put("preference", "accessible")
        }.toString()
        val (status, text) = postJson(url("api/wayline/v1/trips"), body, unavailable)
        if (status == 429) {
            // Says which limit was reached, such as Transitous's daily one.
            val reason = runCatching { json.decodeFromString<ProblemDto>(text).detail }.getOrNull()
            throw WaylineException(reason ?: "The server is busy. Try again in a moment.")
        }
        if (status == 400) throw WaylineException("The server couldn't use these places.")
        if (status !in 200..299) throw WaylineException(unavailable)
        return runCatching { json.decodeFromString<TripsResponse>(text).toJourneys() }.getOrNull() ?: throw WaylineException(unavailable)
    }

    /**
     * Routes for the directions screen: up to three street routes through every stop, or up to six transit trips,
     * as the web app plans them (src/motis.ts and src/valhalla.ts).
     */
    suspend fun planTrip(
        stops: List<TripStop>,
        mode: TravelMode,
        timing: TripTiming = TripTiming.Now,
        options: TripOptions = TripOptions(),
    ): List<Journey> {
        if (stops.size < 2) return emptyList()
        for (index in 1 until stops.size) {
            if (stops[index - 1].point == stops[index].point) throw WaylineException("Choose different places for consecutive stops.")
        }
        if (mode == TravelMode.TRANSIT) {
            if (stops.size != 2) throw WaylineException("Choose walking, biking, or driving for more than one stop.")
            return plan(stops[0].point, stops[1].point, mode, timing, options)
        }
        return try {
            navigationRoutes(stops.map { it.point }, mode, options = options, alternatives = true)
                .take(3).map { routeToJourney(it, stops, mode, timing) }
        } catch (error: WaylineException) {
            if (error.message == NO_ROUTE) throw error
            // The street router isn't available here: plan each part with the timetable planner instead.
            val segments = ArrayList<Journey>()
            for (index in 1 until stops.size) {
                val found = plan(stops[index - 1].point, stops[index].point, mode, timing, options)
                if (stops.size == 2) return found
                segments.add(found.firstOrNull() ?: throw WaylineException(NO_ROUTE))
            }
            listOfNotNull(joinSegments(segments, timing))
        }
    }

    private suspend fun postJson(url: HttpUrl, body: String, unavailable: String): Pair<Int, String> {
        val request = Request.Builder().url(url)
            .post(body.toRequestBody("application/json".toMediaType()))
            .header("Accept", "application/json")
            .header("User-Agent", userAgent)
            .header("Cache-Control", "no-store")
            .build()
        val response = try {
            client.newCall(request).await()
        } catch (error: IOException) {
            throw WaylineException(unavailable, error)
        }
        return response.use { it.code to (it.body?.string() ?: "") }
    }

    private suspend fun account(
        method: String,
        path: String,
        token: String?,
        body: String? = null,
        params: Map<String, String> = emptyMap(),
    ): Pair<Int, String> {
        val builder = Request.Builder().url(url(path, params))
            .header("Accept", "application/json")
            .header("User-Agent", userAgent)
            .header("Cache-Control", "no-store")
        token?.let { builder.header("Authorization", "Bearer $it") }
        builder.method(method, body?.toRequestBody("application/json".toMediaType()))
        val response = try {
            client.newCall(builder.build()).await()
        } catch (error: IOException) {
            throw WaylineException("Can't reach the server. Check your connection.", error)
        }
        return response.use { it.code to (it.body?.string() ?: "") }
    }

    private fun accountFailure(code: Int): Nothing = when (code) {
        401 -> throw SignedOutException()
        404 -> throw WaylineException("This server doesn't have accounts.")
        429 -> throw WaylineException("Too many tries. Wait a moment and try again.")
        else -> throw WaylineException("The server couldn't do that just now. Try again later.")
    }

    /** Signs in with a username and password, for a token this device keeps. */
    suspend fun signIn(username: String, password: String, deviceName: String): DeviceSignIn {
        val body = buildJsonObject {
            put("username", username)
            put("password", password)
            put("device_name", deviceName)
        }.toString()
        val (code, text) = account("POST", "api/wayline/v1/account/sessions", null, body)
        if (code == 401) throw WaylineException("That username and password don't match.")
        if (code !in 200..299) accountFailure(code)
        val state = runCatching { json.decodeFromString<AccountStateDto>(text) }.getOrNull()
        val token = state?.deviceToken ?: throw WaylineException("This server can't sign in apps yet.")
        val signedIn = state.account ?: throw WaylineException("The server couldn't do that just now. Try again later.")
        return DeviceSignIn(token, signedIn.id, signedIn.username)
    }

    /** Ends this device's sign-in on the server. */
    suspend fun signOut(token: String) {
        account("DELETE", "api/wayline/v1/account/sessions/current", token)
    }

    /** The account's sync key, or null while private sync is on and only the person's own devices hold it. */
    suspend fun syncKey(token: String): String? {
        val (code, text) = account("GET", "api/wayline/v1/account/sync-key", token)
        if (code == 409) return null
        if (code !in 200..299) accountFailure(code)
        return runCatching { json.decodeFromString<SyncKeyDto>(text).key }.getOrNull()
            ?: throw WaylineException("The server couldn't do that just now. Try again later.")
    }

    /** The server's change log for the signed-in account's synced lists. */
    fun listSyncServer(token: String): ListSyncServer = object : ListSyncServer {
        override suspend fun changes(since: Long): SyncChanges {
            val (code, text) = account("GET", "api/wayline/v1/sync/changes", token, params = mapOf("since" to since.toString()))
            if (code !in 200..299) accountFailure(code)
            return json.decodeFromString(text)
        }

        override suspend fun send(since: Long, changes: List<SyncChange>): SyncChanges {
            val body = json.encodeToString(SyncChangesRequest.serializer(), SyncChangesRequest(changes.map { SyncChangeInput(it.item, it.data) }))
            val (code, text) = account("POST", "api/wayline/v1/sync/changes", token, body, mapOf("since" to since.toString()))
            if (code !in 200..299) accountFailure(code)
            return json.decodeFromString(text)
        }
    }

    /**
     * Turn-by-turn street routes in the OSRM shape that Ferrostar and [WaylineNavigationEngine] read.
     * Calls `api/wayline/v1/routes/navigation` first and falls back to `api/valhalla/route` when the
     * server's routing module is not enabled.
     */
    suspend fun navigationRoutes(
        from: LonLat,
        to: LonLat,
        mode: TravelMode,
        heading: Double? = null,
        units: String = "metric",
        language: String = "en",
    ): List<OsrmRoute> = navigationRoutes(listOf(from, to), mode, heading, units = units, language = language)

    /** Street routes through every stop in order, with alternatives when asked for and there are just two stops. */
    suspend fun navigationRoutes(
        stops: List<LonLat>,
        mode: TravelMode,
        heading: Double? = null,
        options: TripOptions = TripOptions(),
        alternatives: Boolean = false,
        units: String = "metric",
        language: String = "en",
    ): List<OsrmRoute> {
        val (serverMode, costing) = when (mode) {
            TravelMode.CAR -> "drive" to "auto"
            TravelMode.BIKE -> "bike" to "bicycle"
            TravelMode.WALK -> "walk" to "pedestrian"
            TravelMode.TRANSIT -> throw WaylineException("Turn-by-turn guidance is available for driving, cycling, and walking.")
        }
        val unavailable = "Turn-by-turn routing is unavailable right now."
        val normalizedHeading = heading?.takeIf { it.isFinite() }?.let { ((Math.round(it).toInt() % 360) + 360) % 360 }
        val avoid = if (mode == TravelMode.CAR) RouteAvoid.entries.filter { it in options.avoid } else emptyList()
        val accessible = mode == TravelMode.WALK && options.wheelchair
        val withAlternatives = alternatives && stops.size == 2
        val serverBody = buildJsonObject {
            put("mode", serverMode)
            put("stops", buildJsonArray { stops.forEach { add(buildJsonArray { add(JsonPrimitive(it.lon)); add(JsonPrimitive(it.lat)) }) } })
            put("units", units)
            put("language", language)
            if (normalizedHeading != null) put("heading", normalizedHeading)
            if (avoid.isNotEmpty()) put("avoid", buildJsonArray { avoid.forEach { add(JsonPrimitive(it.id)) } })
            if (accessible) put("preference", "accessible")
            if (withAlternatives) put("alternatives", true)
        }.toString()
        val (status, text) = postJson(url("api/wayline/v1/routes/navigation"), serverBody, unavailable)
        if (status in 200..299) {
            val decoded = runCatching { json.decodeFromString<OsrmRoutesResponse>(text) }.getOrNull()
                ?: throw WaylineException(unavailable)
            return decoded.routes.ifEmpty { throw WaylineException(NO_ROUTE) }
        }
        if (status == 429) throw WaylineException("The server is busy. Try again in a moment.")
        if (status == 422) throw WaylineException(NO_ROUTE)
        if (status != 404 && status != 501) throw WaylineException(unavailable)

        // Fall back to the legacy Valhalla proxy when the routing module isn't running.
        val valhallaUnits = if (units == "imperial") "miles" else "kilometers"
        val valhallaBody = buildJsonObject {
            put(
                "locations",
                buildJsonArray {
                    stops.forEachIndexed { index, stop ->
                        add(
                            buildJsonObject {
                                put("lat", stop.lat)
                                put("lon", stop.lon)
                                put("type", "break")
                                if (index == 0 && normalizedHeading != null) {
                                    put("heading", normalizedHeading)
                                    put("heading_tolerance", 45)
                                }
                            },
                        )
                    }
                },
            )
            put("costing", costing)
            val costingOptions = buildJsonObject {
                if (RouteAvoid.TOLLS in avoid) put("use_tolls", 0)
                if (RouteAvoid.HIGHWAYS in avoid) put("use_highways", 0)
                if (RouteAvoid.FERRIES in avoid) put("use_ferry", 0)
                if (accessible) put("type", "wheelchair")
            }
            if (costingOptions.isNotEmpty()) put("costing_options", buildJsonObject { put(costing, costingOptions) })
            if (withAlternatives) put("alternates", 2)
            put("format", "osrm")
            put("shape_format", "polyline6")
            put("banner_instructions", true)
            put("voice_instructions", true)
            put(
                "directions_options",
                buildJsonObject {
                    put("units", valhallaUnits)
                    put("language", language)
                },
            )
        }.toString()
        val (fallbackStatus, fallbackText) = postJson(url("api/valhalla/route"), valhallaBody, unavailable)
        if (fallbackStatus == 429) throw WaylineException("The server is busy. Try again in a moment.")
        if (fallbackStatus !in 200..299) throw WaylineException(unavailable)
        val decoded = runCatching { json.decodeFromString<OsrmRoutesResponse>(fallbackText) }.getOrNull()
            ?: throw WaylineException(unavailable)
        return decoded.routes.ifEmpty { throw WaylineException(NO_ROUTE) }
    }

    /**
     * The address of the basemap archive. The web build names it after its contents
     * (maps/calgary.<hash>.pmtiles) and lists it in offline-assets.json.
     */
    suspend fun mapArchiveUrl(fallbackArchive: String): String {
        val listed = runCatching {
            get<OfflineAssets>("offline-assets.json", emptyMap(), "The map is unavailable right now.")
        }.getOrNull()?.files?.firstOrNull { it.startsWith("maps/") && it.endsWith(".pmtiles") }
        return base.resolve(listed ?: "maps/$fallbackArchive").toString()
    }

    /** Relative paths inside offline-assets.json if present (e.g., fonts and sprites), else empty. */
    suspend fun offlineAssetPaths(): List<String> = runCatching {
        get<OfflineAssets>("offline-assets.json", emptyMap(), "Offline assets unavailable.").files
    }.getOrDefault(emptyList())

    /** Freely licensed photos of a place from Wikimedia Commons, with their credits. Empty when the server has none. */
    suspend fun placePhotos(place: Place): List<PlacePhoto> {
        val id = serverPlaceId(place) ?: return emptyList()
        return try {
            get<PlacePhotosResponse>("api/wayline/v1/places/$id/photos", emptyMap(), "Photos are unavailable right now.").photos
        } catch (error: WaylineException) {
            emptyList()
        }
    }

    /** Reviews of a place from Mangrove, newest first, with the ratings summed up. */
    suspend fun placeReviews(place: Place): PlaceReviews {
        val id = serverPlaceId(place) ?: return PlaceReviews()
        return get("api/wayline/v1/places/$id/reviews", emptyMap(), "Reviews are unavailable right now.")
    }

    /** Upcoming departures from a station's stops, or from the stops within 100 m of it, soonest first. */
    suspend fun departures(place: Place): List<Departure> {
        val address = url("api/wayline/v1/transit/departures").newBuilder().apply {
            if (place.stopIds.isNotEmpty()) {
                place.stopIds.take(MAX_BOARD_STOPS).forEach { addQueryParameter("stop", it) }
            } else {
                addQueryParameter("lat", String.format(Locale.ROOT, "%.6f", place.point.lat))
                addQueryParameter("lon", String.format(Locale.ROOT, "%.6f", place.point.lon))
                boardKind(place)?.let { addQueryParameter("kind", it) }
            }
        }.build()
        val unavailable = "Transit departures are unavailable right now."
        val text = getText(address, unavailable)
        return runCatching { json.decodeFromString<DeparturesResponse>(text).departures }.getOrNull() ?: throw WaylineException(unavailable)
    }
}

internal fun GeocodeMatch.toPlace(): Place {
    val railModes = setOf("TRAM", "RAIL", "SUBURBAN", "METRO")
    val kind = when {
        type == "STOP" && modes.any { it in railModes } -> "station"
        type == "STOP" -> "stop"
        category != null && category != "none" -> category.replace(Regex("_\\d+$"), "")
        else -> type.lowercase()
    }
    val address = if (houseNumber != null && street != null) "$houseNumber $street" else null
    return Place(
        id = "motis:" + id.ifEmpty { listOf(type, name, lon, lat).joinToString(":") },
        name = name,
        point = LonLat(lon, lat),
        kind = kind,
        area = areas.firstOrNull()?.name?.takeIf { it.isNotBlank() },
        address = address?.takeIf { it != name },
        stopIds = if (type == "STOP" && id.isNotEmpty()) listOf(id) else emptyList(),
    )
}

internal fun SearchResultDto.toPlace(): Place? {
    if (name.isBlank() || !lat.isFinite() || !lon.isFinite()) return null
    val osmId = id.takeIf { it.startsWith("osm:") }?.removePrefix("osm:")?.replace(':', '/')
    val resolvedKind = kind?.takeIf { it.isNotBlank() } ?: when (type) {
        "area" -> "area"
        "address" -> "address"
        else -> "place"
    }
    return Place(
        id = id.ifBlank { "search:$name:$lon:$lat" },
        name = name,
        point = LonLat(lon, lat),
        kind = resolvedKind,
        area = areas.takeIf { it.isNotEmpty() }?.joinToString(", "),
        osmId = osmId,
        foundWorldwide = found_in == "worldwide",
    )
}

private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) = continuation.resume(response)
        override fun onFailure(call: Call, e: IOException) {
            if (!continuation.isCancelled) continuation.resumeWithException(e)
        }
    })
    continuation.invokeOnCancellation { cancel() }
}
