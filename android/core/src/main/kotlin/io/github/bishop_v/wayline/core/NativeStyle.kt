package io.github.bishop_v.wayline.core

/**
 * The app carries the web map style as JSON (npm run android:style). Its URLs point at a placeholder
 * host, and this swaps in the server's address and the current map archive.
 */
object NativeStyle {
    const val PLACEHOLDER_BASE = "https://wayline.invalid/"
    private val archiveUrl = Regex("\"pmtiles://" + Regex.escape(PLACEHOLDER_BASE) + "[^\"]*\"")
    private val mapDetailsData = Regex("\"data\"\\s*:\\s*\"" + Regex.escape(PLACEHOLDER_BASE) + "maps/map-details\\.geojson\"")

    fun resolve(styleJson: String, serverBase: String, archive: String): String {
        val base = if (serverBase.endsWith("/")) serverBase else "$serverBase/"
        return styleJson
            .replace(archiveUrl, "\"pmtiles://" + archive.replace("\\", "\\\\").replace("\"", "\\\"") + "\"")
            .replace(PLACEHOLDER_BASE, base)
    }

    /** Rewrites a style JSON to read only local files (no network calls offline). */
    fun resolveOffline(styleJson: String, localArchivePath: String, localAssetsRootPath: String): String {
        val archiveUri = toFileUri(localArchivePath).trimEnd('/')
        val assetsUri = toFileUri(localAssetsRootPath).trimEnd('/') + "/"
        return styleJson
            .replace(archiveUrl, "\"pmtiles://" + archiveUri.replace("\\", "\\\\").replace("\"", "\\\"") + "\"")
            .replace(mapDetailsData, "\"data\":{\"type\":\"FeatureCollection\",\"features\":[]}")
            .replace(PLACEHOLDER_BASE, assetsUri)
    }

    private fun toFileUri(path: String): String {
        val raw = if (path.startsWith("file://")) path.removePrefix("file://") else path
        val rooted = if (raw.startsWith("/")) raw else "/$raw"
        return "file://$rooted"
    }
}
