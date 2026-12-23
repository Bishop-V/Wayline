import Foundation

/// A message that can be shown to the person as it is.
let noRouteMessage = "No route found between these points."

public struct WaylineError: Error, LocalizedError, Equatable {
    public let message: String

    public init(_ message: String) { self.message = message }

    public var errorDescription: String? { message }
}

struct GeocodeArea: Decodable {
    var name: String?
}

struct GeocodeMatch: Decodable {
    var id: String?
    var name: String?
    var lat: Double?
    var lon: Double?
    var type: String?
    var category: String?
    var areas: [GeocodeArea]?
    var street: String?
    var houseNumber: String?
    var modes: [String]?
}

public struct DeparturePlace: Equatable, Sendable, Decodable {
    public var name: String?
    public var stopId: String?
    public var departure: String?
    public var scheduledDeparture: String?
    public var track: String?
    public var scheduledTrack: String?

    public init(name: String? = nil, stopId: String? = nil, departure: String? = nil, scheduledDeparture: String? = nil, track: String? = nil, scheduledTrack: String? = nil) {
        self.name = name
        self.stopId = stopId
        self.departure = departure
        self.scheduledDeparture = scheduledDeparture
        self.track = track
        self.scheduledTrack = scheduledTrack
    }

    public var time: String? { departure ?? scheduledDeparture }
    public var scheduled: String? { scheduledDeparture ?? departure }
    public var platform: String? { track ?? scheduledTrack }
}

public struct Departure: Equatable, Sendable, Decodable {
    public var place: DeparturePlace
    public var mode: String
    public var realTime: Bool
    public var cancelled: Bool
    public var headsign: String
    public var routeShortName: String
    public var routeColor: String?
    public var routeTextColor: String?
    public var tripId: String?

    private enum CodingKeys: String, CodingKey {
        case place, mode, realTime, cancelled, headsign, routeShortName, routeColor, routeTextColor, tripId
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        place = try values.decodeIfPresent(DeparturePlace.self, forKey: .place) ?? DeparturePlace()
        mode = try values.decodeIfPresent(String.self, forKey: .mode) ?? ""
        realTime = try values.decodeIfPresent(Bool.self, forKey: .realTime) ?? false
        cancelled = try values.decodeIfPresent(Bool.self, forKey: .cancelled) ?? false
        headsign = try values.decodeIfPresent(String.self, forKey: .headsign) ?? ""
        routeShortName = try values.decodeIfPresent(String.self, forKey: .routeShortName) ?? ""
        routeColor = try values.decodeIfPresent(String.self, forKey: .routeColor)
        routeTextColor = try values.decodeIfPresent(String.self, forKey: .routeTextColor)
        tripId = try values.decodeIfPresent(String.self, forKey: .tripId)
    }
}

struct StopTimesResponse: Decodable {
    var stopTimes: [Departure]?
}

struct OfflineAssets: Decodable {
    var files: [String]?
}

struct PlaceSummaryDto: Decodable {
    var id: String?
    var name: String?
    var kind: String?
    var lat: Double?
    var lon: Double?
    var area: String?
    var address: String?
}

struct PlacesInAreaResponse: Decodable {
    var places: [PlaceSummaryDto]?
}

struct SearchResultDto: Decodable {
    var id: String?
    var type: String?
    var name: String?
    var kind: String?
    var lat: Double?
    var lon: Double?
    var areas: [String]?
    var found_in: String?
}

struct SearchResultsResponse: Decodable {
    var results: [SearchResultDto]?
}

/// Talks to a Wayline server: the same endpoints the web and Android apps use, relative to the site's address
/// (for example https://example.org/wayline/). Every endpoint the app calls is in this file, so moving to the
/// server's own API is a change here alone.
public final class WaylineApi: @unchecked Sendable {
    public let base: URL
    private let session: URLSession
    private let userAgent: String

    public init(
        serverBase: String,
        session: URLSession = .shared,
        userAgent: String = "Wayline-iOS (+https://github.com/Bishop-V/Wayline)"
    ) {
        base = directoryURL(serverBase)!
        self.session = session
        self.userAgent = userAgent
    }

    private func getData(_ url: URL, unavailable: String) async throws -> Data {
        var request = URLRequest(url: url)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw WaylineError(unavailable)
        }
        guard let http = response as? HTTPURLResponse else { throw WaylineError(unavailable) }
        switch http.statusCode {
        case 400: throw WaylineError("The server couldn't use these places.")
        case 429: throw WaylineError("The server is busy. Try again in a moment.")
        case 200..<300:
            guard http.value(forHTTPHeaderField: "Content-Type")?.contains("json") == true else { throw WaylineError(unavailable) }
            return data
        default: throw WaylineError(unavailable)
        }
    }

    private func get<T: Decodable>(_ path: String, _ params: [(String, String)], unavailable: String) async throws -> T {
        let data = try await getData(resolve(base, path, params), unavailable: unavailable)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw WaylineError(unavailable)
        }
    }

    /// Searches addresses, places and stops near a point, as the web app's search box does.
    public func geocode(_ text: String, near: LonLat) async throws -> [Place] {
        let matches: [GeocodeMatch] = try await get(
            "api/v1/geocode",
            [("text", text), ("place", near.toLatLonParam()), ("language", "en"), ("numResults", "10")],
            unavailable: "Search is unavailable right now."
        )
        return matches.compactMap { $0.toPlace() }
    }

    /// Live suggestions while typing via `api/wayline/v1/search/suggest` (server-ranked, index-only).
    /// Falls back to `api/v1/geocode` when the v1 search module is not enabled.
    public func suggest(_ query: String, near: LonLat?, limit: Int = 5) async throws -> [Place] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let clampedLimit = min(max(limit, 1), 10)
        var params: [(String, String)] = [("q", trimmed), ("limit", String(clampedLimit))]
        if let near {
            params.append(("lat", String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), near.lat)))
            params.append(("lon", String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), near.lon)))
        }
        do {
            let response: SearchResultsResponse = try await get(
                "api/wayline/v1/search/suggest",
                params,
                unavailable: "Search is unavailable right now."
            )
            return (response.results ?? []).compactMap { $0.toPlace() }
        } catch let error as WaylineError {
            if let near { return Array(try await geocode(trimmed, near: near).prefix(clampedLimit)) }
            throw error
        }
    }

    /// Full search via `api/wayline/v1/search` (server-ranked, worldwide fallback handled server-side).
    /// Falls back to `api/v1/geocode` when the v1 search module is not enabled.
    public func search(_ query: String, near: LonLat?, category: String? = nil, limit: Int = 20) async throws -> [Place] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let cat = category?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || (cat != nil && !cat!.isEmpty) else { return [] }
        let clampedLimit = min(max(limit, 1), 20)
        var params: [(String, String)] = [("limit", String(clampedLimit))]
        if !trimmed.isEmpty { params.append(("q", trimmed)) }
        if let cat, !cat.isEmpty { params.append(("category", cat)) }
        if let near {
            params.append(("lat", String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), near.lat)))
            params.append(("lon", String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), near.lon)))
        }
        do {
            let response: SearchResultsResponse = try await get(
                "api/wayline/v1/search",
                params,
                unavailable: "Search is unavailable right now."
            )
            return (response.results ?? []).compactMap { $0.toPlace() }
        } catch let error as WaylineError {
            let fallbackQuery = trimmed.isEmpty ? (cat ?? "") : trimmed
            if let near, !fallbackQuery.isEmpty { return try await geocode(fallbackQuery, near: near) }
            throw error
        }
    }

    /// The street address at a point, when one is within 80 metres.
    public func nearbyAddress(_ point: LonLat) async throws -> String? {
        let matches: [GeocodeMatch] = try await get(
            "api/v1/reverse-geocode",
            [("place", point.toLatLonParam()), ("type", "ADDRESS"), ("numResults", "1")],
            unavailable: "Address lookup is unavailable right now."
        )
        guard let match = matches.first, let street = match.street, let number = match.houseNumber,
              let lat = match.lat, let lon = match.lon
        else { return nil }
        return approximateMeters(point, LonLat(lon, lat)) <= 80 ? "\(number) \(street)" : nil
    }

    /// Notable places near `near` from open data. Tries `api/wayline/v1/places` first and falls back to
    /// `api/v1/reverse-geocode` when the server does not serve v1 places yet.
    public func nearbyPlaces(near: LonLat, limit: Int = 10) async throws -> [Place] {
        let clampedLimit = min(max(limit, 1), 50)
        let deltaLat = 0.015
        let cosLat = max(0.2, cos(near.lat * .pi / 180.0))
        let deltaLon = 0.015 / cosLat
        let bbox = String(
            format: "%.5f,%.5f,%.5f,%.5f",
            near.lon - deltaLon,
            near.lat - deltaLat,
            near.lon + deltaLon,
            near.lat + deltaLat
        )
        let unavailable = "Nearby places are unavailable right now."
        let rawPlaces: [Place]
        do {
            let response: PlacesInAreaResponse = try await get(
                "api/wayline/v1/places",
                [("bbox", bbox), ("limit", String(clampedLimit))],
                unavailable: unavailable
            )
            rawPlaces = (response.places ?? []).compactMap { dto in
                guard let name = dto.name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      let lat = dto.lat, let lon = dto.lon, lat.isFinite, lon.isFinite
                else { return nil }
                let id = (dto.id?.isEmpty == false) ? dto.id! : "nearby:\(name):\(lon):\(lat)"
                let kind = (dto.kind?.isEmpty == false) ? dto.kind! : "place"
                let area = dto.area.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
                let address = dto.address.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || $0 == name ? nil : $0 }
                return Place(id: id, name: name, point: LonLat(lon, lat), kind: kind, area: area, address: address)
            }
        } catch is WaylineError {
            let matches: [GeocodeMatch] = try await get(
                "api/v1/reverse-geocode",
                [("place", near.toLatLonParam())],
                unavailable: unavailable
            )
            rawPlaces = matches.compactMap { $0.toPlace() }
        }
        var seen = Set<String>()
        return Array(rawPlaces.filter { seen.insert($0.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()).inserted }.prefix(clampedLimit))
    }

    /// Up to six ways to make the trip. Transit uses timetables; the other modes are street routes.
    public func plan(from: LonLat, to: LonLat, mode: TravelMode, departAt: Date? = nil) async throws -> [Journey] {
        try await plan(from: from, to: to, mode: mode, timing: departAt.map { .departAt($0) } ?? .now)
    }

    /// Up to six ways to make the trip from the timetable planner, leaving or arriving at a time, step-free if asked.
    public func plan(from: LonLat, to: LonLat, mode: TravelMode, timing: TripTiming, options: TripOptions = TripOptions()) async throws -> [Journey] {
        let transit = mode == .transit
        var params: [(String, String)] = [
            ("fromPlace", from.toLatLonParam()),
            ("toPlace", to.toLatLonParam()),
            ("transitModes", transit ? "TRANSIT" : ""),
            ("directModes", transit ? "" : mode.motisMode),
        ]
        if !transit { params.append(("maxDirectTime", "14400")) }
        if options.wheelchair && mode != .car && mode != .bike { params.append(("pedestrianProfile", "WHEELCHAIR")) }
        switch timing {
        case .now: break
        case .departAt(let time):
            params.append(("time", formatInstant(time)))
            params.append(("arriveBy", "false"))
        case .arriveBy(let time):
            params.append(("time", formatInstant(time)))
            params.append(("arriveBy", "true"))
        }
        let result: PlanResponse = try await get("api/v6/plan", params, unavailable: "Directions are unavailable right now.")
        var journeys = transit ? result.itineraries : result.direct
        if transit, case .arriveBy = timing {
            journeys.sort { (parseInstant($0.startTime) ?? .distantPast) > (parseInstant($1.startTime) ?? .distantPast) }
        }
        return Array(journeys.prefix(6))
    }

    private func postData(_ url: URL, body: Data, unavailable: String) async throws -> (Int, Data) {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw WaylineError(unavailable)
        }
        guard let http = response as? HTTPURLResponse else { throw WaylineError(unavailable) }
        return (http.statusCode, data)
    }

    /// Turn-by-turn street routes in the OSRM shape that Ferrostar and WaylineNavigationEngine read.
    /// Calls `api/wayline/v1/routes/navigation` first and falls back to `api/valhalla/route` when the
    /// server's routing module is not enabled.
    public func navigationRoutes(
        from: LonLat,
        to: LonLat,
        mode: TravelMode,
        heading: Double? = nil,
        units: String = "metric",
        language: String = "en"
    ) async throws -> [OsrmRoute] {
        try await navigationRoutes(stops: [from, to], mode: mode, heading: heading, units: units, language: language)
    }

    /// Street routes through every stop in order, with alternatives when asked for and there are just two stops.
    public func navigationRoutes(
        stops: [LonLat],
        mode: TravelMode,
        heading: Double? = nil,
        options: TripOptions = TripOptions(),
        alternatives: Bool = false,
        units: String = "metric",
        language: String = "en"
    ) async throws -> [OsrmRoute] {
        let serverMode: String
        let costing: String
        switch mode {
        case .car:
            serverMode = "drive"
            costing = "auto"
        case .bike:
            serverMode = "bike"
            costing = "bicycle"
        case .walk:
            serverMode = "walk"
            costing = "pedestrian"
        case .transit:
            throw WaylineError("Turn-by-turn guidance is available for driving, cycling, and walking.")
        }
        let unavailable = "Turn-by-turn routing is unavailable right now."
        let avoid = mode == .car ? RouteAvoid.allCases.filter { options.avoid.contains($0) }.map(\.rawValue) : []
        let accessible = mode == .walk && options.wheelchair
        var serverPayload: [String: Any] = [
            "mode": serverMode,
            "stops": stops.map { [$0.lon, $0.lat] },
            "units": units,
            "language": language,
        ]
        if let heading, heading.isFinite {
            let normalized = ((Int(heading.rounded()) % 360) + 360) % 360
            serverPayload["heading"] = normalized
        }
        if !avoid.isEmpty { serverPayload["avoid"] = avoid }
        if accessible { serverPayload["preference"] = "accessible" }
        if alternatives && stops.count == 2 { serverPayload["alternatives"] = true }
        let serverBody = try JSONSerialization.data(withJSONObject: serverPayload)
        let (status, data) = try await postData(
            resolve(base, "api/wayline/v1/routes/navigation", []),
            body: serverBody,
            unavailable: unavailable
        )
        if (200..<300).contains(status) {
            if let decoded = try? JSONDecoder().decode(OsrmRoutesResponse.self, from: data),
               let routes = decoded.routes, !routes.isEmpty {
                return routes
            }
            throw WaylineError(noRouteMessage)
        }
        if status == 429 { throw WaylineError("The server is busy. Try again in a moment.") }
        if status == 422 { throw WaylineError(noRouteMessage) }
        if status != 404 && status != 501 {
            throw WaylineError(unavailable)
        }

        // Fall back to the legacy Valhalla proxy when the routing module isn't running.
        let locations: [[String: Any]] = stops.enumerated().map { index, stop in
            var location: [String: Any] = ["lat": stop.lat, "lon": stop.lon, "type": "break"]
            if index == 0, let heading, heading.isFinite {
                location["heading"] = ((Int(heading.rounded()) % 360) + 360) % 360
                location["heading_tolerance"] = 45
            }
            return location
        }
        var costingOptions: [String: Any] = [:]
        if mode == .car {
            if options.avoid.contains(.tolls) { costingOptions["use_tolls"] = 0 }
            if options.avoid.contains(.highways) { costingOptions["use_highways"] = 0 }
            if options.avoid.contains(.ferries) { costingOptions["use_ferry"] = 0 }
        }
        if accessible { costingOptions["type"] = "wheelchair" }
        var valhallaPayload: [String: Any] = [
            "locations": locations,
            "costing": costing,
            "format": "osrm",
            "shape_format": "polyline6",
            "banner_instructions": true,
            "voice_instructions": true,
            "directions_options": [
                "units": units == "imperial" ? "miles" : "kilometers",
                "language": language,
            ],
        ]
        if !costingOptions.isEmpty { valhallaPayload["costing_options"] = [costing: costingOptions] }
        if alternatives && stops.count == 2 { valhallaPayload["alternates"] = 2 }
        let valhallaBody = try JSONSerialization.data(withJSONObject: valhallaPayload)
        let (fallbackStatus, fallbackData) = try await postData(
            resolve(base, "api/valhalla/route", []),
            body: valhallaBody,
            unavailable: unavailable
        )
        guard (200..<300).contains(fallbackStatus) else {
            throw WaylineError(fallbackStatus == 429 ? "The server is busy. Try again in a moment." : unavailable)
        }
        guard let decoded = try? JSONDecoder().decode(OsrmRoutesResponse.self, from: fallbackData),
              let routes = decoded.routes, !routes.isEmpty
        else { throw WaylineError(noRouteMessage) }
        return routes
    }

    /// Routes for the directions screen: up to three street routes through every stop, or up to six transit trips,
    /// as the web app plans them (src/motis.ts and src/valhalla.ts).
    public func planTrip(stops: [TripStop], mode: TravelMode, timing: TripTiming = .now, options: TripOptions = TripOptions()) async throws -> [Journey] {
        guard stops.count >= 2 else { return [] }
        for index in 1..<stops.count where stops[index - 1].point == stops[index].point {
            throw WaylineError("Choose different places for consecutive stops.")
        }
        if mode == .transit {
            guard stops.count == 2 else { throw WaylineError("Choose walking, biking, or driving for more than one stop.") }
            return try await plan(from: stops[0].point, to: stops[1].point, mode: mode, timing: timing, options: options)
        }
        do {
            let routes = try await navigationRoutes(stops: stops.map(\.point), mode: mode, options: options, alternatives: true)
            return Array(routes.prefix(3).map { routeToJourney($0, stops: stops, mode: mode, timing: timing) })
        } catch let error as WaylineError where error.message != noRouteMessage {
            // The street router isn't available here: plan each part with the timetable planner instead.
            var segments: [Journey] = []
            for index in 1..<stops.count {
                let found = try await plan(from: stops[index - 1].point, to: stops[index].point, mode: mode, timing: timing, options: options)
                if stops.count == 2 { return found }
                guard let best = found.first else { throw WaylineError(noRouteMessage) }
                segments.append(best)
            }
            return joinSegments(segments, timing: timing).map { [$0] } ?? []
        }
    }

    /// The address of the basemap archive. The web build names it after its contents
    /// (maps/<region>.<hash>.pmtiles) and lists it in offline-assets.json.
    public func mapArchiveUrl(fallbackArchive: String) async -> String {
        let assets: OfflineAssets? = try? await get("offline-assets.json", [], unavailable: "The map is unavailable right now.")
        let listed = assets?.files?.first { $0.hasPrefix("maps/") && $0.hasSuffix(".pmtiles") }
        return resolve(base, listed ?? "maps/\(fallbackArchive)").absoluteString
    }

    /// Upcoming transit departures at a stop or within 100 m of its coordinates.
    /// Freely licensed photos of a place from Wikimedia Commons, with their credits. Empty when the server has none.
    public func placePhotos(_ place: Place) async -> [PlacePhoto] {
        guard let id = serverPlaceId(place) else { return [] }
        let response: PlacePhotosResponse? = try? await get(
            "api/wayline/v1/places/\(id)/photos", [], unavailable: "Photos are unavailable right now."
        )
        return response?.photos ?? []
    }

    /// Reviews of a place from Mangrove, newest first, with the ratings summed up.
    public func placeReviews(_ place: Place) async throws -> PlaceReviews {
        guard let id = serverPlaceId(place) else { return PlaceReviews() }
        return try await get("api/wayline/v1/places/\(id)/reviews", [], unavailable: "Reviews are unavailable right now.")
    }

    public func departures(_ place: Place, mode: String? = nil) async throws -> [Departure] {
        let unavailable = "Transit departures are unavailable right now."
        let modeParam: [(String, String)] = mode.map { $0.trimmingCharacters(in: .whitespaces).isEmpty ? [] : [("mode", $0)] } ?? []
        var raw: [Departure] = []
        if !place.stopIds.isEmpty {
            for stopId in place.stopIds {
                let response: StopTimesResponse = try await get(
                    "api/v6/stoptimes", [("stopId", stopId), ("radius", "0"), ("n", "24")] + modeParam, unavailable: unavailable
                )
                raw += response.stopTimes ?? []
            }
        } else {
            let response: StopTimesResponse = try await get(
                "api/v6/stoptimes", [("center", place.point.toLatLonParam()), ("radius", "100"), ("n", "24")] + modeParam,
                unavailable: unavailable
            )
            raw = response.stopTimes ?? []
        }
        var seen = Set<String>()
        let unique = raw.filter { departure in
            let key = [departure.tripId ?? departure.routeShortName, departure.headsign, departure.place.time ?? ""].joined(separator: "|")
            return seen.insert(key).inserted
        }
        // A stable sort, so departures at the same time keep the server's order.
        return unique.enumerated().sorted { a, b in
            let first = a.element.place.time.flatMap(parseInstant) ?? .distantFuture
            let second = b.element.place.time.flatMap(parseInstant) ?? .distantFuture
            return first == second ? a.offset < b.offset : first < second
        }.map(\.element)
    }
}

extension GeocodeMatch {
    func toPlace() -> Place? {
        guard let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let lat, let lon, lat.isFinite, lon.isFinite
        else { return nil }
        let type = self.type ?? ""
        let id = self.id ?? ""
        let modes = self.modes ?? []
        let railModes: Set<String> = ["TRAM", "RAIL", "SUBURBAN", "METRO"]
        let kind: String
        if type == "STOP" && modes.contains(where: railModes.contains) {
            kind = "station"
        } else if type == "STOP" {
            kind = "stop"
        } else if let category, category != "none" {
            kind = category.replacingOccurrences(of: "_\\d+$", with: "", options: .regularExpression)
        } else {
            kind = type.lowercased()
        }
        let address = houseNumber.flatMap { number in street.map { "\(number) \($0)" } }
        let area = areas?.first?.name.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        return Place(
            id: "motis:" + (id.isEmpty ? "\(type):\(name):\(lon):\(lat)" : id),
            name: name,
            point: LonLat(lon, lat),
            kind: kind,
            area: area,
            address: address == name ? nil : address,
            stopIds: type == "STOP" && !id.isEmpty ? [id] : []
        )
    }
}

extension SearchResultDto {
    func toPlace() -> Place? {
        guard let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let lat, let lon, lat.isFinite, lon.isFinite
        else { return nil }
        let rawId = self.id ?? ""
        let osmId: String? = rawId.hasPrefix("osm:")
            ? String(rawId.dropFirst(4)).replacingOccurrences(of: ":", with: "/")
            : nil
        let resolvedKind: String
        if let kind, !kind.isEmpty {
            resolvedKind = kind
        } else if type == "area" {
            resolvedKind = "area"
        } else if type == "address" {
            resolvedKind = "address"
        } else {
            resolvedKind = "place"
        }
        let area = (areas ?? []).isEmpty ? nil : (areas ?? []).joined(separator: ", ")
        return Place(
            id: rawId.isEmpty ? "search:\(name):\(lon):\(lat)" : rawId,
            name: name,
            point: LonLat(lon, lat),
            kind: resolvedKind,
            area: area,
            osmId: osmId,
            foundWorldwide: found_in == "worldwide"
        )
    }
}
