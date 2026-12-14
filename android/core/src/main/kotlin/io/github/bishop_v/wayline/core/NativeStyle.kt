package io.github.bishop_v.wayline.core

/**
 * The app carries the web map style as JSON (npm run android:style). Its URLs point at a placeholder
 * host, and this swaps in the server's address and the current map archive.
 */
object NativeStyle {
    const val PLACEHOLDER_BASE = "https://wayline.invalid/"
    private val archiveUrl = Regex("\"pmtiles://" + Regex.escape(PLACEHOLDER_BASE) + "[^\"]*\"")

    fun resolve(styleJson: String, serverBase: String, archive: String): String {
        val base = if (serverBase.endsWith("/")) serverBase else "$serverBase/"
        return styleJson
            .replace(archiveUrl, "\"pmtiles://" + archive.replace("\\", "\\\\").replace("\"", "\\\"") + "\"")
            .replace(PLACEHOLDER_BASE, base)
    }
}
