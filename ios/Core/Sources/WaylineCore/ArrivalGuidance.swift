import Foundation

public enum ArrivalEntranceKind: Equatable, Sendable {
    case main
    case secondary
}

public struct ArrivalEntrance: Equatable, Sendable {
    public var point: LonLat
    public var kind: ArrivalEntranceKind
    public var label: String?
    public var access: String?

    public init(point: LonLat, kind: ArrivalEntranceKind, label: String? = nil, access: String? = nil) {
        self.point = point
        self.kind = kind
        self.label = label
        self.access = access
    }
}

public struct ArrivalParking: Equatable, Sendable, Identifiable {
    public var id: String
    public var point: LonLat
    public var name: String?
    public var distanceMetres: Int
    public var polygon: [LonLat]?

    public init(id: String, point: LonLat, name: String? = nil, distanceMetres: Int, polygon: [LonLat]? = nil) {
        self.id = id
        self.point = point
        self.name = name
        self.distanceMetres = distanceMetres
        self.polygon = polygon
    }
}

public struct ArrivalGuidance: Equatable, Sendable {
    public var destination: LonLat
    public var building: [LonLat]?
    public var entrances: [ArrivalEntrance]
    public var parking: [ArrivalParking]

    public var hasData: Bool { !entrances.isEmpty || !parking.isEmpty }

    public init(
        destination: LonLat,
        building: [LonLat]? = nil,
        entrances: [ArrivalEntrance] = [],
        parking: [ArrivalParking] = []
    ) {
        self.destination = destination
        self.building = building
        self.entrances = entrances
        self.parking = parking
    }
}

/// Pure arrival guidance extraction mirroring `src/arrival.ts` for any city.
/// Extracts the destination building outline, mapped OSM entrances, and nearby public parking
/// lots from an OpenStreetMap `/api/0.6/map.json` response.
public enum ArrivalGuidanceRules {
    public static let approachMetres = 350.0
    public static let leaveMetres = 100.0
    public static let parkingRadiusMetres = 250.0
    public static let maxParking = 5
    public static let buildingSearchRadiusMetres = 35.0
    public static let nearEntranceRadiusMetres = 25.0

    private static let excludedParkingAccess: Set<String> = [
        "private", "no", "customers", "residents", "permit", "delivery",
        "agricultural", "forestry", "employees", "students", "members", "disabled",
    ]

    private static let ignoredEntranceKinds: Set<String> = ["no", "emergency", "service"]

    /// Whether to show arrival details this far out. Hysteresis prevents flickering at the edge.
    public static func nearArrival(remainingMetres: Double, showing: Bool) -> Bool {
        remainingMetres <= approachMetres + (showing ? leaveMetres : 0.0)
    }

    public static func isPublicParking(_ tags: [String: String]) -> Bool {
        guard tags["amenity"] == "parking" else { return false }
        if let access = tags["access"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           !access.isEmpty, excludedParkingAccess.contains(access) {
            return false
        }
        return true
    }

    public static func pointInRing(_ point: LonLat, ring: [LonLat]) -> Bool {
        guard ring.count >= 3 else { return false }
        var inside = false
        var j = ring.count - 1
        for i in 0..<ring.count {
            let xi = ring[i].lon
            let yi = ring[i].lat
            let xj = ring[j].lon
            let yj = ring[j].lat
            let denom = (yj - yi) == 0 ? 1e-12 : (yj - yi)
            let intersects = (yi > point.lat) != (yj > point.lat) &&
                point.lon < ((xj - xi) * (point.lat - yi)) / denom + xi
            if intersects { inside.toggle() }
            j = i
        }
        return inside
    }

    private static func pointToSegmentDistance(_ point: LonLat, _ a: LonLat, _ b: LonLat) -> Double {
        let cosLat = cos(point.lat * .pi / 180.0)
        let ax = (a.lon - point.lon) * cosLat
        let ay = a.lat - point.lat
        let bx = (b.lon - point.lon) * cosLat
        let by = b.lat - point.lat
        let dx = bx - ax
        let dy = by - ay
        let lengthSq = dx * dx + dy * dy
        let t = lengthSq > 0 ? max(0.0, min(1.0, -(ax * dx + ay * dy) / lengthSq)) : 0.0
        let projected = LonLat(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t)
        return NavigationCore.distance(point, projected)
    }

    public static func distanceToRing(_ point: LonLat, ring: [LonLat]) -> Double {
        guard ring.count >= 3 else { return .infinity }
        if pointInRing(point, ring: ring) { return 0.0 }
        var best = Double.infinity
        for i in 1..<ring.count {
            best = min(best, pointToSegmentDistance(point, ring[i - 1], ring[i]))
        }
        return best
    }

    public static func boundingBox(destination: LonLat, includeParking: Bool) -> Bounds {
        let radius = includeParking ? parkingRadiusMetres + 35.0 : 80.0
        let dLat = radius / 111_320.0
        let dLon = dLat / max(0.2, cos(destination.lat * .pi / 180.0))
        return Bounds(
            west: destination.lon - dLon,
            south: destination.lat - dLat,
            east: destination.lon + dLon,
            north: destination.lat + dLat
        )
    }

    private static func ringCenter(_ ring: [LonLat]) -> LonLat {
        let unique = (ring.count > 1 && ring.first == ring.last) ? Array(ring.dropLast()) : ring
        let count = Double(max(1, unique.count))
        return LonLat(
            unique.reduce(0.0) { $0 + $1.lon } / count,
            unique.reduce(0.0) { $0 + $1.lat } / count
        )
    }

    private static func ringSpan(_ ring: [LonLat]) -> Double {
        var minLon = Double.infinity
        var maxLon = -Double.infinity
        var minLat = Double.infinity
        var maxLat = -Double.infinity
        for pt in ring {
            minLon = min(minLon, pt.lon)
            maxLon = max(maxLon, pt.lon)
            minLat = min(minLat, pt.lat)
            maxLat = max(maxLat, pt.lat)
        }
        return (maxLon - minLon) * (maxLat - minLat)
    }

    private static func closedRing(nodeIds: [Int64], nodes: [Int64: LonLat]) -> [LonLat]? {
        guard nodeIds.count >= 3 else { return nil }
        var points: [LonLat] = []
        points.reserveCapacity(nodeIds.count + 1)
        for id in nodeIds {
            guard let pt = nodes[id] else { return nil }
            points.append(pt)
        }
        if let first = points.first, let last = points.last, first != last {
            points.append(first)
        }
        return points.count >= 4 ? points : nil
    }

    private struct BuildingMatch {
        let nodeIds: Set<Int64>
        let ring: [LonLat]
        let dist: Double
        let span: Double
    }

    public static func extract(
        elements: [OsmElement],
        destination: LonLat,
        includeParking: Bool,
        parkingRadius: Double = parkingRadiusMetres
    ) -> ArrivalGuidance? {
        var nodes: [Int64: LonLat] = [:]
        var nodeTags: [Int64: [String: String]] = [:]
        for item in elements where item.type == "node" {
            guard let lon = item.lon, let lat = item.lat else { continue }
            nodes[item.id] = LonLat(lon, lat)
            if !item.tags.isEmpty { nodeTags[item.id] = item.tags }
        }

        var bestBuilding: BuildingMatch?
        var parkingCandidates: [ArrivalParking] = []

        for item in elements where item.type == "way" {
            guard let ring = closedRing(nodeIds: item.nodes, nodes: nodes) else { continue }
            if let buildingTag = item.tags["building"], !buildingTag.isEmpty, buildingTag != "no" {
                let dist = distanceToRing(destination, ring: ring)
                let span = ringSpan(ring)
                let closer: Bool
                if let current = bestBuilding {
                    closer = dist < current.dist - 0.5 || (abs(dist - current.dist) <= 0.5 && span < current.span)
                } else {
                    closer = true
                }
                if dist <= buildingSearchRadiusMetres && closer {
                    bestBuilding = BuildingMatch(nodeIds: Set(item.nodes), ring: ring, dist: dist, span: span)
                }
            }
            if includeParking && isPublicParking(item.tags) {
                let dist = distanceToRing(destination, ring: ring)
                if dist <= parkingRadius {
                    let name = item.tags["name"]?.trimmingCharacters(in: .whitespacesAndNewlines)
                    parkingCandidates.append(
                        ArrivalParking(
                            id: "way/\(item.id)",
                            point: ringCenter(ring),
                            name: name?.isEmpty == false ? name : nil,
                            distanceMetres: Int(dist.rounded()),
                            polygon: ring
                        )
                    )
                }
            }
        }

        if includeParking {
            for item in elements where item.type == "node" && isPublicParking(item.tags) {
                guard let pt = nodes[item.id] else { continue }
                let dist = NavigationCore.distance(destination, pt)
                if dist <= parkingRadius {
                    let name = item.tags["name"]?.trimmingCharacters(in: .whitespacesAndNewlines)
                    parkingCandidates.append(
                        ArrivalParking(
                            id: "node/\(item.id)",
                            point: pt,
                            name: name?.isEmpty == false ? name : nil,
                            distanceMetres: Int(dist.rounded())
                        )
                    )
                }
            }
        }

        let buildingNodeIds = bestBuilding?.nodeIds
        var onBuildingEntrances: [ArrivalEntrance] = []
        var nearEntrances: [ArrivalEntrance] = []

        for (id, tags) in nodeTags {
            guard let rawEntrance = tags["entrance"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                  !rawEntrance.isEmpty, !ignoredEntranceKinds.contains(rawEntrance),
                  let pt = nodes[id]
            else { continue }
            let rawName = tags["name"]?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawRef = tags["ref"]?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawAccess = tags["access"]?.trimmingCharacters(in: .whitespacesAndNewlines)
            let label = (rawName?.isEmpty == false ? rawName : nil) ?? (rawRef?.isEmpty == false ? rawRef : nil)
            let entry = ArrivalEntrance(
                point: pt,
                kind: rawEntrance == "main" ? .main : .secondary,
                label: label,
                access: rawAccess?.isEmpty == false ? rawAccess : nil
            )
            if let buildingNodeIds, buildingNodeIds.contains(id) {
                onBuildingEntrances.append(entry)
            } else if buildingNodeIds == nil && NavigationCore.distance(destination, pt) <= nearEntranceRadiusMetres {
                nearEntrances.append(entry)
            }
        }

        let chosenEntrances = onBuildingEntrances.isEmpty ? nearEntrances : onBuildingEntrances
        let entrances = chosenEntrances.sorted { a, b in
            if a.kind != b.kind { return a.kind == .main }
            return NavigationCore.distance(destination, a.point) < NavigationCore.distance(destination, b.point)
        }

        let parking = Array(parkingCandidates.sorted { $0.distanceMetres < $1.distanceMetres }.prefix(maxParking))

        if entrances.isEmpty && parking.isEmpty { return nil }

        return ArrivalGuidance(
            destination: destination,
            building: entrances.isEmpty ? nil : bestBuilding?.ring,
            entrances: entrances,
            parking: parking
        )
    }

    public static func bestWalkTarget(guidance: ArrivalGuidance?, fallback: LonLat) -> LonLat {
        let main = guidance?.entrances.first { $0.kind == .main }
        return main?.point ?? guidance?.entrances.first?.point ?? fallback
    }
}
