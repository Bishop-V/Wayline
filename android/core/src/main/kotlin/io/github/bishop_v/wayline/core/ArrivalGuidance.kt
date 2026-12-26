package io.github.bishop_v.wayline.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class ArrivalEntranceKind {
    MAIN,
    SECONDARY,
}

data class ArrivalEntrance(
    val point: LonLat,
    val kind: ArrivalEntranceKind,
    val label: String? = null,
    val access: String? = null,
)

data class ArrivalParking(
    val id: String,
    val point: LonLat,
    val name: String? = null,
    val distanceMetres: Int,
    val polygon: List<LonLat>? = null,
)

data class ArrivalGuidance(
    val destination: LonLat,
    val building: List<LonLat>? = null,
    val entrances: List<ArrivalEntrance> = emptyList(),
    val parking: List<ArrivalParking> = emptyList(),
) {
    val hasData: Boolean
        get() = entrances.isNotEmpty() || parking.isNotEmpty()
}

/**
 * Pure arrival guidance extraction mirroring `src/arrival.ts` for any city.
 * Extracts the destination building outline, mapped OSM entrances, and nearby public parking
 * lots from an OpenStreetMap `/api/0.6/map.json` response.
 */
object ArrivalGuidanceRules {
    const val APPROACH_METRES = 350.0
    const val LEAVE_METRES = 100.0
    const val PARKING_RADIUS_METRES = 250.0
    const val MAX_PARKING = 5
    const val BUILDING_SEARCH_RADIUS_METRES = 35.0
    const val NEAR_ENTRANCE_RADIUS_METRES = 25.0

    private val excludedParkingAccess = setOf(
        "private", "no", "customers", "residents", "permit", "delivery",
        "agricultural", "forestry", "employees", "students", "members", "disabled",
    )

    private val ignoredEntranceKinds = setOf("no", "emergency", "service")

    /** Whether to show arrival details this far out. Hysteresis prevents flickering at the edge. */
    fun nearArrival(remainingMetres: Double, showing: Boolean): Boolean =
        remainingMetres <= APPROACH_METRES + if (showing) LEAVE_METRES else 0.0

    fun isPublicParking(tags: Map<String, String>): Boolean {
        if (tags["amenity"] != "parking") return false
        val access = tags["access"]?.trim()?.lowercase()
        if (!access.isNullOrEmpty() && access in excludedParkingAccess) return false
        return true
    }

    fun pointInRing(point: LonLat, ring: List<LonLat>): Boolean {
        if (ring.size < 3) return false
        var inside = false
        var j = ring.size - 1
        for (i in ring.indices) {
            val xi = ring[i].lon
            val yi = ring[i].lat
            val xj = ring[j].lon
            val yj = ring[j].lat
            val intersects = (yi > point.lat) != (yj > point.lat) &&
                point.lon < ((xj - xi) * (point.lat - yi)) / (if (yj - yi == 0.0) 1e-12 else yj - yi) + xi
            if (intersects) inside = !inside
            j = i
        }
        return inside
    }

    private fun pointToSegmentDistance(point: LonLat, a: LonLat, b: LonLat): Double {
        val cosLat = cos(point.lat * PI / 180.0)
        val ax = (a.lon - point.lon) * cosLat
        val ay = a.lat - point.lat
        val bx = (b.lon - point.lon) * cosLat
        val by = b.lat - point.lat
        val dx = bx - ax
        val dy = by - ay
        val lengthSq = dx * dx + dy * dy
        val t = if (lengthSq > 0.0) max(0.0, min(1.0, -(ax * dx + ay * dy) / lengthSq)) else 0.0
        val projected = LonLat(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t)
        return NavigationCore.distance(point, projected)
    }

    fun distanceToRing(point: LonLat, ring: List<LonLat>): Double {
        if (ring.size < 3) return Double.POSITIVE_INFINITY
        if (pointInRing(point, ring)) return 0.0
        var best = Double.POSITIVE_INFINITY
        for (i in 1 until ring.size) {
            best = min(best, pointToSegmentDistance(point, ring[i - 1], ring[i]))
        }
        return best
    }

    fun boundingBox(destination: LonLat, includeParking: Boolean): Bounds {
        val radius = if (includeParking) PARKING_RADIUS_METRES + 35.0 else 80.0
        val dLat = radius / 111_320.0
        val dLon = dLat / max(0.2, cos(destination.lat * PI / 180.0))
        return Bounds(
            west = destination.lon - dLon,
            south = destination.lat - dLat,
            east = destination.lon + dLon,
            north = destination.lat + dLat,
        )
    }

    private fun ringCenter(ring: List<LonLat>): LonLat {
        val unique = if (ring.size > 1 && ring.first() == ring.last()) ring.dropLast(1) else ring
        val count = max(1, unique.size)
        return LonLat(
            unique.sumOf { it.lon } / count,
            unique.sumOf { it.lat } / count,
        )
    }

    private fun ringSpan(ring: List<LonLat>): Double {
        var minLon = Double.POSITIVE_INFINITY
        var maxLon = Double.NEGATIVE_INFINITY
        var minLat = Double.POSITIVE_INFINITY
        var maxLat = Double.NEGATIVE_INFINITY
        for (pt in ring) {
            minLon = min(minLon, pt.lon)
            maxLon = max(maxLon, pt.lon)
            minLat = min(minLat, pt.lat)
            maxLat = max(maxLat, pt.lat)
        }
        return (maxLon - minLon) * (maxLat - minLat)
    }

    private fun closedRing(nodeIds: List<Long>, nodes: Map<Long, LonLat>): List<LonLat>? {
        if (nodeIds.size < 3) return null
        val points = ArrayList<LonLat>(nodeIds.size + 1)
        for (id in nodeIds) {
            val pt = nodes[id] ?: return null
            points.add(pt)
        }
        if (points.first() != points.last()) points.add(points.first())
        return if (points.size >= 4) points else null
    }

    private data class BuildingMatch(
        val nodeIds: Set<Long>,
        val ring: List<LonLat>,
        val dist: Double,
        val span: Double,
    )

    fun extract(
        elements: List<OsmElement>,
        destination: LonLat,
        includeParking: Boolean,
        parkingRadius: Double = PARKING_RADIUS_METRES,
    ): ArrivalGuidance? {
        val nodes = HashMap<Long, LonLat>()
        val nodeTags = HashMap<Long, Map<String, String>>()
        for (item in elements) {
            if (item.type != "node") continue
            val lon = item.lon ?: continue
            val lat = item.lat ?: continue
            nodes[item.id] = LonLat(lon, lat)
            if (item.tags.isNotEmpty()) nodeTags[item.id] = item.tags
        }

        var bestBuilding: BuildingMatch? = null
        val parkingCandidates = mutableListOf<ArrivalParking>()

        for (item in elements) {
            if (item.type != "way") continue
            val ring = closedRing(item.nodes, nodes) ?: continue
            val buildingTag = item.tags["building"]
            if (!buildingTag.isNullOrEmpty() && buildingTag != "no") {
                val dist = distanceToRing(destination, ring)
                val span = ringSpan(ring)
                val current = bestBuilding
                if (dist <= BUILDING_SEARCH_RADIUS_METRES && (
                        current == null ||
                            dist < current.dist - 0.5 ||
                            (abs(dist - current.dist) <= 0.5 && span < current.span)
                        )
                ) {
                    bestBuilding = BuildingMatch(item.nodes.toSet(), ring, dist, span)
                }
            }
            if (includeParking && isPublicParking(item.tags)) {
                val dist = distanceToRing(destination, ring)
                if (dist <= parkingRadius) {
                    parkingCandidates.add(
                        ArrivalParking(
                            id = "way/${item.id}",
                            point = ringCenter(ring),
                            name = item.tags["name"]?.takeIf { it.isNotBlank() },
                            distanceMetres = dist.roundToInt(),
                            polygon = ring,
                        ),
                    )
                }
            }
        }

        if (includeParking) {
            for (item in elements) {
                if (item.type != "node" || !isPublicParking(item.tags)) continue
                val pt = nodes[item.id] ?: continue
                val dist = NavigationCore.distance(destination, pt)
                if (dist <= parkingRadius) {
                    parkingCandidates.add(
                        ArrivalParking(
                            id = "node/${item.id}",
                            point = pt,
                            name = item.tags["name"]?.takeIf { it.isNotBlank() },
                            distanceMetres = dist.roundToInt(),
                        ),
                    )
                }
            }
        }

        val buildingNodeIds = bestBuilding?.nodeIds
        val onBuildingEntrances = mutableListOf<ArrivalEntrance>()
        val nearEntrances = mutableListOf<ArrivalEntrance>()

        for ((id, tags) in nodeTags) {
            val rawEntrance = tags["entrance"]?.trim()?.lowercase() ?: continue
            if (rawEntrance.isEmpty() || rawEntrance in ignoredEntranceKinds) continue
            val pt = nodes[id] ?: continue
            val entry = ArrivalEntrance(
                point = pt,
                kind = if (rawEntrance == "main") ArrivalEntranceKind.MAIN else ArrivalEntranceKind.SECONDARY,
                label = tags["name"]?.takeIf { it.isNotBlank() } ?: tags["ref"]?.takeIf { it.isNotBlank() },
                access = tags["access"]?.takeIf { it.isNotBlank() },
            )
            if (buildingNodeIds != null && id in buildingNodeIds) {
                onBuildingEntrances.add(entry)
            } else if (buildingNodeIds == null && NavigationCore.distance(destination, pt) <= NEAR_ENTRANCE_RADIUS_METRES) {
                nearEntrances.add(entry)
            }
        }

        val entrances = (if (onBuildingEntrances.isNotEmpty()) onBuildingEntrances else nearEntrances)
            .sortedWith(
                compareBy<ArrivalEntrance> { if (it.kind == ArrivalEntranceKind.MAIN) 0 else 1 }
                    .thenBy { NavigationCore.distance(destination, it.point) },
            )

        val parking = parkingCandidates
            .sortedBy { it.distanceMetres }
            .take(MAX_PARKING)

        if (entrances.isEmpty() && parking.isEmpty()) return null

        return ArrivalGuidance(
            destination = destination,
            building = if (entrances.isNotEmpty()) bestBuilding?.ring else null,
            entrances = entrances,
            parking = parking,
        )
    }

    fun bestWalkTarget(guidance: ArrivalGuidance?, fallback: LonLat): LonLat {
        val main = guidance?.entrances?.firstOrNull { it.kind == ArrivalEntranceKind.MAIN }
        return main?.point ?: guidance?.entrances?.firstOrNull()?.point ?: fallback
    }
}
