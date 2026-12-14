package io.github.bishop_v.wayline.core

/** A place to show on the map: a search result, a map label someone tapped, or a dropped pin. */
data class Place(
    val id: String,
    val name: String,
    val point: LonLat,
    val kind: String,
    val area: String? = null,
    val address: String? = null,
    val stopIds: List<String> = emptyList(),
) {
    val kindLabel: String
        get() = when (kind) {
            "cafe" -> "Café"
            "Coordinates", "address" -> "Address"
            else -> kind.replace('_', ' ').replaceFirstChar { it.uppercase() }
        }

    /** One line under the name: what it is and where. */
    val subtitle: String
        get() = listOfNotNull(
            kindLabel.takeIf { kind != "address" && kind != "Coordinates" },
            address,
            area?.takeIf { it != address },
        ).joinToString(" · ")

    val isDroppedPin get() = id.startsWith("pin:")

    companion object {
        fun droppedPin(point: LonLat, address: String? = null) = Place(
            id = "pin:" + point.toLatLonParam(),
            name = address ?: "Dropped pin",
            point = point,
            kind = "Coordinates",
            address = if (address == null) "%.5f, %.5f".format(java.util.Locale.ROOT, point.lat, point.lon) else null,
        )
    }
}
