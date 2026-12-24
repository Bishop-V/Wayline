package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** What the layers button is set to: one map type, and any of the map details. */
data class MapLayerState(val type: String = "default", val details: Set<String> = emptySet()) {
    fun choose(type: String) = copy(type = type)

    fun toggle(detail: String) = copy(details = if (detail in details) details - detail else details + detail)

    /** The form [LayerCatalog.read] understands, to keep on the device. */
    fun saved(): String = (listOf(type) + details.sorted()).joinToString(" ")
}

/** One choice in the layers sheet, with the layers of the map style that it shows. */
@Serializable
data class LayerChoice(
    val id: String,
    val label: String,
    val credit: String? = null,
    val creditUrl: String? = null,
    val layers: List<String> = emptyList(),
) {
    /** Layers of someone else's data come from their servers. The others are part of Wayline's own map. */
    val needsInternet get() = credit != null
}

/** One step of an air quality scale. The last one has no [max]. */
@Serializable
data class AqiBand(val max: Int? = null, val label: String, val color: String)

/** Where the European air quality scale is used: runs of cells along each row, from the west and from the south. */
@Serializable
data class ScaleCells(val west: Double, val south: Double, val step: Double, val rows: List<List<Int>>) {
    fun contains(point: LonLat): Boolean {
        val row = rows.getOrNull(floor((point.lat - south) / step).toInt()) ?: return false
        val column = floor((point.lon - west) / step).toInt()
        return row.count { it <= column } % 2 == 1
    }
}

@Serializable
data class AirQualityScales(val scales: Map<String, List<AqiBand>>, val europe: ScaleCells)

/** A reading to draw on the map. */
data class AirReading(val point: LonLat, val aqi: Int, val color: String)

/** The readings for a map view, and how wide each one's glow is, in dp. */
data class AirMap(val readings: List<AirReading> = emptyList(), val radius: Double = 0.0)

/** Where to read the air quality for a map view, and how wide each reading's glow is, in dp. */
data class AirGrid(val points: List<LonLat>, val radius: Double)

/**
 * The choices behind the layers button. The list, its credits and the hidden layers in the map styles all come from
 * the web app's menu (scripts/native-style.mjs writes layers.json next to the styles).
 */
@Serializable
data class LayerCatalog(
    val types: List<LayerChoice>,
    val details: List<LayerChoice>,
    val shapes: List<String>,
    /** The style layers with names on the map, which turn white over satellite pictures. */
    val names: List<String>,
    val streetPhotoViewer: String? = null,
    val airQuality: AirQualityScales,
) {
    /** The saved choices that still exist. */
    fun read(saved: String?): MapLayerState {
        val words = saved.orEmpty().split(' ').toSet()
        return MapLayerState(
            type = types.firstOrNull { it.id in words }?.id ?: "default",
            details = details.map { it.id }.filter { it in words }.toSet(),
        )
    }

    /** What can be drawn right now: without a connection, only what the downloaded map itself holds. */
    fun usable(state: MapLayerState, online: Boolean): MapLayerState {
        if (online) return state
        return MapLayerState(details = details.filter { it.id in state.details && !it.needsInternet }.map { it.id }.toSet())
    }

    /** The choices that are on, in the menu's order. */
    fun shown(state: MapLayerState): List<LayerChoice> = types.filter { it.id == state.type } + details.filter { it.id in state.details }

    /** Whether each style layer that the menu decides about shows. Satellite pictures replace the map's own shapes. */
    fun visibility(state: MapLayerState): Map<String, Boolean> {
        val on = shown(state).flatMap { it.layers }.toSet()
        return shapes.associateWith { state.type != SATELLITE } + (types + details).flatMap { it.layers }.associateWith { it in on }
    }

    /** The page of a street photo tapped on the map. */
    fun streetPhotoLink(id: String): String? =
        streetPhotoViewer?.takeIf { photoId.matches(id) }?.let { it.substringBefore('#') + "#focus=pic&pic=" + id }

    /** European in Europe and US elsewhere, as on the web. */
    fun aqiScale(point: LonLat): String = if (airQuality.europe.contains(point)) "european" else "us"

    fun aqiBand(aqi: Int, scale: String): AqiBand = airQuality.scales.getValue(scale).first { it.max == null || aqi <= it.max }

    /** A scale's steps with the numbers they cover, such as "Fair (21–40)", and their colours. */
    fun legend(scale: String): List<Pair<String, String>> {
        var from = 0
        return airQuality.scales.getValue(scale).map { band ->
            val range = if (band.max == null) "$from+" else "$from–${band.max}"
            from = (band.max ?: 0) + 1
            "${band.label} ($range)" to band.color
        }
    }

    fun readings(points: List<LonLat>, indexes: List<AirIndexes>): List<AirReading> = points.zip(indexes).mapNotNull { (point, index) ->
        val scale = aqiScale(point)
        val aqi = (if (scale == "european") index.european_aqi else index.us_aqi) ?: return@mapNotNull null
        AirReading(point, aqi, aqiBand(aqi, scale).color)
    }

    companion object {
        const val SATELLITE = "satellite"
        const val AIR_QUALITY = "airQuality"
        const val STREET_PHOTOS = "streetPhotos"
        const val AIR_SOURCE = "wayline-layer-air"
        const val PHOTO_POINTS = "wayline-layer-street-photos-points"
        const val PHOTO_LINES = "wayline-layer-street-photos-lines"

        private val json = Json { ignoreUnknownKeys = true }
        private val photoId = Regex("[A-Za-z0-9_-]{8,64}")

        fun parse(text: String): LayerCatalog = json.decodeFromString(text)

        /** Air quality is modelled over areas this wide or wider, so readings closer together would only repeat one number. */
        private const val AIR_CELL_KM = 25.0

        /** One reading for every 180 dp of a [width] by [height] map view, and fewer up close. Mirrors src/map-layers.ts. */
        fun airGrid(view: Bounds, width: Double, height: Double): AirGrid {
            val kmPerDegree = 111.32
            val across = (view.east - view.west) * kmPerDegree * cos((view.south + view.north) / 2 * PI / 180) / AIR_CELL_KM
            val down = (view.north - view.south) * kmPerDegree / AIR_CELL_KM
            fun count(size: Double, most: Int, cells: Double) =
                max(1, min(max(2, min(most, (size / 180).roundToInt())), cells.roundToInt()))
            val columns = count(width, 7, across)
            val rows = count(height, 6, down)
            val points = (0 until rows).flatMap { row ->
                (0 until columns).map { column ->
                    val lon = view.west + (view.east - view.west) * (column + 0.5) / columns
                    val lat = view.south + (view.north - view.south) * (row + 0.5) / rows
                    LonLat((lon + 540).mod(360.0) - 180, lat.coerceIn(-85.0, 85.0))
                }
            }
            return AirGrid(points, min(width / columns, height / rows) * 0.6)
        }
    }
}
