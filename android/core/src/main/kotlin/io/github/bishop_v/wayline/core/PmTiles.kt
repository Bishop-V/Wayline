package io.github.bishop_v.wayline.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.tan

const val PMTILES_HEADER_SIZE = 127
const val PMTILES_COMPRESSION_NONE = 1
const val PMTILES_COMPRESSION_GZIP = 2
const val PMTILES_TILE_TYPE_MVT = 1

data class PmTilesHeader(
    val rootDirOffset: Long,
    val rootDirLength: Long,
    val jsonMetadataOffset: Long,
    val jsonMetadataLength: Long,
    val leafDirsOffset: Long,
    val leafDirsLength: Long,
    val tileDataOffset: Long,
    val tileDataLength: Long,
    val addressedTilesCount: Long,
    val tileEntriesCount: Long,
    val tileContentsCount: Long,
    val clustered: Boolean,
    val internalCompression: Int,
    val tileCompression: Int,
    val tileType: Int,
    val minZoom: Int,
    val maxZoom: Int,
    val bounds: Bounds,
    val centerZoom: Int,
    val center: LonLat,
)

data class PmTilesDirEntry(
    val tileId: Long,
    val offset: Long,
    val length: Int,
    val runLength: Int,
)

data class PmTilesZxy(val z: Int, val x: Long, val y: Long)

data class PmTilesEstimate(
    val tileCount: Int,
    val tileBytes: Long,
    val minZoom: Int,
    val maxZoom: Int,
)

data class PmTilesExtractResult(
    val tileCount: Int,
    val sizeBytes: Long,
    val minZoom: Int,
    val maxZoom: Int,
    val tileCompression: Int,
)

/**
 * Pure Kotlin PMTiles v3 reader/writer supporting HTTP Range area extraction and local tile iteration.
 */
object PmTiles {
    private val MAGIC = byteArrayOf('P'.code.toByte(), 'M'.code.toByte(), 'T'.code.toByte(), 'i'.code.toByte(), 'l'.code.toByte(), 'e'.code.toByte(), 's'.code.toByte())
    private const val MAX_INITIAL_RANGE = 16_384
    private const val MAX_COALESCE_GAP = 65_536L
    private const val MAX_BATCH_BYTES = 4L * 1024L * 1024L
    private const val MAX_GRID_CELLS = 24_000L

    fun tileIdBase(z: Int): Long {
        if (z <= 0) return 0L
        return ((1L shl (2 * z)) - 1L) / 3L
    }

    fun zxyToTileId(z: Int, x: Long, y: Long): Long {
        if (z == 0) return 0L
        val base = tileIdBase(z)
        val n = 1L shl z
        var curX = x
        var curY = y
        var d = 0L
        var s = n ushr 1
        while (s > 0L) {
            val rx = if ((curX and s) != 0L) 1L else 0L
            val ry = if ((curY and s) != 0L) 1L else 0L
            d += s * s * ((3L * rx) xor ry)
            if (ry == 0L) {
                if (rx == 1L) {
                    curX = n - 1L - curX
                    curY = n - 1L - curY
                }
                val tmp = curX
                curX = curY
                curY = tmp
            }
            s = s ushr 1
        }
        return base + d
    }

    fun tileIdToZxy(tileId: Long): PmTilesZxy {
        var z = 0
        while (z < 30 && tileId >= tileIdBase(z + 1)) {
            z++
        }
        if (z == 0) return PmTilesZxy(0, 0, 0)
        val n = 1L shl z
        var t = tileId - tileIdBase(z)
        var x = 0L
        var y = 0L
        var s = 1L
        while (s < n) {
            val rx = 1L and (t ushr 1)
            val ry = 1L and (t xor rx)
            if (ry == 0L) {
                if (rx == 1L) {
                    x = s - 1L - x
                    y = s - 1L - y
                }
                val tmp = x
                x = y
                y = tmp
            }
            x += s * rx
            y += s * ry
            t = t ushr 2
            s = s shl 1
        }
        return PmTilesZxy(z, x, y)
    }

    fun parseHeader(bytes: ByteArray): PmTilesHeader {
        if (bytes.size < PMTILES_HEADER_SIZE) throw WaylineException("Invalid PMTiles archive.")
        for (i in MAGIC.indices) {
            if (bytes[i] != MAGIC[i]) throw WaylineException("Invalid PMTiles archive header.")
        }
        val version = bytes[7].toInt() and 0xFF
        if (version != 3) throw WaylineException("Unsupported PMTiles version ($version).")
        val buf = ByteBuffer.wrap(bytes, 0, PMTILES_HEADER_SIZE).order(ByteOrder.LITTLE_ENDIAN)
        buf.position(8)
        return PmTilesHeader(
            rootDirOffset = buf.long,
            rootDirLength = buf.long,
            jsonMetadataOffset = buf.long,
            jsonMetadataLength = buf.long,
            leafDirsOffset = buf.long,
            leafDirsLength = buf.long,
            tileDataOffset = buf.long,
            tileDataLength = buf.long,
            addressedTilesCount = buf.long,
            tileEntriesCount = buf.long,
            tileContentsCount = buf.long,
            clustered = (buf.get().toInt() and 0xFF) == 1,
            internalCompression = buf.get().toInt() and 0xFF,
            tileCompression = buf.get().toInt() and 0xFF,
            tileType = buf.get().toInt() and 0xFF,
            minZoom = buf.get().toInt() and 0xFF,
            maxZoom = buf.get().toInt() and 0xFF,
            bounds = Bounds(
                west = buf.int / 10_000_000.0,
                south = buf.int / 10_000_000.0,
                east = buf.int / 10_000_000.0,
                north = buf.int / 10_000_000.0,
            ),
            centerZoom = buf.get().toInt() and 0xFF,
            center = LonLat(lon = buf.int / 10_000_000.0, lat = buf.int / 10_000_000.0),
        )
    }

    fun serializeHeader(header: PmTilesHeader): ByteArray {
        val out = ByteArray(PMTILES_HEADER_SIZE)
        System.arraycopy(MAGIC, 0, out, 0, MAGIC.size)
        out[7] = 3
        val buf = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
        buf.position(8)
        buf.putLong(header.rootDirOffset)
        buf.putLong(header.rootDirLength)
        buf.putLong(header.jsonMetadataOffset)
        buf.putLong(header.jsonMetadataLength)
        buf.putLong(header.leafDirsOffset)
        buf.putLong(header.leafDirsLength)
        buf.putLong(header.tileDataOffset)
        buf.putLong(header.tileDataLength)
        buf.putLong(header.addressedTilesCount)
        buf.putLong(header.tileEntriesCount)
        buf.putLong(header.tileContentsCount)
        buf.put(if (header.clustered) 1 else 0)
        buf.put(header.internalCompression.toByte())
        buf.put(header.tileCompression.toByte())
        buf.put(header.tileType.toByte())
        buf.put(header.minZoom.toByte())
        buf.put(header.maxZoom.toByte())
        buf.putInt((header.bounds.west * 10_000_000.0).toInt())
        buf.putInt((header.bounds.south * 10_000_000.0).toInt())
        buf.putInt((header.bounds.east * 10_000_000.0).toInt())
        buf.putInt((header.bounds.north * 10_000_000.0).toInt())
        buf.put(header.centerZoom.toByte())
        buf.putInt((header.center.lon * 10_000_000.0).toInt())
        buf.putInt((header.center.lat * 10_000_000.0).toInt())
        return out
    }

    fun decompress(bytes: ByteArray, compression: Int): ByteArray = when (compression) {
        PMTILES_COMPRESSION_NONE -> bytes
        PMTILES_COMPRESSION_GZIP -> GZIPInputStream(ByteArrayInputStream(bytes)).use { it.readBytes() }
        else -> throw WaylineException("Unsupported PMTiles compression ($compression).")
    }

    fun compress(bytes: ByteArray, compression: Int): ByteArray = when (compression) {
        PMTILES_COMPRESSION_NONE -> bytes
        PMTILES_COMPRESSION_GZIP -> ByteArrayOutputStream().use { bos ->
            GZIPOutputStream(bos).use { it.write(bytes) }
            bos.toByteArray()
        }
        else -> throw WaylineException("Unsupported PMTiles compression ($compression).")
    }

    fun parseDirectory(rawOrCompressed: ByteArray, internalCompression: Int): List<PmTilesDirEntry> {
        val data = decompress(rawOrCompressed, internalCompression)
        var pos = 0
        fun readVarint(): Long {
            var result = 0L
            var shift = 0
            while (true) {
                if (pos >= data.size) throw WaylineException("Truncated PMTiles directory.")
                val b = data[pos++].toInt() and 0xFF
                result = result or ((b.toLong() and 0x7FL) shl shift)
                if ((b and 0x80) == 0) return result
                shift += 7
                if (shift >= 64) throw WaylineException("Malformed PMTiles varint.")
            }
        }

        val count = readVarint().let { if (it in 0..data.size.toLong()) it.toInt() else throw WaylineException("Malformed PMTiles directory.") }
        if (count == 0) return emptyList()
        val tileIds = LongArray(count)
        val runLengths = IntArray(count)
        val lengths = IntArray(count)
        val offsets = LongArray(count)

        var lastId = 0L
        for (i in 0 until count) {
            lastId += readVarint()
            tileIds[i] = lastId
        }
        for (i in 0 until count) runLengths[i] = readVarint().toInt()
        for (i in 0 until count) lengths[i] = readVarint().toInt()
        for (i in 0 until count) {
            val v = readVarint()
            offsets[i] = if (v == 0L && i > 0) offsets[i - 1] + lengths[i - 1] else v - 1L
        }
        return List(count) { i ->
            PmTilesDirEntry(tileIds[i], offsets[i], lengths[i], runLengths[i])
        }
    }

    fun serializeDirectory(entries: List<PmTilesDirEntry>, internalCompression: Int): ByteArray {
        val out = ByteArrayOutputStream()
        fun writeVarint(value: Long) {
            var v = value
            while (v >= 0x80L) {
                out.write(((v and 0x7FL) or 0x80L).toInt())
                v = v ushr 7
            }
            out.write(v.toInt())
        }
        writeVarint(entries.size.toLong())
        var lastId = 0L
        for (e in entries) {
            writeVarint(e.tileId - lastId)
            lastId = e.tileId
        }
        for (e in entries) writeVarint(e.runLength.toLong())
        for (e in entries) writeVarint(e.length.toLong())
        for (i in entries.indices) {
            val e = entries[i]
            if (i > 0 && e.offset == entries[i - 1].offset + entries[i - 1].length) {
                writeVarint(0L)
            } else {
                writeVarint(e.offset + 1L)
            }
        }
        return compress(out.toByteArray(), internalCompression)
    }

    fun tileRangeForBounds(z: Int, bounds: Bounds): Pair<LongRange, LongRange> {
        val n = 1L shl z
        fun lonToX(lon: Double): Long {
            val clamped = lon.coerceIn(-180.0, 179.999999)
            return floor((clamped + 180.0) / 360.0 * n).toLong().coerceIn(0L, n - 1L)
        }
        fun latToY(lat: Double): Long {
            val clamped = lat.coerceIn(-85.05112878, 85.05112878)
            val rad = Math.toRadians(clamped)
            val y = (1.0 - ln(tan(rad) + 1.0 / cos(rad)) / PI) / 2.0 * n
            return floor(y).toLong().coerceIn(0L, n - 1L)
        }
        val minX = lonToX(bounds.west)
        val maxX = maxOf(minX, lonToX(bounds.east))
        val minY = latToY(bounds.north)
        val maxY = maxOf(minY, latToY(bounds.south))
        return minX..maxX to minY..maxY
    }

    /** Returns one or two X tile ranges (split at 180° when west > east) and the Y tile range. */
    fun tileRangesForBounds(z: Int, bounds: Bounds): Pair<List<LongRange>, LongRange> {
        val n = 1L shl z
        fun lonToX(lon: Double): Long {
            val clamped = lon.coerceIn(-180.0, 179.999999)
            return floor((clamped + 180.0) / 360.0 * n).toLong().coerceIn(0L, n - 1L)
        }
        fun latToY(lat: Double): Long {
            val clamped = lat.coerceIn(-85.05112878, 85.05112878)
            val rad = Math.toRadians(clamped)
            val y = (1.0 - ln(tan(rad) + 1.0 / cos(rad)) / PI) / 2.0 * n
            return floor(y).toLong().coerceIn(0L, n - 1L)
        }
        val minY = latToY(bounds.north)
        val maxY = maxOf(minY, latToY(bounds.south))
        val xRanges = if (bounds.west <= bounds.east) {
            val minX = lonToX(bounds.west)
            val maxX = maxOf(minX, lonToX(bounds.east))
            listOf(minX..maxX)
        } else {
            val westX = lonToX(bounds.west)
            val eastX = lonToX(bounds.east)
            if (eastX + 1L >= westX) {
                listOf(0L..(n - 1L))
            } else {
                listOf(westX..(n - 1L), 0L..eastX)
            }
        }
        return xRanges to (minY..maxY)
    }

    fun targetTileIds(bounds: Bounds, minZoom: Int, maxZoom: Int): LongArray {
        val clippedMax = maxOf(minZoom, maxZoom)
        var total = 0L
        val zoomRanges = ArrayList<Triple<Int, List<LongRange>, LongRange>>(clippedMax - minZoom + 1)
        for (z in minZoom..clippedMax) {
            val (xRanges, ys) = tileRangesForBounds(z, bounds)
            val xCount = xRanges.sumOf { it.last - it.first + 1L }
            val count = xCount * (ys.last - ys.first + 1L)
            total += count
            if (total > MAX_GRID_CELLS) {
                throw WaylineException("Zoom in closer before downloading an offline area.")
            }
            zoomRanges += Triple(z, xRanges, ys)
        }
        val ids = LongArray(total.toInt())
        var idx = 0
        for ((z, xRanges, ys) in zoomRanges) {
            for (xs in xRanges) {
                for (x in xs) {
                    for (y in ys) {
                        ids[idx++] = zxyToTileId(z, x, y)
                    }
                }
            }
        }
        ids.sort()
        return ids
    }

    internal fun findEntry(entries: List<PmTilesDirEntry>, tileId: Long): PmTilesDirEntry? {
        var lo = 0
        var hi = entries.size - 1
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            val diff = tileId.compareTo(entries[mid].tileId)
            when {
                diff < 0 -> hi = mid - 1
                diff > 0 -> lo = mid + 1
                else -> return entries[mid]
            }
        }
        val candidateIdx = hi
        if (candidateIdx < 0) return null
        val entry = entries[candidateIdx]
        if (entry.runLength == 0) return entry // Leaf directory pointer covering up to next entry.
        if (tileId < entry.tileId + entry.runLength) return entry
        return null
    }

    /** Iterates every tile in a local .pmtiles file. Useful for offline search indexing and verification. */
    fun forEachTile(
        file: File,
        zooms: IntRange? = null,
        onTile: (z: Int, x: Long, y: Long, rawTileBytes: ByteArray, tileCompression: Int) -> Unit,
    ) {
        RandomAccessFile(file, "r").use { raf ->
            val headerBytes = ByteArray(PMTILES_HEADER_SIZE)
            raf.readFully(headerBytes)
            val header = parseHeader(headerBytes)

            fun readSlice(offset: Long, length: Int): ByteArray {
                val buf = ByteArray(length)
                raf.seek(offset)
                raf.readFully(buf)
                return buf
            }

            fun walk(entries: List<PmTilesDirEntry>) {
                for (entry in entries) {
                    if (entry.runLength == 0) {
                        val leafRaw = readSlice(header.leafDirsOffset + entry.offset, entry.length)
                        walk(parseDirectory(leafRaw, header.internalCompression))
                    } else {
                        for (r in 0 until entry.runLength) {
                            val tileId = entry.tileId + r
                            val zxy = tileIdToZxy(tileId)
                            if (zooms != null && zxy.z !in zooms) continue
                            val tileBytes = readSlice(header.tileDataOffset + entry.offset, entry.length)
                            onTile(zxy.z, zxy.x, zxy.y, tileBytes, header.tileCompression)
                        }
                    }
                }
            }

            val rootRaw = readSlice(header.rootDirOffset, header.rootDirLength.toInt())
            walk(parseDirectory(rootRaw, header.internalCompression))
        }
    }

    internal data class ChunkRange(val startOffset: Long, val length: Int)
    internal data class BatchSpan(val start: Long, val endInclusive: Long, val chunks: List<ChunkRange>)

    internal fun coalesce(chunks: List<ChunkRange>): List<BatchSpan> {
        if (chunks.isEmpty()) return emptyList()
        val sorted = chunks.sortedBy { it.startOffset }
        val batches = mutableListOf<BatchSpan>()
        var batchStart = sorted[0].startOffset
        var batchEnd = batchStart + sorted[0].length - 1L
        var current = mutableListOf(sorted[0])
        for (i in 1 until sorted.size) {
            val c = sorted[i]
            val cEnd = c.startOffset + c.length - 1L
            val nextSpan = cEnd - batchStart + 1L
            val gap = c.startOffset - batchEnd - 1L
            if (gap <= MAX_COALESCE_GAP && nextSpan <= MAX_BATCH_BYTES) {
                current += c
                batchEnd = maxOf(batchEnd, cEnd)
            } else {
                batches += BatchSpan(batchStart, batchEnd, current)
                batchStart = c.startOffset
                batchEnd = cEnd
                current = mutableListOf(c)
            }
        }
        batches += BatchSpan(batchStart, batchEnd, current)
        return batches
    }

    /** Writes a standalone valid PMTiles v3 file, splitting leaf directories if root overflows 16 KiB initial range. */
    internal fun writeArchiveFile(
        outFile: File,
        template: PmTilesHeader,
        bounds: Bounds,
        minZoom: Int,
        maxZoom: Int,
        metadata: ByteArray,
        entries: List<PmTilesDirEntry>,
        uniqueContentsCount: Long,
        tileDataTemp: File,
        tileDataLength: Long,
    ): Long {
        val compression = if (template.internalCompression in listOf(PMTILES_COMPRESSION_NONE, PMTILES_COMPRESSION_GZIP)) {
            template.internalCompression
        } else {
            PMTILES_COMPRESSION_GZIP
        }
        var rootBytes = serializeDirectory(entries, compression)
        var leafBytes = ByteArray(0)
        val maxRootBytes = MAX_INITIAL_RANGE - PMTILES_HEADER_SIZE
        if (rootBytes.size > maxRootBytes) {
            val leafSize = 4096
            val rootEntries = mutableListOf<PmTilesDirEntry>()
            val leafStream = ByteArrayOutputStream()
            var leafOffset = 0L
            for (chunk in entries.chunked(leafSize)) {
                val encodedLeaf = serializeDirectory(chunk, compression)
                rootEntries += PmTilesDirEntry(
                    tileId = chunk.first().tileId,
                    offset = leafOffset,
                    length = encodedLeaf.size,
                    runLength = 0,
                )
                leafStream.write(encodedLeaf)
                leafOffset += encodedLeaf.size.toLong()
            }
            rootBytes = serializeDirectory(rootEntries, compression)
            leafBytes = leafStream.toByteArray()
        }

        val rootDirOffset = PMTILES_HEADER_SIZE.toLong()
        val metadataOffset = rootDirOffset + rootBytes.size.toLong()
        val leafDirsOffset = metadataOffset + metadata.size.toLong()
        val tileDataOffset = leafDirsOffset + leafBytes.size.toLong()

        val finalHeader = PmTilesHeader(
            rootDirOffset = rootDirOffset,
            rootDirLength = rootBytes.size.toLong(),
            jsonMetadataOffset = metadataOffset,
            jsonMetadataLength = metadata.size.toLong(),
            leafDirsOffset = if (leafBytes.isNotEmpty()) leafDirsOffset else 0L,
            leafDirsLength = leafBytes.size.toLong(),
            tileDataOffset = tileDataOffset,
            tileDataLength = tileDataLength,
            addressedTilesCount = entries.sumOf { it.runLength.toLong() },
            tileEntriesCount = entries.size.toLong(),
            tileContentsCount = uniqueContentsCount,
            clustered = true,
            internalCompression = compression,
            tileCompression = template.tileCompression,
            tileType = template.tileType,
            minZoom = minZoom,
            maxZoom = maxZoom,
            bounds = bounds,
            centerZoom = ((minZoom + maxZoom) / 2).coerceIn(minZoom, maxZoom),
            center = bounds.center,
        )

        val tmpOut = File(outFile.parentFile, "${outFile.name}.tmp")
        outFile.parentFile?.mkdirs()
        FileOutputStream(tmpOut).use { fos ->
            fos.write(serializeHeader(finalHeader))
            fos.write(rootBytes)
            fos.write(metadata)
            if (leafBytes.isNotEmpty()) fos.write(leafBytes)
            tileDataTemp.inputStream().use { it.copyTo(fos) }
        }
        if (outFile.exists()) outFile.delete()
        if (!tmpOut.renameTo(outFile)) {
            tmpOut.copyTo(outFile, overwrite = true)
            tmpOut.delete()
        }
        return outFile.length()
    }
}

class PmTilesClient(
    private val client: OkHttpClient,
    private val userAgent: String,
) {
    /** Reads parts of one version of an archive, and stops if the server swaps the file on the way. */
    private inner class ArchiveReader(private val url: String) {
        private var version: String? = null

        suspend fun read(start: Long, length: Long): ByteArray {
            if (length <= 0L) return ByteArray(0)
            val (bytes, seen) = fetchRange(url, start, length)
            val first = version ?: seen.also { version = it }
            if (seen != first) throw WaylineException("The map changed while it was downloading. Try again.")
            return bytes
        }
    }

    /** The bytes, and what tells this version of the file apart from the next. */
    private suspend fun fetchRange(url: String, start: Long, length: Long): Pair<ByteArray, String> {
        val end = start + length - 1L
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", userAgent)
            .header("Range", "bytes=$start-$end")
            .build()
        return try {
            client.newCall(req).awaitPmResponse().use { response ->
                // A whole archive can be many gigabytes, so an answer that isn't the part asked for is never read.
                if (response.code == 200) throw WaylineException("This server can't send part of its map.")
                if (response.code != 206) throw WaylineException("Could not download map data (${response.code}).")
                val body = response.body?.bytes() ?: throw WaylineException("Empty response from map server.")
                val version = listOf(
                    response.header("ETag") ?: response.header("Last-Modified").orEmpty(),
                    response.header("Content-Range").orEmpty().substringAfter('/', ""),
                ).joinToString(" ")
                (if (body.size > length.toInt()) body.copyOfRange(0, length.toInt()) else body) to version
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (known: WaylineException) {
            throw known
        } catch (_: Throwable) {
            throw WaylineException("Could not reach the map server.")
        }
    }

    private suspend fun resolvePlan(
        archive: ArchiveReader,
        bounds: Bounds,
        maxZoom: Int,
    ): ResolvedExtractPlan {
        val headChunk = archive.read(0L, 16_384L)
        val header = PmTiles.parseHeader(headChunk)
        val effectiveMin = header.minZoom
        val effectiveMax = minOf(header.maxZoom, maxOf(header.minZoom, maxZoom))
        val targets = PmTiles.targetTileIds(bounds, effectiveMin, effectiveMax)

        suspend fun readArchiveSlice(offset: Long, length: Int): ByteArray {
            val end = offset + length
            if (end <= headChunk.size) {
                return headChunk.copyOfRange(offset.toInt(), end.toInt())
            }
            return archive.read(offset, length.toLong())
        }

        val rootRaw = readArchiveSlice(header.rootDirOffset, header.rootDirLength.toInt())
        val rootEntries = PmTiles.parseDirectory(rootRaw, header.internalCompression)
        val leafCache = HashMap<Long, List<PmTilesDirEntry>>()

        val matched = ArrayList<Pair<Long, PmTiles.ChunkRange>>()
        for (targetId in targets) {
            val rootEntry = PmTiles.findEntry(rootEntries, targetId) ?: continue
            val tileEntry = if (rootEntry.runLength == 0) {
                val leaf = leafCache.getOrPut(rootEntry.offset) {
                    val leafRaw = readArchiveSlice(header.leafDirsOffset + rootEntry.offset, rootEntry.length)
                    PmTiles.parseDirectory(leafRaw, header.internalCompression)
                }
                PmTiles.findEntry(leaf, targetId)?.takeIf { it.runLength > 0 } ?: continue
            } else {
                rootEntry
            }
            matched += targetId to PmTiles.ChunkRange(tileEntry.offset, tileEntry.length)
        }

        val uniqueChunks = HashSet<PmTiles.ChunkRange>()
        for ((_, chunk) in matched) uniqueChunks += chunk
        val sortedUnique = uniqueChunks.sortedBy { it.startOffset }
        val totalTileBytes = sortedUnique.sumOf { it.length.toLong() }

        return ResolvedExtractPlan(
            header = header,
            minZoom = effectiveMin,
            maxZoom = effectiveMax,
            matchedTiles = matched,
            uniqueChunks = sortedUnique,
            estimatedBytes = header.jsonMetadataLength + totalTileBytes + 16_384L,
        )
    }

    suspend fun estimate(
        archiveUrl: String,
        bounds: Bounds,
        maxZoom: Int,
    ): PmTilesEstimate {
        val plan = resolvePlan(ArchiveReader(archiveUrl), bounds, maxZoom)
        return PmTilesEstimate(
            tileCount = plan.matchedTiles.size,
            tileBytes = plan.estimatedBytes,
            minZoom = plan.minZoom,
            maxZoom = plan.maxZoom,
        )
    }

    suspend fun downloadExtract(
        archiveUrl: String,
        bounds: Bounds,
        outFile: File,
        maxZoom: Int,
        partFile: File? = null,
        resumeStateFile: File? = null,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): PmTilesExtractResult {
        val archive = ArchiveReader(archiveUrl)
        val plan = resolvePlan(archive, bounds, maxZoom)
        val metadata = if (plan.header.jsonMetadataLength > 0L) {
            archive.read(plan.header.jsonMetadataOffset, plan.header.jsonMetadataLength)
        } else {
            ByteArray(0)
        }

        val uniqueTotalBytes = plan.uniqueChunks.sumOf { it.length.toLong() }.coerceAtLeast(1L)
        val batches = PmTiles.coalesce(plan.uniqueChunks)

        outFile.parentFile?.mkdirs()
        val resumable = partFile != null && resumeStateFile != null
        val tileDataTemp = partFile ?: File.createTempFile("pmtiles_extract_", ".tmp", outFile.parentFile ?: File("."))
        val remappedOffset = HashMap<PmTiles.ChunkRange, Long>(plan.uniqueChunks.size)
        var writtenDataLength = 0L
        var startBatchIndex = 0

        if (resumable && tileDataTemp.exists() && resumeStateFile!!.exists()) {
            val saved = PmTilesResumeState.decode(resumeStateFile.readText())
            if (saved != null &&
                saved.matches(archiveUrl, bounds, maxZoom) &&
                saved.nextBatchIndex in 0..batches.size &&
                tileDataTemp.length() == saved.writtenDataLength
            ) {
                var offsetCheck = 0L
                for (i in 0 until saved.nextBatchIndex) {
                    for (chunk in batches[i].chunks) {
                        remappedOffset[chunk] = offsetCheck
                        offsetCheck += chunk.length.toLong()
                    }
                }
                if (offsetCheck == saved.writtenDataLength) {
                    writtenDataLength = saved.writtenDataLength
                    startBatchIndex = saved.nextBatchIndex
                } else {
                    remappedOffset.clear()
                }
            }
        }

        if (startBatchIndex == 0 && resumable) {
            tileDataTemp.parentFile?.mkdirs()
            tileDataTemp.delete()
            resumeStateFile?.delete()
        }

        onProgress(writtenDataLength.coerceAtMost(uniqueTotalBytes), uniqueTotalBytes)

        var assembled = false
        try {
            FileOutputStream(tileDataTemp, startBatchIndex > 0).use { dataOut ->
                for (batchIdx in startBatchIndex until batches.size) {
                    val batch = batches[batchIdx]
                    val fetchStart = plan.header.tileDataOffset + batch.start
                    val fetchLen = batch.endInclusive - batch.start + 1L
                    val batchBytes = archive.read(fetchStart, fetchLen)
                    for (chunk in batch.chunks) {
                        val relStart = (chunk.startOffset - batch.start).toInt()
                        val relEnd = relStart + chunk.length
                        if (relStart < 0 || relEnd > batchBytes.size) {
                            throw WaylineException("Incomplete tile range received from server.")
                        }
                        remappedOffset[chunk] = writtenDataLength
                        dataOut.write(batchBytes, relStart, chunk.length)
                        writtenDataLength += chunk.length.toLong()
                    }
                    dataOut.flush()
                    if (resumable) {
                        val nextState = PmTilesResumeState(
                            archiveUrl = archiveUrl,
                            west = bounds.west,
                            south = bounds.south,
                            east = bounds.east,
                            north = bounds.north,
                            maxZoom = maxZoom,
                            nextBatchIndex = batchIdx + 1,
                            writtenDataLength = writtenDataLength,
                        )
                        val tmpState = File(resumeStateFile!!.parentFile ?: File("."), "${resumeStateFile.name}.tmp")
                        tmpState.writeText(PmTilesResumeState.encode(nextState))
                        if (resumeStateFile.exists()) resumeStateFile.delete()
                        if (!tmpState.renameTo(resumeStateFile)) {
                            tmpState.copyTo(resumeStateFile, overwrite = true)
                            tmpState.delete()
                        }
                    }
                    onProgress(writtenDataLength.coerceAtMost(uniqueTotalBytes), uniqueTotalBytes)
                }
            }

            // RLE-compact consecutive matching tileIds that point to the same tile blob.
            val dirEntries = ArrayList<PmTilesDirEntry>(plan.matchedTiles.size)
            for ((tileId, oldChunk) in plan.matchedTiles) {
                val newOff = remappedOffset[oldChunk] ?: continue
                val prev = dirEntries.lastOrNull()
                if (prev != null &&
                    prev.offset == newOff &&
                    prev.length == oldChunk.length &&
                    prev.tileId + prev.runLength == tileId
                ) {
                    dirEntries[dirEntries.lastIndex] = prev.copy(runLength = prev.runLength + 1)
                } else {
                    dirEntries += PmTilesDirEntry(tileId, newOff, oldChunk.length, runLength = 1)
                }
            }

            val size = PmTiles.writeArchiveFile(
                outFile = outFile,
                template = plan.header,
                bounds = bounds,
                minZoom = plan.minZoom,
                maxZoom = plan.maxZoom,
                metadata = metadata,
                entries = dirEntries,
                uniqueContentsCount = plan.uniqueChunks.size.toLong(),
                tileDataTemp = tileDataTemp,
                tileDataLength = writtenDataLength,
            )
            assembled = true

            return PmTilesExtractResult(
                tileCount = plan.matchedTiles.size,
                sizeBytes = size,
                minZoom = plan.minZoom,
                maxZoom = plan.maxZoom,
                tileCompression = plan.header.tileCompression,
            )
        } finally {
            if (!resumable || assembled) {
                tileDataTemp.delete()
                resumeStateFile?.delete()
            }
        }
    }

    private class ResolvedExtractPlan(
        val header: PmTilesHeader,
        val minZoom: Int,
        val maxZoom: Int,
        val matchedTiles: List<Pair<Long, PmTiles.ChunkRange>>,
        val uniqueChunks: List<PmTiles.ChunkRange>,
        val estimatedBytes: Long,
    )
}

@Serializable
data class PmTilesResumeState(
    val archiveUrl: String,
    val west: Double,
    val south: Double,
    val east: Double,
    val north: Double,
    val maxZoom: Int,
    val nextBatchIndex: Int,
    val writtenDataLength: Long,
) {
    fun matches(url: String, bounds: Bounds, zoom: Int): Boolean =
        archiveUrl == url &&
            west == bounds.west &&
            south == bounds.south &&
            east == bounds.east &&
            north == bounds.north &&
            maxZoom == zoom

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        fun encode(state: PmTilesResumeState): String = json.encodeToString(state)

        fun decode(raw: String): PmTilesResumeState? =
            runCatching { json.decodeFromString<PmTilesResumeState>(raw) }.getOrNull()
    }
}

private suspend fun Call.awaitPmResponse(): Response = suspendCancellableCoroutine { cont ->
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
