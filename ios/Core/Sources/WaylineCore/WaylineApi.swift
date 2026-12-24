import Foundation

/// A message that can be shown to the person as it is.
let noRouteMessage = "No route found between these points."

public struct WaylineError: Error, LocalizedError, Equatable {
    public let message: String
    /// The server doesn't have what was asked for: an endpoint of a module that isn't running, or an id it doesn't know.
    let notServed: Bool

    public init(_ message: String) { self.init(message, notServed: false) }

    init(_ message: String, notServed: Bool) {
        self.message = message
        self.notServed = notServed
    }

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

struct OfflineAssets: Decodable {
    var files: [String]?
}

/// The air quality at one position on both scales.
public struct AirIndexes: Equatable, Sendable, Decodable {
    public var european_aqi: Int?
    public var us_aqi: Int?

    public init(european_aqi: Int? = nil, us_aqi: Int? = nil) {
        self.european_aqi = european_aqi
        self.us_aqi = us_aqi
    }
}

struct AirQualityResponse: Decodable {
    var readings: [AirIndexes]?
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
    var estimated: Bool?
}

struct SearchResultsResponse: Decodable {
    var results: [SearchResultDto]?
}

struct ReverseResponse: Decodable {
    var address: SearchResultDto?
    var covered: Bool?
}

struct PlaceDetailsResponse: Decodable {
    var address: String?
    var tags: [String: String]?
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
            guard http.value(forHTTPHeaderField: "Content-Type")?.contains("json") == true else {
                // A site without the server answers unknown addresses with its own page.
                throw WaylineError(unavailable, notServed: true)
            }
            return data
        case 404, 501: throw WaylineError(unavailable, notServed: true)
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
            [("text", text), ("place", near.toLatLonParam()), ("language", defaultNavigationLanguage()), ("numResults", "10")],
            unavailable: "Search is unavailable right now."
        )
        return matches.compactMap { $0.toPlace() }
    }

    /// Live suggestions while typing via `api/wayline/v1/search/suggest` (server-ranked, index-only).
    /// Falls back to `api/v1/geocode` only where the server has no search module.
    public func suggest(_ query: String, near: LonLat?, limit: Int = 5) async throws -> [Place] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let clampedLimit = min(max(limit, 1), 10)
        var params: [(String, String)] = [("q", trimmed), ("limit", String(clampedLimit))]
        if let near { params += position(near, decimals: 4) }
        do {
            let response: SearchResultsResponse = try await get(
                "api/wayline/v1/search/suggest",
                params,
                unavailable: "Search is unavailable right now."
            )
            return (response.results ?? []).compactMap { $0.toPlace() }
        } catch let error as WaylineError where error.notServed {
            if let near { return Array(try await geocode(trimmed, near: near).prefix(clampedLimit)) }
            throw error
        }
    }

    /// Full search via `api/wayline/v1/search` (server-ranked, worldwide fallback handled server-side).
    /// Falls back to `api/v1/geocode` only where the server has no search module.
    public func search(_ query: String, near: LonLat?, category: String? = nil, limit: Int = 20) async throws -> [Place] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let cat = category?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || (cat != nil && !cat!.isEmpty) else { return [] }
        let clampedLimit = min(max(limit, 1), 20)
        var params: [(String, String)] = [("limit", String(clampedLimit))]
        if !trimmed.isEmpty { params.append(("q", trimmed)) }
        if let cat, !cat.isEmpty { params.append(("category", cat)) }
        if let near { params += position(near, decimals: 4) }
        do {
            let response: SearchResultsResponse = try await get(
                "api/wayline/v1/search",
                params,
                unavailable: "Search is unavailable right now."
            )
            return (response.results ?? []).compactMap { $0.toPlace() }
        } catch let error as WaylineError where error.notServed {
            let fallbackQuery = trimmed.isEmpty ? (cat ?? "") : trimmed
            if let near, !fallbackQuery.isEmpty { return try await geocode(fallbackQuery, near: near) }
            throw error
        }
    }

    /// The street address at a point, when one is close, from `api/wayline/v1/reverse`. "Near" marks a house number
    /// worked out from the houses beside it. Falls back to `api/v1/reverse-geocode` where the server has no search data.
    public func nearbyAddress(_ point: LonLat) async throws -> String? {
        let unavailable = "Address lookup is unavailable right now."
        var found = ReverseResponse()
        do {
            found = try await get("api/wayline/v1/reverse", position(point, decimals: 5), unavailable: unavailable)
        } catch let error as WaylineError where error.notServed {}
        if found.covered == true {
            guard let address = found.address, let name = address.name, !name.isEmpty else { return nil }
            return address.estimated == true ? "Near \(name)" : name
        }
        let matches: [GeocodeMatch] = try await get(
            "api/v1/reverse-geocode",
            [("place", point.toLatLonParam()), ("type", "ADDRESS"), ("numResults", "1")],
            unavailable: unavailable
        )
        guard let match = matches.first, let street = match.street, let number = match.houseNumber,
              let lat = match.lat, let lon = match.lon
        else { return nil }
        return approximateMeters(point, LonLat(lon, lat)) <= 80 ? "\(number) \(street)" : nil
    }

    private func position(_ point: LonLat, decimals: Int) -> [(String, String)] {
        let format = "%.\(decimals)f", locale = Locale(identifier: "en_US_POSIX")
        return [
            ("lat", String(format: format, locale: locale, point.lat)),
            ("lon", String(format: format, locale: locale, point.lon)),
        ]
    }

    /// How far a map label may stand from the place it names.
    private static let samePlaceMeters = 100.0

    /// A place's opening hours, contact and access details from `api/wayline/v1/places/{id}`. A label tapped on the map
    /// has no id, so the server's search finds it by name first. Nil when the server doesn't have the place or can't be
    /// reached: the details are extra, and OpenStreetMap itself can still answer.
    public func placeDetails(_ place: Place) async -> PlaceDetails? {
        let unavailable = "Details are unavailable right now."
        var known = serverPlaceId(place)
        if known == nil { known = await idOnServer(place) }
        guard let id = known,
              let found: PlaceDetailsResponse = try? await get("api/wayline/v1/places/\(id)", [], unavailable: unavailable)
        else { return nil }
        let osmId = id.dropFirst("osm:".count).replacingOccurrences(of: ":", with: "/")
        var details = placeDetailsFromTags(found.tags ?? [:], osmId: osmId)
        if let address = found.address, !address.isEmpty { details.address = address }
        return details
    }

    private func idOnServer(_ place: Place) async -> String? {
        let name = OsmApi.normalizeName(place.name)
        guard !place.isDroppedPin, !name.isEmpty,
              let found: SearchResultsResponse = try? await get(
                  "api/wayline/v1/search/suggest",
                  [("q", place.name), ("limit", "5")] + position(place.point, decimals: 4),
                  unavailable: "Details are unavailable right now."
              )
        else { return nil }
        let near = (found.results ?? []).compactMap { result -> (id: String, metres: Double)? in
            guard result.type == "place", let id = result.id, id.hasPrefix("osm:"), OsmApi.normalizeName(result.name) == name,
                  let lat = result.lat, let lon = result.lon
            else { return nil }
            return (id, approximateMeters(place.point, LonLat(lon, lat)))
        }
        return near.filter { $0.metres <= Self.samePlaceMeters }.min { $0.metres < $1.metres }?.id
    }

    /// Notable places near `near` from open data. Tries `api/wayline/v1/places` first and falls back to
    /// `api/v1/reverse-geocode` where the server has no places module.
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
        } catch let error as WaylineError where error.notServed {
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

    /// Up to six ways to make the trip, leaving or arriving at a time, step-free if asked.
    public func plan(from: LonLat, to: LonLat, mode: TravelMode, timing: TripTiming, options: TripOptions = TripOptions()) async throws -> [Journey] {
        if mode == .transit { return try await planTransit(from: from, to: to, timing: timing, options: options) }
        var params: [(String, String)] = [
            ("fromPlace", from.toLatLonParam()),
            ("toPlace", to.toLatLonParam()),
            ("transitModes", ""),
            ("directModes", mode.motisMode),
            ("maxDirectTime", "14400"),
        ]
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
        return Array(result.direct.prefix(6))
    }

    /// Up to six transit trips from the server, in the order its planner suggests.
    private func planTransit(from: LonLat, to: LonLat, timing: TripTiming, options: TripOptions) async throws -> [Journey] {
        let unavailable = "Transit directions are unavailable right now."
        var payload: [String: Any] = ["from": [from.lon, from.lat], "to": [to.lon, to.lat]]
        switch timing {
        case .now: break
        case .departAt(let time): payload["timing"] = ["kind": "depart", "time": formatInstant(time)]
        case .arriveBy(let time): payload["timing"] = ["kind": "arrive", "time": formatInstant(time)]
        }
        if options.wheelchair { payload["preference"] = "accessible" }
        let body = try JSONSerialization.data(withJSONObject: payload)
        let (status, data) = try await postData(resolve(base, "api/wayline/v1/trips", []), body: body, unavailable: unavailable)
        if status == 429 {
            // Says which limit was reached, such as Transitous's daily one.
            let reason = try? JSONDecoder().decode(ProblemDto.self, from: data).detail
            throw WaylineError(reason ?? "The server is busy. Try again in a moment.")
        }
        if status == 400 { throw WaylineError("The server couldn't use these places.") }
        guard (200..<300).contains(status), let answer = try? JSONDecoder().decode(TripsResponse.self, from: data) else {
            throw WaylineError(unavailable)
        }
        return answer.toJourneys()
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
        language: String = defaultNavigationLanguage()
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
        language: String = defaultNavigationLanguage()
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
        if mode == .car {
            // Guidance shows the speed limit along the way.
            valhallaPayload["filters"] = ["action": "include", "attributes": ["shape_attributes.speed_limit"]] as [String: Any]
        }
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

    /// The air quality at each point, in the same order. The server rounds positions before it asks its provider.
    public func airQuality(_ points: [LonLat]) async throws -> [AirIndexes] {
        func list(_ value: (LonLat) -> Double) -> String {
            points.map { String(format: "%.3f", locale: Locale(identifier: "en_US_POSIX"), value($0)) }.joined(separator: ",")
        }
        let response: AirQualityResponse = try await get(
            "api/wayline/v1/air-quality", [("lat", list(\.lat)), ("lon", list(\.lon))],
            unavailable: "Air quality is unavailable right now."
        )
        return response.readings ?? []
    }

    /// Upcoming departures from a station's stops, or from the stops within 100 m of it, soonest first.
    public func departures(_ place: Place) async throws -> [Departure] {
        var params: [(String, String)]
        if place.stopIds.isEmpty {
            let posix = Locale(identifier: "en_US_POSIX")
            params = [
                ("lat", String(format: "%.6f", locale: posix, place.point.lat)),
                ("lon", String(format: "%.6f", locale: posix, place.point.lon)),
            ]
            if let kind = boardKind(place) { params.append(("kind", kind)) }
        } else {
            params = place.stopIds.prefix(maxBoardStops).map { ("stop", $0) }
        }
        let board: DeparturesResponse = try await get(
            "api/wayline/v1/transit/departures", params, unavailable: "Transit departures are unavailable right now."
        )
        return board.departures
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
        if estimated == true {
            resolvedKind = "approximate_location"
        } else if let kind, !kind.isEmpty {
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

/// Normalizes a locale or language tag to BCP 47 shape accepted by the server, falling back to `en-US`.
public func normalizeLanguageTag(_ raw: String?) -> String {
    guard let raw else { return "en-US" }
    let cleaned = raw
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .split(separator: "@", maxSplits: 1, omittingEmptySubsequences: false)[0]
        .replacingOccurrences(of: "_", with: "-")
        .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleaned.isEmpty, cleaned.count <= 35 else { return "en-US" }
    let parts = cleaned.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
    guard let primaryRaw = parts.first,
          (2...3).contains(primaryRaw.count),
          primaryRaw.allSatisfy({ $0.isASCII && $0.isLetter }) else { return "en-US" }
    for part in parts.dropFirst() {
        guard (1...8).contains(part.count),
              part.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return "en-US" }
    }
    let primary = primaryRaw.lowercased()
    let rest = parts.dropFirst().map { part -> String in
        if part.count == 2 && part.allSatisfy({ $0.isLetter }) {
            return part.uppercased()
        } else if part.count == 4 && part.allSatisfy({ $0.isLetter }) {
            let lower = part.lowercased()
            return lower.prefix(1).uppercased() + lower.dropFirst()
        } else {
            return part.lowercased()
        }
    }
    return ([primary] + rest).joined(separator: "-")
}

/// Returns the device's default language as a normalized BCP 47 tag.
public func defaultNavigationLanguage() -> String {
    normalizeLanguageTag(Locale.preferredLanguages.first ?? Locale.current.identifier)
}

/// The server no longer knows this device's sign-in, so the app forgets it.
public struct SignedOutError: Error, Equatable {}

/// A device's sign-in: the token it sends, and which account it is.
public struct DeviceSignIn: Codable, Equatable, Sendable {
    public var token: String
    public var accountId: Int64
    public var username: String?

    public init(token: String, accountId: Int64, username: String?) {
        self.token = token
        self.accountId = accountId
        self.username = username
    }
}

private struct AccountStateDto: Decodable {
    struct Account: Decodable { let id: Int64; let username: String? }
    let account: Account?
    let device_token: String?
}

private struct SyncKeyDto: Decodable { let key: String }

private struct SyncChangesRequest: Encodable { let changes: [SyncChange] }

extension WaylineApi {
    private func account(_ method: String, _ path: String, token: String?, body: Data? = nil, params: [(String, String)] = []) async throws -> (Int, Data) {
        var request = URLRequest(url: resolve(base, path, params))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw WaylineError("Can't reach the server. Check your connection.")
        }
    }

    private func accountFailure(_ code: Int) -> Error {
        switch code {
        case 401: return SignedOutError()
        case 404: return WaylineError("This server doesn't have accounts.")
        case 429: return WaylineError("Too many tries. Wait a moment and try again.")
        default: return WaylineError("The server couldn't do that just now. Try again later.")
        }
    }

    /// Signs in with a username and password, for a token this device keeps.
    public func signIn(username: String, password: String, deviceName: String) async throws -> DeviceSignIn {
        let body = try JSONEncoder().encode(["username": username, "password": password, "device_name": deviceName])
        let (code, data) = try await account("POST", "api/wayline/v1/account/sessions", token: nil, body: body)
        if code == 401 { throw WaylineError("That username and password don't match.") }
        guard (200..<300).contains(code) else { throw accountFailure(code) }
        guard let state = try? JSONDecoder().decode(AccountStateDto.self, from: data), let token = state.device_token,
              let signedIn = state.account else { throw WaylineError("This server can't sign in apps yet.") }
        return DeviceSignIn(token: token, accountId: signedIn.id, username: signedIn.username)
    }

    /// Ends this device's sign-in on the server.
    public func signOut(token: String) async {
        _ = try? await account("DELETE", "api/wayline/v1/account/sessions/current", token: token)
    }

    /// The account's sync key, or nil while private sync is on and only the person's own devices hold it.
    public func syncKey(token: String) async throws -> String? {
        let (code, data) = try await account("GET", "api/wayline/v1/account/sync-key", token: token)
        if code == 409 { return nil }
        guard (200..<300).contains(code) else { throw accountFailure(code) }
        guard let key = try? JSONDecoder().decode(SyncKeyDto.self, from: data).key else {
            throw WaylineError("The server couldn't do that just now. Try again later.")
        }
        return key
    }

    /// The server's change log for the signed-in account's synced lists.
    public func listSyncServer(token: String) -> ListSyncServer { AccountSyncServer(api: self, token: token) }

    fileprivate func changes(token: String, since: Int64, send: [SyncChange]?) async throws -> SyncChanges {
        let body = try send.map { try JSONEncoder().encode(SyncChangesRequest(changes: $0)) }
        let (code, data) = try await account(send == nil ? "GET" : "POST", "api/wayline/v1/sync/changes", token: token, body: body, params: [("since", String(since))])
        guard (200..<300).contains(code) else { throw accountFailure(code) }
        return try JSONDecoder().decode(SyncChanges.self, from: data)
    }
}

private struct AccountSyncServer: ListSyncServer {
    let api: WaylineApi
    let token: String
    func changes(since: Int64) async throws -> SyncChanges { try await api.changes(token: token, since: since, send: nil) }
    func send(since: Int64, changes: [SyncChange]) async throws -> SyncChanges {
        try await api.changes(token: token, since: since, send: changes)
    }
}
