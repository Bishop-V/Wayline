package io.github.bishop_v.wayline.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files

class PmTilesTest {
    @Test
    fun hilbertCurveIsBijectiveAcrossZoomsZeroToFour() {
        for (z in 0..4) {
            val n = 1L shl z
            val seen = HashSet<Long>()
            for (x in 0 until n) {
                for (y in 0 until n) {
                    val id = PmTiles.zxyToTileId(z, x, y)
                    assertTrue("Duplicate tileId at z=$z", seen.add(id))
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
            assertEquals("zxyToTileId($z,$x,$y)", expectedId, PmTiles.zxyToTileId(z, x, y))
            assertEquals("tileIdToZxy($expectedId)", PmTilesZxy(z, x, y), PmTiles.tileIdToZxy(expectedId))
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
                assertEquals(listOf("Louvre Cafe", "Bistro Seine"), extractedPlaces.map { it.name })
                assertTrue(extractedPlaces.none { it.name == "Ueno Park" })
            } finally {
                outDir.deleteRecursively()
            }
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
