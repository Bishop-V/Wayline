package io.github.bishop_v.wayline.offline

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.StatFs
import io.github.bishop_v.wayline.core.Bounds
import io.github.bishop_v.wayline.core.FormatBytes
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.MvtPlaceExtractor
import io.github.bishop_v.wayline.core.OfflineArea
import io.github.bishop_v.wayline.core.OfflineAreaStore
import io.github.bishop_v.wayline.core.OfflineMapAssets
import io.github.bishop_v.wayline.core.OfflinePlaceSearch
import io.github.bishop_v.wayline.core.OfflineStorageCheck
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.PmTilesClient
import io.github.bishop_v.wayline.core.PmTilesEstimate
import io.github.bishop_v.wayline.core.WaylineException
import io.github.bishop_v.wayline.core.approximateMeters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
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

data class OfflineDownloadStatus(
    val active: Boolean = false,
    val name: String = "",
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    val completedArea: OfflineArea? = null,
    val error: String? = null,
)

@Serializable
private data class PendingDownloadMeta(
    val name: String,
    val archiveUrl: String,
    val west: Double,
    val south: Double,
    val east: Double,
    val north: Double,
) {
    val bounds: Bounds get() = Bounds(west = west, south = south, east = east, north = north)
}

class OfflineManager(
    context: Context,
    serverBaseUrl: String,
    private val client: OkHttpClient,
    private val userAgent: String,
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("wayline_offline", Context.MODE_PRIVATE)
    private val connectivity = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val baseUrl = (if (serverBaseUrl.endsWith("/")) serverBaseUrl else "$serverBaseUrl/").toHttpUrl()
    private val pmClient = PmTilesClient(client, userAgent)

    private val rootDir = File(appContext.filesDir, "offline").apply { mkdirs() }
    private val areasDir = File(rootDir, "areas").apply { mkdirs() }
    private val pendingDir = File(rootDir, "pending").apply { mkdirs() }
    private val pendingPartFile = File(pendingDir, "pending.tiles.part")
    private val pendingResumeFile = File(pendingDir, "pending.resume.json")
    private val pendingMetaFile = File(pendingDir, "pending.meta.json")
    val assetsRootDir = File(rootDir, "assets").apply { mkdirs() }
    private val areasIndexFile = File(rootDir, "areas.json")
    private val downloadScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var downloadJob: Job? = null

    private val lock = Any()
    private val placesCache = HashMap<String, List<Place>>()

    private val _online = MutableStateFlow(checkOnlineNow())
    val online: StateFlow<Boolean> = _online.asStateFlow()

    private val _downloadState = MutableStateFlow(OfflineDownloadStatus())
    val downloadState: StateFlow<OfflineDownloadStatus> = _downloadState.asStateFlow()

    init {
        // Nothing is downloading yet, so whatever no area uses is left from a download that was cut short.
        runCatching {
            val index = if (areasIndexFile.exists()) areasIndexFile.readText() else "[]"
            val areas = OfflineAreaStore.decodeAreas(index)
            // A list that can't be read says nothing about which areas there are, so leave the files alone.
            if (areas.isNotEmpty() || index.trim() == "[]") {
                OfflineAreaStore.leftovers(areasDir.list().orEmpty().toList(), areas).forEach { File(areasDir, it).delete() }
            }
        }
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
        downloadScope.launch {
            OfflineDownloadService.cancelRequests.collect { cancelDownload() }
        }
    }

    var allowMobileData: Boolean
        get() = prefs.getBoolean(KEY_ALLOW_MOBILE_DATA, false)
        set(value) {
            prefs.edit().putBoolean(KEY_ALLOW_MOBILE_DATA, value).apply()
        }

    /** Where the online map was last read from, so a start without a connection still shows what the phone kept of it. */
    var lastArchiveUrl: String?
        get() = prefs.getString(KEY_LAST_ARCHIVE_URL, null)
        set(value) {
            prefs.edit().putString(KEY_LAST_ARCHIVE_URL, value).apply()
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
        // Some phone plans count as unmetered, and a hotspot is Wi-Fi on someone's mobile data. Neither is what people mean.
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) &&
            !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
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

    /** Turns what can go wrong with files and downloads into a message, since anything else would close the app. */
    private suspend fun <T> orMessage(work: suspend () -> T): T = try {
        work()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (known: WaylineException) {
        throw known
    } catch (error: IOException) {
        throw WaylineException("Couldn't save the area. Check that there's enough free space on this phone.", error)
    } catch (error: RuntimeException) {
        throw WaylineException("Couldn't read the server's map.", error)
    }

    suspend fun estimateArea(archiveUrl: String, bounds: Bounds): PmTilesEstimate = withContext(Dispatchers.IO) {
        if (!isOnline()) throw WaylineException("Turn off airplane mode or connect to the internet to estimate download size.")
        val raw = orMessage { pmClient.estimate(archiveUrl, bounds, maxZoom = MAX_ZOOM) }
        val extra = if (sharedAssetsCached()) 0L else ESTIMATED_SHARED_ASSET_BYTES
        raw.copy(tileBytes = raw.tileBytes + extra)
    }

    private fun availableStorageBytes(): Long = runCatching {
        StatFs(rootDir.absolutePath).availableBytes
    }.getOrDefault(Long.MAX_VALUE)

    fun pendingResumeName(): String? {
        if (!pendingMetaFile.exists() || !pendingResumeFile.exists() || !pendingPartFile.exists()) return null
        return runCatching {
            pendingJson.decodeFromString<PendingDownloadMeta>(pendingMetaFile.readText()).name
        }.getOrNull()
    }

    fun clearDownloadMessage() {
        _downloadState.value = _downloadState.value.copy(completedArea = null, error = null)
    }

    fun cancelDownload() {
        downloadJob?.cancel()
        downloadJob = null
        OfflineDownloadService.stop(appContext)
        _downloadState.value = OfflineDownloadStatus()
    }

    fun discardPendingDownload() {
        if (_downloadState.value.active) cancelDownload()
        pendingPartFile.delete()
        pendingResumeFile.delete()
        pendingMetaFile.delete()
        _downloadState.value = OfflineDownloadStatus()
    }

    fun startDownload(archiveUrl: String, name: String, bounds: Bounds, estimatedBytes: Long = 0L) {
        if (_downloadState.value.active) return
        val cleanName = name.trim().ifEmpty { "Offline area" }
        _downloadState.value = OfflineDownloadStatus(active = true, name = cleanName)
        downloadJob = downloadScope.launch {
            runCatching {
                OfflineDownloadService.start(appContext, "Downloading $cleanName", "Preparing…", -1)
                val area = downloadArea(archiveUrl, cleanName, bounds, estimatedBytes = estimatedBytes) { done, total ->
                    _downloadState.value = OfflineDownloadStatus(
                        active = true,
                        name = cleanName,
                        downloadedBytes = done,
                        totalBytes = total,
                    )
                    val pct = if (total > 0L) ((done * 100L) / total).toInt().coerceIn(0, 100) else -1
                    val subtitle = if (total > 0L) {
                        "${FormatBytes.format(done)} / ${FormatBytes.format(total)}"
                    } else {
                        "Downloading…"
                    }
                    OfflineDownloadService.update(appContext, "Downloading $cleanName", subtitle, pct)
                }
                _downloadState.value = OfflineDownloadStatus(completedArea = area)
            }.onFailure { error ->
                if (error is CancellationException) {
                    _downloadState.value = OfflineDownloadStatus()
                } else {
                    _downloadState.value = OfflineDownloadStatus(
                        error = error.message ?: "Could not download this area.",
                    )
                }
            }
            OfflineDownloadService.stop(appContext)
            downloadJob = null
        }
    }

    fun resumeDownload() {
        if (_downloadState.value.active) return
        val meta = runCatching {
            pendingJson.decodeFromString<PendingDownloadMeta>(pendingMetaFile.readText())
        }.getOrNull() ?: return
        startDownload(meta.archiveUrl, meta.name, meta.bounds)
    }

    suspend fun downloadArea(
        archiveUrl: String,
        name: String,
        bounds: Bounds,
        estimatedBytes: Long = 0L,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): OfflineArea = withContext(Dispatchers.IO) {
        if (!isOnline()) throw WaylineException("No internet connection.")
        if (!allowMobileData && !isUnmeteredWifi()) {
            throw WaylineException("Downloads use Wi-Fi only by default. Turn on \"Download over mobile data\" to continue.")
        }

        val cleanName = name.trim().ifEmpty { "Offline area" }
        val neededEstimate = if (estimatedBytes > 0L) {
            estimatedBytes
        } else {
            val raw = orMessage { pmClient.estimate(archiveUrl, bounds, maxZoom = MAX_ZOOM) }
            raw.tileBytes + if (sharedAssetsCached()) 0L else ESTIMATED_SHARED_ASSET_BYTES
        }
        OfflineStorageCheck.insufficientSpaceMessage(neededEstimate, availableStorageBytes())?.let {
            throw WaylineException(it)
        }

        val meta = PendingDownloadMeta(
            name = cleanName,
            archiveUrl = archiveUrl,
            west = bounds.west,
            south = bounds.south,
            east = bounds.east,
            north = bounds.north,
        )
        runCatching { pendingMetaFile.writeText(pendingJson.encodeToString(meta)) }

        val id = "area_${System.currentTimeMillis()}"
        val archiveName = "$id.pmtiles"
        val placesName = "$id.places.json"
        val outArchive = File(areasDir, archiveName)
        val outPlaces = File(areasDir, placesName)

        try {
            val extract = orMessage {
                pmClient.downloadExtract(
                    archiveUrl = archiveUrl,
                    bounds = bounds,
                    outFile = outArchive,
                    maxZoom = MAX_ZOOM,
                    partFile = pendingPartFile,
                    resumeStateFile = pendingResumeFile,
                ) { done, total ->
                    stopWithoutWifi()
                    onProgress(done, total)
                }
            }
            val found = orMessage { MvtPlaceExtractor.readArchive(outArchive, bounds) }
            val places = found.places
            orMessage { ensureSharedAssets(OfflineMapAssets.paths(found.glyphRanges, found.devanagari)) }
            val tmpPlaces = File(areasDir, "$placesName.tmp")
            orMessage { tmpPlaces.writeText(OfflineAreaStore.encodePlaces(places)) }
            tmpPlaces.renameTo(outPlaces)
            // Cancelled while the places were read: leave no area behind that nobody is told about.
            currentCoroutineContext().ensureActive()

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
            pendingMetaFile.delete()
            pendingPartFile.delete()
            pendingResumeFile.delete()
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
                    if (seenIds.add(place.id)) combined += place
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
                if (seenIds.add(place.id)) combined += place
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

    private fun sharedAssetsCached(): Boolean =
        OfflineMapAssets.paths(emptySet(), devanagari = false).all { File(assetsRootDir, it).exists() }

    /** Downloads the fonts and icons that aren't here yet. An area without them would lose its icons or part of its names. */
    private suspend fun ensureSharedAssets(paths: List<String>) = coroutineScope {
        val missing = paths.filter { !File(assetsRootDir, it).exists() }
        for (batch in missing.chunked(6)) {
            stopWithoutWifi()
            batch.map { path -> async { downloadAsset(path) } }.awaitAll()
        }
    }

    /** Walking out of Wi-Fi mustn't finish the download over mobile data. */
    private fun stopWithoutWifi() {
        if (isOnline() && !canDownloadNow()) throw WaylineException("The download stopped because Wi-Fi was lost.")
    }

    private suspend fun downloadAsset(path: String) {
        val dest = File(assetsRootDir, path)
        dest.parentFile?.mkdirs()
        val request = Request.Builder()
            .url(baseUrl.newBuilder().addPathSegments(path).build())
            .header("User-Agent", userAgent)
            .build()
        val bytes = try {
            client.newCall(request).awaitAssetResponse().use { response ->
                when {
                    response.isSuccessful -> response.body?.bytes() ?: ByteArray(0)
                    // A font has no file for letters it can't draw. An empty one says so, and isn't asked for again.
                    response.code == 404 && path.endsWith(".pbf") -> ByteArray(0)
                    else -> throw WaylineException("Couldn't download the map's fonts and icons (${response.code}).")
                }
            }
        } catch (_: IOException) {
            throw WaylineException("The connection was lost while downloading the map's fonts and icons.")
        }
        val tmp = File(dest.parentFile, "${dest.name}.tmp")
        tmp.writeBytes(bytes)
        tmp.renameTo(dest)
    }

    companion object {
        private const val KEY_ALLOW_MOBILE_DATA = "allow_mobile_data"
        private const val KEY_LAST_ARCHIVE_URL = "last_archive_url"

        /** The basemap's closest zoom. Most shops, cafes and buildings are only in its tiles. */
        private const val MAX_ZOOM = 15
        private const val ESTIMATED_SHARED_ASSET_BYTES = 350_000L
        private val pendingJson = Json { ignoreUnknownKeys = true }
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
