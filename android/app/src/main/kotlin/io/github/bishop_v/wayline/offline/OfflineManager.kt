package io.github.bishop_v.wayline.offline

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import io.github.bishop_v.wayline.core.Bounds
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.MvtPlaceExtractor
import io.github.bishop_v.wayline.core.OfflineArea
import io.github.bishop_v.wayline.core.OfflineAreaStore
import io.github.bishop_v.wayline.core.OfflinePlaceSearch
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.PmTilesClient
import io.github.bishop_v.wayline.core.PmTilesEstimate
import io.github.bishop_v.wayline.core.WaylineApi
import io.github.bishop_v.wayline.core.WaylineException
import io.github.bishop_v.wayline.core.approximateMeters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class OfflineManager(
    context: Context,
    serverBaseUrl: String,
    private val client: OkHttpClient,
    private val userAgent: String,
    private val api: WaylineApi,
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("wayline_offline", Context.MODE_PRIVATE)
    private val connectivity = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val baseUrl = (if (serverBaseUrl.endsWith("/")) serverBaseUrl else "$serverBaseUrl/").toHttpUrl()
    private val pmClient = PmTilesClient(client, userAgent)

    private val rootDir = File(appContext.filesDir, "offline").apply { mkdirs() }
    private val areasDir = File(rootDir, "areas").apply { mkdirs() }
    val assetsRootDir = File(rootDir, "assets").apply { mkdirs() }
    private val areasIndexFile = File(rootDir, "areas.json")

    private val lock = Any()
    private val placesCache = HashMap<String, List<Place>>()

    private val _online = MutableStateFlow(checkOnlineNow())
    val online: StateFlow<Boolean> = _online.asStateFlow()

    init {
        runCatching {
            connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    _online.value = checkOnlineNow()
                }

                override fun onLost(network: Network) {
                    _online.value = checkOnlineNow()
                }

                override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                    _online.value = checkOnlineNow()
                }
            })
        }
    }

    var allowMobileData: Boolean
        get() = prefs.getBoolean(KEY_ALLOW_MOBILE_DATA, false)
        set(value) {
            prefs.edit().putBoolean(KEY_ALLOW_MOBILE_DATA, value).apply()
        }

    fun isOnline(): Boolean {
        val current = checkOnlineNow()
        _online.value = current
        return current
    }

    private fun checkOnlineNow(): Boolean {
        val active = connectivity.activeNetwork ?: return false
        val caps = connectivity.getNetworkCapabilities(active) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    fun isUnmeteredWifi(): Boolean {
        val active = connectivity.activeNetwork ?: return false
        val caps = connectivity.getNetworkCapabilities(active) ?: return false
        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return false
        if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) return true
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
    }

    fun canDownloadNow(): Boolean = isOnline() && (allowMobileData || isUnmeteredWifi())

    fun listAreas(): List<OfflineArea> = synchronized(lock) {
        if (!areasIndexFile.exists()) return emptyList()
        OfflineAreaStore.decodeAreas(areasIndexFile.readText())
            .filter { File(areasDir, it.archiveFile).exists() }
    }

    fun archiveFile(area: OfflineArea): File = File(areasDir, area.archiveFile)

    fun areaCovering(point: LonLat, preferredId: String? = null): OfflineArea? {
        val all = listAreas()
        if (preferredId != null) {
            all.firstOrNull { it.id == preferredId && point in it.bounds }?.let { return it }
        }
        return all.firstOrNull { point in it.bounds }
    }

    suspend fun estimateArea(archiveUrl: String, bounds: Bounds): PmTilesEstimate = withContext(Dispatchers.IO) {
        if (!isOnline()) throw WaylineException("Turn off airplane mode or connect to the internet to estimate download size.")
        val raw = pmClient.estimate(archiveUrl, bounds, maxZoom = DEFAULT_MAX_ZOOM)
        val extra = if (sharedAssetsCached()) 0L else ESTIMATED_SHARED_ASSET_BYTES
        raw.copy(tileBytes = raw.tileBytes + extra)
    }

    suspend fun downloadArea(
        archiveUrl: String,
        name: String,
        bounds: Bounds,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): OfflineArea = withContext(Dispatchers.IO) {
        if (!isOnline()) throw WaylineException("No internet connection.")
        if (!allowMobileData && !isUnmeteredWifi()) {
            throw WaylineException("Downloads use Wi-Fi only by default. Turn on \"Download over mobile data\" to continue.")
        }

        ensureSharedAssets()

        val id = "area_${System.currentTimeMillis()}"
        val archiveName = "$id.pmtiles"
        val placesName = "$id.places.json"
        val outArchive = File(areasDir, archiveName)
        val outPlaces = File(areasDir, placesName)

        try {
            val extract = pmClient.downloadExtract(
                archiveUrl = archiveUrl,
                bounds = bounds,
                outFile = outArchive,
                maxZoom = DEFAULT_MAX_ZOOM,
                onProgress = onProgress,
            )
            val places = MvtPlaceExtractor.extractFromArchive(outArchive, bounds)
            val tmpPlaces = File(areasDir, "$placesName.tmp")
            tmpPlaces.writeText(OfflineAreaStore.encodePlaces(places))
            tmpPlaces.renameTo(outPlaces)

            val cleanName = name.trim().ifEmpty { "Offline area" }
            val area = OfflineArea(
                id = id,
                name = cleanName,
                west = bounds.west,
                south = bounds.south,
                east = bounds.east,
                north = bounds.north,
                archiveFile = archiveName,
                placesFile = placesName,
                sizeBytes = extract.sizeBytes + outPlaces.length(),
                tileCount = extract.tileCount,
                placeCount = places.size,
                createdAtEpochMs = System.currentTimeMillis(),
                maxZoom = extract.maxZoom,
            )

            synchronized(lock) {
                val updated = listAreas().toMutableList().apply { add(0, area) }
                saveAreasLocked(updated)
                placesCache[area.id] = places
            }
            area
        } catch (t: Throwable) {
            outArchive.delete()
            outPlaces.delete()
            throw t
        }
    }

    fun renameArea(id: String, newName: String): List<OfflineArea> {
        val clean = newName.trim()
        if (clean.isEmpty()) return listAreas()
        return synchronized(lock) {
            val updated = listAreas().map { if (it.id == id) it.copy(name = clean) else it }
            saveAreasLocked(updated)
            updated
        }
    }

    fun deleteArea(id: String): List<OfflineArea> = synchronized(lock) {
        val current = listAreas()
        val victim = current.firstOrNull { it.id == id }
        if (victim != null) {
            File(areasDir, victim.archiveFile).delete()
            File(areasDir, victim.placesFile).delete()
            placesCache.remove(id)
        }
        val remaining = current.filterNot { it.id == id }
        saveAreasLocked(remaining)
        remaining
    }

    suspend fun searchOffline(query: String, near: LonLat? = null, limit: Int = 30): List<Place> =
        withContext(Dispatchers.IO) {
            val combined = combinedPlaces()
            if (combined.isEmpty()) return@withContext emptyList()
            OfflinePlaceSearch.search(query, combined, near = near, limit = limit)
        }

    suspend fun nearbyOffline(center: LonLat, limit: Int = 10): List<Place> =
        withContext(Dispatchers.IO) {
            val areas = listAreas()
            if (areas.isEmpty()) return@withContext emptyList()
            val covering = areas.filter { center in it.bounds }.ifEmpty { areas }
            val combined = ArrayList<Place>()
            val seenIds = HashSet<String>()
            for (area in covering) {
                for (place in loadPlaces(area)) {
                    val key = "${place.name.lowercase()}:${place.point.toLatLonParam()}"
                    if (seenIds.add(key)) combined += place
                }
            }
            combined.sortedBy { approximateMeters(center, it.point) }.take(limit)
        }

    private fun combinedPlaces(): List<Place> {
        val areas = listAreas()
        if (areas.isEmpty()) return emptyList()
        val combined = ArrayList<Place>()
        val seenIds = HashSet<String>()
        for (area in areas) {
            for (place in loadPlaces(area)) {
                val key = "${place.name.lowercase()}:${place.point.toLatLonParam()}"
                if (seenIds.add(key)) combined += place
            }
        }
        return combined
    }

    private fun loadPlaces(area: OfflineArea): List<Place> {
        synchronized(lock) {
            placesCache[area.id]?.let { return it }
        }
        val file = File(areasDir, area.placesFile)
        val loaded = if (file.exists()) OfflineAreaStore.decodePlaces(file.readText()) else emptyList()
        synchronized(lock) {
            placesCache[area.id] = loaded
        }
        return loaded
    }

    private fun saveAreasLocked(areas: List<OfflineArea>) {
        val tmp = File(rootDir, "areas.json.tmp")
        tmp.writeText(OfflineAreaStore.encodeAreas(areas))
        tmp.renameTo(areasIndexFile)
    }

    private fun sharedAssetsCached(): Boolean {
        val hasSprites = File(assetsRootDir, "maps/sprites/light.json").exists() &&
            File(assetsRootDir, "maps/sprites/dark.json").exists()
        val hasFonts = File(assetsRootDir, "maps/fonts/Noto Sans Regular/0-255.pbf").exists()
        return hasSprites && hasFonts
    }

    private suspend fun ensureSharedAssets() {
        if (sharedAssetsCached()) return
        val listed = api.offlineAssetPaths()
            .filter { it.startsWith("maps/sprites/") || it.startsWith("maps/fonts/") }
        val targets = if (listed.isNotEmpty()) listed else DEFAULT_SHARED_ASSETS
        for (relPath in targets) {
            val dest = File(assetsRootDir, relPath)
            if (dest.exists() && dest.length() > 0L) continue
            dest.parentFile?.mkdirs()
            val url = baseUrl.newBuilder().addPathSegments(relPath).build()
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", userAgent)
                .build()
            try {
                client.newCall(req).awaitAssetResponse().use { resp ->
                    if (resp.isSuccessful) {
                        val bytes = resp.body?.bytes()
                        if (bytes != null && bytes.isNotEmpty()) {
                            val tmp = File(dest.parentFile, "${dest.name}.tmp")
                            tmp.writeBytes(bytes)
                            tmp.renameTo(dest)
                        }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Throwable) {
                if (!isOnline()) throw WaylineException("Connection lost while downloading map styles.")
            }
        }
    }

    companion object {
        private const val KEY_ALLOW_MOBILE_DATA = "allow_mobile_data"
        private const val DEFAULT_MAX_ZOOM = 14
        private const val ESTIMATED_SHARED_ASSET_BYTES = 350_000L

        private val DEFAULT_SHARED_ASSETS = listOf(
            "maps/sprites/light.json",
            "maps/sprites/light.png",
            "maps/sprites/light@2x.json",
            "maps/sprites/light@2x.png",
            "maps/sprites/dark.json",
            "maps/sprites/dark.png",
            "maps/sprites/dark@2x.json",
            "maps/sprites/dark@2x.png",
            "maps/fonts/Noto Sans Regular/0-255.pbf",
            "maps/fonts/Noto Sans Regular/256-511.pbf",
            "maps/fonts/Noto Sans Regular/512-767.pbf",
            "maps/fonts/Noto Sans Regular/768-1023.pbf",
            "maps/fonts/Noto Sans Regular/1024-1279.pbf",
            "maps/fonts/Noto Sans Regular/8192-8447.pbf",
            "maps/fonts/Noto Sans Regular/8448-8703.pbf",
        )
    }
}

private suspend fun Call.awaitAssetResponse(): Response = suspendCancellableCoroutine { cont ->
    cont.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
            cont.resumeWithException(e)
        }

        override fun onResponse(call: Call, response: Response) {
            cont.resume(response)
        }
    })
}
