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
    val osmId: String? = null,
    val openingHours: String? = null,
    val wheelchair: String? = null,
    val phone: String? = null,
    val website: String? = null,
    val operator: String? = null,
    val network: String? = null,
    val cuisine: String? = null,
    val checkDate: String? = null,
    val practicalDetails: PracticalDetails? = null,
    val rating: Double? = null,
    val priceLevel: Int? = null,
    val foundWorldwide: Boolean = false,
) {
    val isTransitStop: Boolean
        get() = kind in transitKinds || stopIds.isNotEmpty()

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

    fun mergeDetails(details: PlaceDetails): Place = copy(
        osmId = osmId ?: details.osmId,
        address = address ?: details.address,
        openingHours = openingHours ?: details.openingHours,
        wheelchair = wheelchair ?: details.wheelchair,
        phone = phone ?: details.phone,
        website = website ?: details.website,
        operator = operator ?: details.operator,
        network = network ?: details.network,
        cuisine = cuisine ?: details.cuisine,
        checkDate = checkDate ?: details.checkDate,
        practicalDetails = practicalDetails ?: details.practicalDetails,
    )

    companion object {
        private val transitKinds = setOf(
            "station", "stop", "bus_stop", "bus_station", "tram_stop",
            "light_rail", "railway_station", "subway_entrance", "platform",
        )

        fun droppedPin(point: LonLat, address: String? = null) = Place(
            id = "pin:" + point.toLatLonParam(),
            name = address ?: "Dropped pin",
            point = point,
            kind = "Coordinates",
            address = if (address == null) "%.5f, %.5f".format(java.util.Locale.ROOT, point.lat, point.lon) else null,
        )
    }
}
