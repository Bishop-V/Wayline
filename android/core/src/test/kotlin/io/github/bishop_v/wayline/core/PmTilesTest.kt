package io.github.bishop_v.wayline.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class PmTilesTest {
    @Test
    fun hilbertCurveIsBijectiveAcrossZoomsZeroToFour() {
        for (z in 0..4) {
            val n = 1L shl z
            val seen = HashSet<Long>()
            for (x in 0 until n) {
                for (y in 0 until n) {
                    val id = PmTiles.zxyToTileId(z, x, y)
                    assertTrue(seen.add(id), "Duplicate tileId at z=$z")
                    val zxy = PmTiles.tileIdToZxy(id)
                    assertEquals(PmTilesZxy(z, x, y), zxy)
                }
            }
        }
    }

    @Test
    fun matchesOfficialPmTilesHilbertReferenceVectors() {
        val vectors = listOf(
            Triple(0, 0L, 0L) to 0L,
            Triple(1, 0L, 0L) to 1L,
            Triple(1, 0L, 1L) to 2L,
            Triple(1, 1L, 1L) to 3L,
            Triple(1, 1L, 0L) to 4L,
            Triple(2, 0L, 0L) to 5L,
            Triple(2, 1L, 0L) to 6L,
            Triple(2, 2L, 1L) to 18L,
            Triple(2, 3L, 3L) to 15L,
            Triple(3, 5L, 2L) to 76L,
            Triple(10, 187L, 341L) to 576457L,
            Triple(14, 2999L, 5461L) to 147573209L,
        )
        for ((zxy, expectedId) in vectors) {
            val (z, x, y) = zxy
            assertEquals(expectedId, PmTiles.zxyToTileId(z, x, y), "zxyToTileId($z,$x,$y)")
            assertEquals(PmTilesZxy(z, x, y), PmTiles.tileIdToZxy(expectedId), "tileIdToZxy($expectedId)")
        }
    }

    @Test
    fun estimatesAndExtractsAreaAnywhereViaHttpRange() = runBlocking {
        // Build a synthetic PMTiles archive containing tiles for both Paris (2.35, 48.85) and Tokyo (139.75, 35.68).
        val parisBounds = Bounds(west = 2.25, south = 48.80, east = 2.45, north = 48.90)
        val tokyoBounds = Bounds(west = 139.65, south = 35.60, east = 139.85, north = 35.75)

        val parisZ10 = tileIdForCenter(10, parisBounds.center)
        val parisZ12 = tileIdForCenter(12, parisBounds.center)
        val tokyoZ12 = tileIdForCenter(12, tokyoBounds.center)

        val parisTile0 = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "Louvre Cafe", "cafe", 2048, 2048, featureId = 10),
            PMTILES_COMPRESSION_GZIP,
        )
        val parisTile1 = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "Bistro Seine", "restaurant", 2048, 2048, featureId = 11),
            PMTILES_COMPRESSION_GZIP,
        )
        val tokyoTile = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "Ueno Park", "park", 2048, 2048, featureId = 20),
            PMTILES_COMPRESSION_GZIP,
        )

        val tileMap = sortedMapOf(
            parisZ10 to parisTile0,
            parisZ12 to parisTile1,
            tokyoZ12 to tokyoTile,
        )
        val sourceArchiveBytes = buildSyntheticArchive(tileMap, Bounds(-180.0, -85.0, 180.0, 85.0), 0, 12)

        MockWebServer().use { server ->
            val rangeRequests = mutableListOf<String>()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val range = request.getHeader("Range") ?: ""
                    rangeRequests += range
                    val match = Regex("bytes=(\\d+)-(\\d+)").matchEntire(range)
                        ?: return MockResponse().setResponseCode(200).setBody(Buffer().write(sourceArchiveBytes))
                    val start = match.groupValues[1].toInt()
                    val end = minOf(sourceArchiveBytes.size - 1, match.groupValues[2].toInt())
                    if (start >= sourceArchiveBytes.size) return MockResponse().setResponseCode(416)
                    val slice = sourceArchiveBytes.copyOfRange(start, end + 1)
                    return MockResponse()
                        .setResponseCode(206)
                        .setHeader("Content-Range", "bytes $start-$end/${sourceArchiveBytes.size}")
                        .setBody(Buffer().write(slice))
                }
            }

            val client = PmTilesClient(OkHttpClient(), "Wayline-Test")
            val url = server.url("/maps/world.pmtiles").toString()

            val estimate = client.estimate(url, parisBounds, maxZoom = 14)
            assertEquals(2, estimate.tileCount)
            assertEquals(12, estimate.maxZoom)
            assertTrue(estimate.tileBytes > 0L)

            val outDir = Files.createTempDirectory("pmtiles-test").toFile()
            try {
                val extractFile = File(outDir, "paris.pmtiles")
                val result = client.downloadExtract(url, parisBounds, extractFile, maxZoom = 14)
                assertEquals(2, result.tileCount)
                assertTrue(extractFile.exists())
                assertTrue(rangeRequests.all { it.startsWith("bytes=") })

                // Verify extracted archive contains only Paris places, not Tokyo.
                val extractedPlaces = MvtPlaceExtractor.extractFromArchive(extractFile, parisBounds)
                assertEquals(listOf("Bistro Seine", "Louvre Cafe"), extractedPlaces.map { it.name })
                assertTrue(extractedPlaces.none { it.name == "Ueno Park" })
            } finally {
                outDir.deleteRecursively()
            }
        }
    }

    @Test
    fun keepsOnePlacePerFeatureAndNamesTheFontFilesItNeeds() {
        val area = Bounds(west = 105.80, south = 21.00, east = 105.90, north = 21.06)
        val spot = area.center
        // The same feature as the tiles of three zooms have it, further off its spot in the wider ones.
        fun tile(z: Int, shift: Int, name: String, id: Long): Pair<Long, ByteArray> {
            val (xs, ys) = PmTiles.tileRangeForBounds(z, Bounds(spot.lon, spot.lat, spot.lon, spot.lat))
            return PmTiles.zxyToTileId(z, xs.first, ys.first) to
                PmTiles.compress(MvtPlaceExtractor.encodeSinglePointTile("pois", name, "cafe", 2048 + shift, 2048, featureId = id), PMTILES_COMPRESSION_GZIP)
        }
        val archive = buildSyntheticArchive(
            mapOf(tile(13, 300, "Phở Thìn", 7), tile(14, 60, "Phở Thìn", 7), tile(15, 0, "Phở Thìn", 7), tile(12, 0, "Hồ Gươm", 7)),
            area, 12, 15,
        )
        val file = Files.createTempFile("places", ".pmtiles").toFile()
        try {
            file.writeBytes(archive)
            val found = MvtPlaceExtractor.readArchive(file, area)
            assertEquals(listOf("Phở Thìn", "Hồ Gươm"), found.places.map { it.name })
            assertEquals(2, found.places.map { it.id }.toSet().size, "Two places share an id")
            val (xs, _) = PmTiles.tileRangeForBounds(15, Bounds(spot.lon, spot.lat, spot.lon, spot.lat))
            assertEquals((xs.first + 0.5) / 32768 * 360 - 180, found.places[0].point.lon, 1e-9)
            // Vietnamese letters are in a block of their own, far from the Latin ones.
            assertEquals(setOf(0x0, 0x100, 0x1E00), found.glyphRanges)
            assertEquals(false, found.devanagari)
        } finally {
            file.delete()
        }
    }

    @Test
    fun stopsWhenTheArchiveChangesOrTheServerIgnoresRanges() = runBlocking {
        val area = Bounds(west = 2.25, south = 48.80, east = 2.45, north = 48.90)
        val tile = PmTiles.compress(MvtPlaceExtractor.encodeSinglePointTile("pois", "Louvre Cafe", "cafe", 2048, 2048), PMTILES_COMPRESSION_GZIP)
        val archive = buildSyntheticArchive(mapOf(tileIdForCenter(12, area.center) to tile), area, 12, 12)
        val outDir = Files.createTempDirectory("pmtiles-swap").toFile()
        MockWebServer().use { server ->
            var asked = 0
            var ranges = true
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (!ranges) return MockResponse().setBody(Buffer().write(archive))
                    val (start, end) = request.getHeader("Range")!!.removePrefix("bytes=").split("-").map { it.toInt() }
                    asked++
                    return MockResponse().setResponseCode(206)
                        .setHeader("Last-Modified", if (asked == 1) "Tue, 22 Dec 2026 08:00:00 GMT" else "Wed, 23 Dec 2026 08:00:00 GMT")
                        .setBody(Buffer().write(archive.copyOfRange(start, minOf(archive.size, end + 1))))
                }
            }
            val client = PmTilesClient(OkHttpClient(), "Wayline-Test")
            val url = server.url("/maps/world.pmtiles").toString()
            try {
                val swapped = assertFailsWith<WaylineException> { client.downloadExtract(url, area, File(outDir, "a.pmtiles"), maxZoom = 15) }
                assertEquals("The map changed while it was downloading. Try again.", swapped.message)
                ranges = false
                val whole = assertFailsWith<WaylineException> { client.estimate(url, area, maxZoom = 15) }
                assertEquals("This server can't send part of its map.", whole.message)
                assertEquals(0, outDir.listFiles()!!.size, "A failed download left files behind")
            } finally {
                outDir.deleteRecursively()
            }
        }
    }

    @Test
    fun extractsAcrossAntimeridian() = runBlocking {
        val fijiBounds = Bounds(west = 179.5, south = -18.5, east = -179.5, north = -16.5)
        val westTileId = tileIdForCenter(10, LonLat(179.7, -17.5))
        val eastTileId = tileIdForCenter(10, LonLat(-179.7, -17.5))
        val awayTileId = tileIdForCenter(10, LonLat(0.0, 0.0))

        val westTile = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "West Pier", "cafe", 2048, 2048, featureId = 1),
            PMTILES_COMPRESSION_GZIP,
        )
        val eastTile = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "East Wharf", "cafe", 2048, 2048, featureId = 2),
            PMTILES_COMPRESSION_GZIP,
        )
        val awayTile = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "Null Island", "park", 2048, 2048, featureId = 3),
            PMTILES_COMPRESSION_GZIP,
        )
        val archive = buildSyntheticArchive(
            sortedMapOf(westTileId to westTile, eastTileId to eastTile, awayTileId to awayTile),
            Bounds(-180.0, -85.0, 180.0, 85.0),
            0,
            10,
        )

        MockWebServer().use { server ->
            server.dispatcher = rangeDispatcher(archive)
            val client = PmTilesClient(OkHttpClient(), "Wayline-Test")
            val url = server.url("/maps/world.pmtiles").toString()
            val outDir = Files.createTempDirectory("pmtiles-antimeridian").toFile()
            try {
                val extractFile = File(outDir, "fiji.pmtiles")
                val result = client.downloadExtract(url, fijiBounds, extractFile, maxZoom = 12)
                assertEquals(2, result.tileCount)
                val places = MvtPlaceExtractor.extractFromArchive(extractFile, fijiBounds)
                assertEquals(listOf("East Wharf", "West Pier"), places.map { it.name })
            } finally {
                outDir.deleteRecursively()
            }
        }
    }

    @Test
    fun resumesInterruptedDownloadFromLastCompletedBatch() = runBlocking {
        val area = Bounds(west = 2.25, south = 48.80, east = 2.45, north = 48.90)
        val idA = tileIdForCenter(10, area.center)
        val idB = tileIdForCenter(12, area.center)
        // Put a >64 KB spacer tile between idA and idB so coalesce creates two separate batches.
        val spacerId = minOf(idA, idB) + 1L
        val orderedIds = listOf(minOf(idA, idB), spacerId, maxOf(idA, idB))
        assertTrue(orderedIds[0] < orderedIds[1] && orderedIds[1] < orderedIds[2])

        val tileA = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "Alpha Cafe", "cafe", 2048, 2048, featureId = 1),
            PMTILES_COMPRESSION_GZIP,
        )
        val spacerTile = ByteArray(70_000) { 0x42 }
        val tileB = PmTiles.compress(
            MvtPlaceExtractor.encodeSinglePointTile("pois", "Beta Bistro", "restaurant", 2048, 2048, featureId = 2),
            PMTILES_COMPRESSION_GZIP,
        )
        val archive = buildSyntheticArchive(
            linkedMapOf(orderedIds[0] to tileA, orderedIds[1] to spacerTile, orderedIds[2] to tileB),
            Bounds(-180.0, -85.0, 180.0, 85.0),
            0,
            12,
        )

        MockWebServer().use { server ->
            val recordedRanges = mutableListOf<String>()
            var failOnSecondBatch = true
            val baseDispatcher = rangeDispatcher(archive)
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val range = request.getHeader("Range") ?: ""
                    recordedRanges += range
                    val start = Regex("bytes=(\\d+)-").find(range)?.groupValues?.get(1)?.toLongOrNull() ?: 0L
                    if (failOnSecondBatch && start >= 70_000L) {
                        return MockResponse().setResponseCode(500).setBody("interrupted")
                    }
                    return baseDispatcher.dispatch(request)
                }
            }

            val client = PmTilesClient(OkHttpClient(), "Wayline-Test")
            val url = server.url("/maps/world.pmtiles").toString()
            val outDir = Files.createTempDirectory("pmtiles-resume").toFile()
            try {
                val outFile = File(outDir, "area.pmtiles")
                val partFile = File(outDir, "pending.tiles.part")
                val stateFile = File(outDir, "pending.resume.json")

                assertFailsWith<WaylineException> {
                    client.downloadExtract(url, area, outFile, maxZoom = 12, partFile = partFile, resumeStateFile = stateFile)
                }
                assertTrue(partFile.exists(), "Partial tile file should persist after interruption")
                assertTrue(stateFile.exists(), "Resume state should persist after interruption")
                val firstBatchRange = recordedRanges.first { range ->
                    val match = Regex("bytes=(\\d+)-(\\d+)").matchEntire(range) ?: return@first false
                    val start = match.groupValues[1].toLong()
                    val end = match.groupValues[2].toLong()
                    start > PMTILES_HEADER_SIZE && start < 70_000L && (end - start + 1L) > 30L
                }

                // Resume with the server healthy again.
                failOnSecondBatch = false
                recordedRanges.clear()
                val result = client.downloadExtract(url, area, outFile, maxZoom = 12, partFile = partFile, resumeStateFile = stateFile)
                assertEquals(2, result.tileCount)
                assertTrue(firstBatchRange !in recordedRanges, "Batch 1 ($firstBatchRange) should not be re-requested on resume: $recordedRanges")
                assertTrue(!partFile.exists() && !stateFile.exists(), "Resume files should be cleaned up on completion")
                val places = MvtPlaceExtractor.extractFromArchive(outFile, area)
                assertEquals(setOf("Alpha Cafe", "Beta Bistro"), places.map { it.name }.toSet())
            } finally {
                outDir.deleteRecursively()
            }
        }
    }

    private fun rangeDispatcher(sourceArchiveBytes: ByteArray): Dispatcher = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val range = request.getHeader("Range") ?: ""
            val match = Regex("bytes=(\\d+)-(\\d+)").matchEntire(range)
                ?: return MockResponse().setResponseCode(200).setBody(Buffer().write(sourceArchiveBytes))
            val start = match.groupValues[1].toInt()
            val end = minOf(sourceArchiveBytes.size - 1, match.groupValues[2].toInt())
            if (start >= sourceArchiveBytes.size) return MockResponse().setResponseCode(416)
            val slice = sourceArchiveBytes.copyOfRange(start, end + 1)
            return MockResponse()
                .setResponseCode(206)
                .setHeader("Content-Range", "bytes $start-$end/${sourceArchiveBytes.size}")
                .setBody(Buffer().write(slice))
        }
    }

    private fun tileIdForCenter(z: Int, center: LonLat): Long {
        val (xs, ys) = PmTiles.tileRangeForBounds(z, Bounds(center.lon, center.lat, center.lon, center.lat))
        return PmTiles.zxyToTileId(z, xs.first, ys.first)
    }

    private fun buildSyntheticArchive(
        tilesById: Map<Long, ByteArray>,
        bounds: Bounds,
        minZoom: Int,
        maxZoom: Int,
    ): ByteArray {
        val dataOut = ByteArrayOutputStream()
        val entries = mutableListOf<PmTilesDirEntry>()
        var offset = 0L
        for ((tileId, bytes) in tilesById.toSortedMap()) {
            dataOut.write(bytes)
            entries += PmTilesDirEntry(tileId = tileId, offset = offset, length = bytes.size, runLength = 1)
            offset += bytes.size.toLong()
        }
        val dataBytes = dataOut.toByteArray()
        val rootBytes = PmTiles.serializeDirectory(entries, PMTILES_COMPRESSION_GZIP)
        val metadata = """{"name":"synthetic"}""".toByteArray(Charsets.UTF_8)
        val header = PmTilesHeader(
            rootDirOffset = PMTILES_HEADER_SIZE.toLong(),
            rootDirLength = rootBytes.size.toLong(),
            jsonMetadataOffset = (PMTILES_HEADER_SIZE + rootBytes.size).toLong(),
            jsonMetadataLength = metadata.size.toLong(),
            leafDirsOffset = 0L,
            leafDirsLength = 0L,
            tileDataOffset = (PMTILES_HEADER_SIZE + rootBytes.size + metadata.size).toLong(),
            tileDataLength = dataBytes.size.toLong(),
            addressedTilesCount = entries.size.toLong(),
            tileEntriesCount = entries.size.toLong(),
            tileContentsCount = entries.size.toLong(),
            clustered = true,
            internalCompression = PMTILES_COMPRESSION_GZIP,
            tileCompression = PMTILES_COMPRESSION_GZIP,
            tileType = PMTILES_TILE_TYPE_MVT,
            minZoom = minZoom,
            maxZoom = maxZoom,
            bounds = bounds,
            centerZoom = maxZoom,
            center = bounds.center,
        )
        return ByteArrayOutputStream().apply {
            write(PmTiles.serializeHeader(header))
            write(rootBytes)
            write(metadata)
            write(dataBytes)
        }.toByteArray()
    }
}
