import CryptoKit
import Foundation

// OpenStreetMap contributions: PKCE OAuth 2.0, one-tap place questions, Suggest an edit rules,
// Add a missing place categories, and OSM v0.6 XML/API client.
// Mirrors android/core/.../OsmContribute.kt and the web app's src/osm-api.ts and src/contribute.ts.

/// Settings shared with the web app via config/contributions.json.
public struct ContributionsConfig: Codable, Equatable, Sendable {
    public var enabled: Bool
    public var notes: Bool
    public var osmWebsite: String
    public var osmApi: String
    public var clientId: String
    public var staleAfterDays: Int
    public var addPlaces: Bool
    public var movePlaces: Bool
    public var placeQuestions: Bool
    public var testWebsite: String
    public var testApi: String
    public var testClientId: String

    public static let mobileRedirectUri = "wayline://osm-login"
    public static let oauthScope = "read_prefs write_api write_notes"

    public init(
        enabled: Bool = true,
        notes: Bool = true,
        osmWebsite: String = "https://www.openstreetmap.org",
        osmApi: String = "https://api.openstreetmap.org",
        clientId: String = "",
        staleAfterDays: Int = 365,
        addPlaces: Bool = true,
        movePlaces: Bool = true,
        placeQuestions: Bool = true,
        testWebsite: String = "https://master.apis.dev.openstreetmap.org",
        testApi: String = "https://master.apis.dev.openstreetmap.org",
        testClientId: String = ""
    ) {
        self.enabled = enabled
        self.notes = notes
        self.osmWebsite = osmWebsite
        self.osmApi = osmApi
        self.clientId = clientId
        self.staleAfterDays = staleAfterDays
        self.addPlaces = addPlaces
        self.movePlaces = movePlaces
        self.placeQuestions = placeQuestions
        self.testWebsite = testWebsite
        self.testApi = testApi
        self.testClientId = testClientId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        notes = try c.decodeIfPresent(Bool.self, forKey: .notes) ?? true
        osmWebsite = try c.decodeIfPresent(String.self, forKey: .osmWebsite) ?? "https://www.openstreetmap.org"
        osmApi = try c.decodeIfPresent(String.self, forKey: .osmApi) ?? "https://api.openstreetmap.org"
        clientId = try c.decodeIfPresent(String.self, forKey: .clientId) ?? ""
        staleAfterDays = try c.decodeIfPresent(Int.self, forKey: .staleAfterDays) ?? 365
        addPlaces = try c.decodeIfPresent(Bool.self, forKey: .addPlaces) ?? true
        movePlaces = try c.decodeIfPresent(Bool.self, forKey: .movePlaces) ?? true
        placeQuestions = try c.decodeIfPresent(Bool.self, forKey: .placeQuestions) ?? true
        testWebsite = try c.decodeIfPresent(String.self, forKey: .testWebsite) ?? "https://master.apis.dev.openstreetmap.org"
        testApi = try c.decodeIfPresent(String.self, forKey: .testApi) ?? "https://master.apis.dev.openstreetmap.org"
        testClientId = try c.decodeIfPresent(String.self, forKey: .testClientId) ?? ""
    }

    public func endpoint(useTestServer: Bool) -> OsmEndpoint {
        let rawWebsite = useTestServer ? testWebsite : osmWebsite
        let rawApi = useTestServer ? testApi : osmApi
        let rawClient = useTestServer ? testClientId : clientId
        return OsmEndpoint(
            website: rawWebsite.trimmingCharacters(in: .whitespacesAndNewlines).trimmingSlashes(),
            api: rawApi.trimmingCharacters(in: .whitespacesAndNewlines).trimmingSlashes(),
            clientId: rawClient.trimmingCharacters(in: .whitespacesAndNewlines),
            isTestServer: useTestServer
        )
    }

    public static func parse(_ data: Data) -> ContributionsConfig {
        (try? JSONDecoder().decode(ContributionsConfig.self, from: data)) ?? ContributionsConfig()
    }
}

private extension String {
    func trimmingSlashes() -> String {
        var result = self
        while result.hasSuffix("/") { result.removeLast() }
        return result
    }
}

public struct OsmEndpoint: Equatable, Sendable {
    public var website: String
    public var api: String
    public var clientId: String
    public var isTestServer: Bool

    public var loginAvailable: Bool { !clientId.isEmpty }

    public init(website: String, api: String, clientId: String, isTestServer: Bool) {
        self.website = website
        self.api = api
        self.clientId = clientId
        self.isTestServer = isTestServer
    }
}

public struct OsmSession: Codable, Equatable, Sendable {
    public var token: String
    public var userId: Int64
    public var userName: String
    public var server: String

    public init(token: String, userId: Int64, userName: String, server: String) {
        self.token = token
        self.userId = userId
        self.userName = userName
        self.server = server
    }
}

public enum OsmAuthCallbackResult: Equatable, Sendable {
    case code(String)
    case cancelled
    case error(String)
}

/// OAuth 2.0 PKCE helpers matching src/osm-api.ts.
public enum OsmPkce {
    public static func base64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func generateState() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        for i in bytes.indices { bytes[i] = UInt8.random(in: 0...255) }
        return base64Url(Data(bytes))
    }

    public static func generateVerifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        for i in bytes.indices { bytes[i] = UInt8.random(in: 0...255) }
        return base64Url(Data(bytes))
    }

    public static func codeChallenge(verifier: String) -> String {
        let digest = SHA256.hash(data: Data(verifier.utf8))
        return base64Url(Data(digest))
    }

    public static func authorizeUrl(
        endpoint: OsmEndpoint,
        state: String,
        challenge: String,
        redirectUri: String = ContributionsConfig.mobileRedirectUri
    ) -> String {
        var components = URLComponents(string: endpoint.website.trimmingSlashes() + "/oauth2/authorize")!
        components.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: endpoint.clientId),
            URLQueryItem(name: "redirect_uri", value: redirectUri),
            URLQueryItem(name: "scope", value: ContributionsConfig.oauthScope),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ]
        return components.url?.absoluteString ?? ""
    }

    public static func parseCallback(urlString: String, expectedState: String) -> OsmAuthCallbackResult {
        guard let components = URLComponents(string: urlString) else {
            return .error("This sign-in link could not be read.")
        }
        let items = components.queryItems ?? []
        func param(_ name: String) -> String? { items.first { $0.name == name }?.value }
        if let err = param("error"), !err.isEmpty {
            return err == "access_denied" ? .cancelled : .error("OpenStreetMap could not sign you in.")
        }
        guard let code = param("code"), !code.isEmpty,
              let state = param("state"), !state.isEmpty,
              state == expectedState
        else {
            return .error("This sign-in link has expired. Start again from Wayline.")
        }
        return .code(code)
    }
}

public enum PlaceQuestionKind: Equatable, Sendable {
    case stillOpen
    case wheelchair
    case openingHours
}

public struct PlaceQuestionChoice: Identifiable, Equatable, Sendable {
    public var id: String
    public var label: String
    public var tagChanges: [String: String?]
    public var comment: String?
    public var noteReport: String?
    public var onlyIfMissingKey: String?
    public var opensHoursEditor: Bool

    public init(
        id: String,
        label: String,
        tagChanges: [String: String?] = [:],
        comment: String? = nil,
        noteReport: String? = nil,
        onlyIfMissingKey: String? = nil,
        opensHoursEditor: Bool = false
    ) {
        self.id = id
        self.label = label
        self.tagChanges = tagChanges
        self.comment = comment
        self.noteReport = noteReport
        self.onlyIfMissingKey = onlyIfMissingKey
        self.opensHoursEditor = opensHoursEditor
    }
}

public struct PlaceQuestion: Equatable, Sendable {
    public var kind: PlaceQuestionKind
    public var osmId: String
    public var prompt: String
    public var choices: [PlaceQuestionChoice]

    public init(kind: PlaceQuestionKind, osmId: String, prompt: String, choices: [PlaceQuestionChoice]) {
        self.kind = kind
        self.osmId = osmId
        self.prompt = prompt
        self.choices = choices
    }
}

/// One quiet place question at a time, mirroring src/contribute.ts pickQuestion.
public enum PlaceQuestionPicker {
    private static let nonBusinessKinds: Set<String> = [
        "country", "region", "state", "province", "locality", "city", "town", "village", "hamlet",
        "suburb", "neighbourhood", "quarter", "macrohood", "aboriginal_lands",
        "station", "stop", "bus_stop", "bus_station", "tram_stop", "light_rail", "railway_station",
        "subway_entrance", "platform", "Coordinates", "address", "park", "playground", "river",
        "lake", "water", "forest", "wood", "meadow", "peak", "parking", "bus", "rail", "bridge",
    ]

    private static let accessLabels: [String: String] = [
        "yes": "step-free entry",
        "limited": "partly step-free entry",
        "no": "no step-free entry",
    ]

    public static func isEditableBusiness(_ place: Place) -> Bool {
        if place.isDroppedPin || place.isTransitStop { return false }
        let kind = place.kind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if kind.isEmpty || nonBusinessKinds.contains(kind) { return false }
        return true
    }

    public static func isValidOsmId(_ raw: String?) -> Bool {
        guard let value = raw?.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
        return value.range(of: "^(node|way|relation)/\\d+$", options: .regularExpression) != nil
    }

    public static func parseOsmDate(_ raw: String?) -> Date? {
        guard let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = TimeZone(secondsFromGMT: 0)
        if text.range(of: "^\\d{4}-\\d{2}-\\d{2}$", options: .regularExpression) != nil {
            fmt.dateFormat = "yyyy-MM-dd"
            return fmt.date(from: text)
        }
        if text.range(of: "^\\d{4}-\\d{2}$", options: .regularExpression) != nil {
            fmt.dateFormat = "yyyy-MM"
            return fmt.date(from: text)
        }
        return nil
    }

    public static func todayIso(date: Date = Date()) -> String {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = TimeZone(secondsFromGMT: 0)
        fmt.dateFormat = "yyyy-MM-dd"
        return fmt.string(from: date)
    }

    public static func isStale(checkDate: String?, staleAfterDays: Int, todayIso: String = todayIso()) -> Bool {
        guard let parsed = parseOsmDate(checkDate), let today = parseOsmDate(todayIso) else { return false }
        let days = today.timeIntervalSince(parsed) / 86_400.0
        return days > Double(staleAfterDays)
    }

    public static func formatNoteText(
        placeName: String?,
        osmId: String?,
        report: String,
        todayIso: String,
        osmWebsite: String
    ) -> String {
        let trimmed = report.trimmingCharacters(in: .whitespacesAndNewlines)
        let site = osmWebsite.trimmingCharacters(in: .whitespacesAndNewlines).trimmingSlashes()
        if let placeName, !placeName.isEmpty, let osmId, !osmId.isEmpty {
            return "\(trimmed)\n\nPlace: \(placeName) (\(site)/\(osmId))\nSent from Wayline by a visitor on \(todayIso)."
        }
        return "\(trimmed)\n\nSent from Wayline by a visitor on \(todayIso)."
    }

    public static func pick(
        place: Place,
        config: ContributionsConfig,
        handledOsmIds: Set<String>,
        todayIso: String = todayIso()
    ) -> PlaceQuestion? {
        guard config.enabled, let osmId = place.osmId, isValidOsmId(osmId), !handledOsmIds.contains(osmId), isEditableBusiness(place) else {
            return nil
        }

        if isStale(checkDate: place.checkDate, staleAfterDays: config.staleAfterDays, todayIso: todayIso) {
            return PlaceQuestion(
                kind: .stillOpen,
                osmId: osmId,
                prompt: "Is \(place.name) still open?",
                choices: [
                    PlaceQuestionChoice(
                        id: "yes",
                        label: "Yes",
                        tagChanges: ["check_date": todayIso],
                        comment: "Confirm \(place.name) is open"
                    ),
                    PlaceQuestionChoice(
                        id: "closed",
                        label: "No, it closed",
                        noteReport: "\(place.name) has closed."
                    ),
                ]
            )
        }

        if (place.wheelchair ?? "").isEmpty {
            return PlaceQuestion(
                kind: .wheelchair,
                osmId: osmId,
                prompt: "Can you get into \(place.name) without steps?",
                choices: [("yes", "Yes"), ("limited", "Partly"), ("no", "No")].map { value, label in
                    PlaceQuestionChoice(
                        id: value,
                        label: label,
                        tagChanges: ["wheelchair": value],
                        comment: "Add step-free access for \(place.name)",
                        noteReport: "Wheelchair access: \(accessLabels[value] ?? value).",
                        onlyIfMissingKey: "wheelchair"
                    )
                }
            )
        }

        if (place.openingHours ?? "").isEmpty {
            return PlaceQuestion(
                kind: .openingHours,
                osmId: osmId,
                prompt: "Know when \(place.name) is open?",
                choices: [
                    PlaceQuestionChoice(id: "hours", label: "Add hours", opensHoursEditor: true),
                ]
            )
        }

        return nil
    }
}

/// Editable place details draft. `comment` always starts empty and is required before saving.
public struct PlaceEditDraft: Equatable, Sendable {
    public var name: String = ""
    public var altName: String = ""
    public var openingHours: String = ""
    public var phone: String = ""
    public var website: String = ""
    public var menuUrl: String = ""
    public var wheelchair: String = ""
    public var outdoorSeating: String = ""
    public var internetAccess: String = ""
    public var takeaway: String = ""
    public var comment: String = ""
    public var survey: Bool = true

    public init(
        name: String = "",
        altName: String = "",
        openingHours: String = "",
        phone: String = "",
        website: String = "",
        menuUrl: String = "",
        wheelchair: String = "",
        outdoorSeating: String = "",
        internetAccess: String = "",
        takeaway: String = "",
        comment: String = "",
        survey: Bool = true
    ) {
        self.name = name
        self.altName = altName
        self.openingHours = openingHours
        self.phone = phone
        self.website = website
        self.menuUrl = menuUrl
        self.wheelchair = wheelchair
        self.outdoorSeating = outdoorSeating
        self.internetAccess = internetAccess
        self.takeaway = takeaway
        self.comment = comment
        self.survey = survey
    }
}

public enum OsmEditRules {
    public static let servesFoodOrDrink: Set<String> = [
        "restaurant", "cafe", "fast_food", "bar", "pub", "food_court", "ice_cream", "biergarten",
    ]

    public static func isFoodOrDrink(_ tags: [String: String]) -> Bool {
        guard let amenity = tags["amenity"] else { return false }
        return servesFoodOrDrink.contains(amenity)
    }

    public static func draftFromTags(_ tags: [String: String]) -> PlaceEditDraft {
        PlaceEditDraft(
            name: tags["name"] ?? "",
            altName: tags["alt_name"] ?? "",
            openingHours: tags["opening_hours"] ?? "",
            phone: tags["contact:phone"] ?? tags["phone"] ?? "",
            website: tags["contact:website"] ?? tags["website"] ?? "",
            menuUrl: tags["website:menu"] ?? "",
            wheelchair: tags["wheelchair"] ?? "",
            outdoorSeating: tags["outdoor_seating"] ?? "",
            internetAccess: tags["internet_access"] ?? "",
            takeaway: tags["takeaway"] ?? "",
            comment: "",
            survey: true
        )
    }

    public static func validateWebsiteUrl(_ raw: String, label: String = "website") -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        let lower = trimmed.lowercased()
        if !lower.hasPrefix("http://") && !lower.hasPrefix("https://") {
            return "Enter the full \(label) address, starting with https://"
        }
        return nil
    }

    public static func buildEditTagChanges(currentTags: [String: String], draft: PlaceEditDraft) -> [String: String?] {
        var changes: [String: String?] = [:]
        func applyText(_ key: String, _ value: String) {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            let existing = currentTags[key]
            if !trimmed.isEmpty || !(existing ?? "").isEmpty {
                if trimmed != (existing ?? "") {
                    changes[key] = trimmed.isEmpty ? nil : trimmed
                }
            }
        }
        func applyOptionalChoice(_ key: String, _ value: String) {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && trimmed != currentTags[key] {
                changes[key] = trimmed
            }
        }
        applyText("name", draft.name)
        applyText("alt_name", draft.altName)
        applyText("opening_hours", draft.openingHours)
        let phoneKey = currentTags["contact:phone"] != nil ? "contact:phone" : "phone"
        applyText(phoneKey, draft.phone)
        let websiteKey = currentTags["contact:website"] != nil ? "contact:website" : "website"
        applyText(websiteKey, draft.website)
        if isFoodOrDrink(currentTags) || currentTags["website:menu"] != nil {
            applyText("website:menu", draft.menuUrl)
        }
        applyOptionalChoice("wheelchair", draft.wheelchair)
        applyOptionalChoice("outdoor_seating", draft.outdoorSeating)
        applyOptionalChoice("internet_access", draft.internetAccess)
        applyOptionalChoice("takeaway", draft.takeaway)
        return changes
    }

    public static func nameWarnings(name: String, categoryLabel: String) -> [String] {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return [] }
        var warnings: [String] = []
        let letters = trimmed.filter(\.isLetter)
        if letters.count >= 4 && letters.allSatisfy(\.isUppercase) {
            warnings.append("This name is in all capitals. Use normal capitalisation unless the sign is an acronym.")
        }
        if trimmed.caseInsensitiveCompare(categoryLabel.trimmingCharacters(in: .whitespacesAndNewlines)) == .orderedSame {
            warnings.append("This looks like the kind of place rather than its name.")
        }
        let lower = trimmed.lowercased()
        if lower.contains("http://") || lower.contains("https://") || lower.contains("www.") {
            warnings.append("Put web addresses in the Website field instead of the name.")
        }
        return warnings
    }
}

/// Curated everyday POI categories for "Add a missing place".
public struct MissingPlaceCategory: Identifiable, Equatable, Sendable {
    public var id: String
    public var label: String
    public var keywords: [String]
    public var tags: [String: String]
    public var servesFoodOrDrink: Bool
    public var namedPlace: Bool

    public init(
        id: String,
        label: String,
        keywords: [String],
        tags: [String: String],
        servesFoodOrDrink: Bool = false,
        namedPlace: Bool = true
    ) {
        self.id = id
        self.label = label
        self.keywords = keywords
        self.tags = tags
        self.servesFoodOrDrink = servesFoodOrDrink
        self.namedPlace = namedPlace
    }

    public static let all: [MissingPlaceCategory] = [
        MissingPlaceCategory(id: "cafe", label: "Café", keywords: ["coffee", "espresso", "tea", "matcha", "roaster"], tags: ["amenity": "cafe"], servesFoodOrDrink: true),
        MissingPlaceCategory(id: "restaurant", label: "Restaurant", keywords: ["food", "dining", "diner", "bistro", "eatery", "dinner", "lunch"], tags: ["amenity": "restaurant"], servesFoodOrDrink: true),
        MissingPlaceCategory(id: "fast_food", label: "Fast food", keywords: ["burger", "pizza", "tacos", "takeout", "quick"], tags: ["amenity": "fast_food"], servesFoodOrDrink: true),
        MissingPlaceCategory(id: "bakery", label: "Bakery", keywords: ["bread", "pastry", "cake", "croissant", "donut"], tags: ["shop": "bakery"]),
        MissingPlaceCategory(id: "bar", label: "Bar", keywords: ["drinks", "cocktail", "lounge"], tags: ["amenity": "bar"], servesFoodOrDrink: true),
        MissingPlaceCategory(id: "pub", label: "Pub", keywords: ["beer", "tavern", "ale"], tags: ["amenity": "pub"], servesFoodOrDrink: true),
        MissingPlaceCategory(id: "ice_cream", label: "Ice cream shop", keywords: ["gelato", "dessert", "frozen yogurt"], tags: ["amenity": "ice_cream"], servesFoodOrDrink: true),
        MissingPlaceCategory(id: "supermarket", label: "Supermarket", keywords: ["grocery", "groceries", "market", "food store"], tags: ["shop": "supermarket"]),
        MissingPlaceCategory(id: "convenience", label: "Convenience store", keywords: ["corner store", "snacks", "bodega"], tags: ["shop": "convenience"]),
        MissingPlaceCategory(id: "pharmacy", label: "Pharmacy", keywords: ["drugstore", "medicine", "chemist", "prescriptions"], tags: ["amenity": "pharmacy"]),
        MissingPlaceCategory(id: "dentist", label: "Dentist", keywords: ["teeth", "dental", "orthodontist"], tags: ["amenity": "dentist"]),
        MissingPlaceCategory(id: "doctors", label: "Doctor's office", keywords: ["clinic", "medical", "physician", "health"], tags: ["amenity": "doctors"]),
        MissingPlaceCategory(id: "hairdresser", label: "Hair salon", keywords: ["haircut", "barber", "stylist"], tags: ["shop": "hairdresser"]),
        MissingPlaceCategory(id: "bank", label: "Bank", keywords: ["atm", "credit union", "finance"], tags: ["amenity": "bank"]),
        MissingPlaceCategory(id: "atm", label: "ATM", keywords: ["cash", "bank machine"], tags: ["amenity": "atm"], namedPlace: false),
        MissingPlaceCategory(id: "library", label: "Library", keywords: ["books", "reading"], tags: ["amenity": "library"]),
        MissingPlaceCategory(id: "bookshop", label: "Bookstore", keywords: ["books", "comics"], tags: ["shop": "books"]),
        MissingPlaceCategory(id: "hardware", label: "Hardware store", keywords: ["tools", "diy", "paint"], tags: ["shop": "hardware"]),
        MissingPlaceCategory(id: "clothes", label: "Clothing store", keywords: ["apparel", "fashion", "boutique"], tags: ["shop": "clothes"]),
        MissingPlaceCategory(id: "bicycle_shop", label: "Bike shop", keywords: ["cycling", "bicycle", "repair"], tags: ["shop": "bicycle"]),
        MissingPlaceCategory(id: "gym", label: "Gym / Fitness centre", keywords: ["workout", "exercise", "weights"], tags: ["leisure": "fitness_centre"]),
        MissingPlaceCategory(id: "toilets", label: "Public restroom", keywords: ["toilet", "washroom", "bathroom", "wc"], tags: ["amenity": "toilets"], namedPlace: false),
        MissingPlaceCategory(id: "bench", label: "Bench", keywords: ["seat", "seating"], tags: ["amenity": "bench"], namedPlace: false),
        MissingPlaceCategory(id: "drinking_water", label: "Drinking fountain", keywords: ["water", "bottle refill"], tags: ["amenity": "drinking_water"], namedPlace: false),
    ]

    public static func search(_ query: String) -> [MissingPlaceCategory] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return all }
        return all.filter { cat in
            cat.label.lowercased().contains(q) ||
                cat.id.contains(q) ||
                cat.keywords.contains { $0.contains(q) }
        }
    }
}

public struct TagDifference: Equatable, Sendable {
    public var key: String
    public var from: String?
    public var to: String?

    public init(key: String, from: String? = nil, to: String? = nil) {
        self.key = key
        self.from = from
        self.to = to
    }
}

public struct OsmMember: Equatable, Sendable {
    public var type: String
    public var ref: Int64
    public var role: String

    public init(type: String, ref: Int64, role: String) {
        self.type = type
        self.ref = ref
        self.role = role
    }
}

public struct LoadedOsmElement: Equatable, Sendable {
    public var type: String
    public var id: Int64
    public var version: Int
    public var lat: Double?
    public var lon: Double?
    public var nodes: [Int64]
    public var members: [OsmMember]
    public var tags: [String: String]

    public var osmId: String { "\(type)/\(id)" }

    public init(
        type: String,
        id: Int64,
        version: Int,
        lat: Double? = nil,
        lon: Double? = nil,
        nodes: [Int64] = [],
        members: [OsmMember] = [],
        tags: [String: String] = [:]
    ) {
        self.type = type
        self.id = id
        self.version = version
        self.lat = lat
        self.lon = lon
        self.nodes = nodes
        self.members = members
        self.tags = tags
    }
}

public struct NearbyOsmFeature: Identifiable, Equatable, Sendable {
    public var osmId: String
    public var name: String
    public var point: LonLat
    public var tags: [String: String]
    public var distanceMeters: Double

    public var id: String { osmId }

    public init(osmId: String, name: String, point: LonLat, tags: [String: String], distanceMeters: Double) {
        self.osmId = osmId
        self.name = name
        self.point = point
        self.tags = tags
        self.distanceMeters = distanceMeters
    }
}

public struct OsmUploadResult: Equatable, Sendable {
    public var changesetId: Int64
    public var changesetUrl: String
    public var createdFeature: String?
    public var featureUrl: String?

    public init(changesetId: Int64, changesetUrl: String, createdFeature: String? = nil, featureUrl: String? = nil) {
        self.changesetId = changesetId
        self.changesetUrl = changesetUrl
        self.createdFeature = createdFeature
        self.featureUrl = featureUrl
    }
}

public struct OsmNoteResult: Equatable, Sendable {
    public var noteId: Int64?
    public var url: String?

    public init(noteId: Int64? = nil, url: String? = nil) {
        self.noteId = noteId
        self.url = url
    }
}

public struct OsmContributeError: Error, LocalizedError, Equatable, Sendable {
    public let status: Int
    public let message: String
    public var errorDescription: String? { message }

    public init(status: Int, message: String) {
        self.status = status
        self.message = message
    }
}

/// Exact OSM v0.6 XML builders matching src/osm-api.ts.
public enum OsmChangeBuilder {
    public static func tagDifferences(current: [String: String], changes: [String: String?]) -> [TagDifference] {
        var diffs: [TagDifference] = []
        for (key, raw) in changes.sorted(by: { $0.key < $1.key }) {
            let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines)
            let value = (trimmed?.isEmpty == false) ? trimmed : nil
            let from = current[key]
            if value != from {
                diffs.append(TagDifference(key: key, from: from, to: value))
            }
        }
        return diffs
    }

    public static func xmlEscape(_ value: String) -> String {
        var out = ""
        out.reserveCapacity(value.count)
        for ch in value {
            switch ch {
            case "&": out.append("&amp;")
            case "<": out.append("&lt;")
            case ">": out.append("&gt;")
            case "\"": out.append("&quot;")
            case "'": out.append("&apos;")
            default: out.append(ch)
            }
        }
        return out
    }

    public static func formatCoordinate(_ value: Double) -> String {
        String(format: "%.7f", locale: Locale(identifier: "en_US_POSIX"), value)
    }

    public static func changesetXml(comment: String, survey: Bool, locale: String? = nil) -> String {
        var tags: [(String, String)] = [
            ("created_by", "Wayline"),
            ("comment", String(comment.trimmingCharacters(in: .whitespacesAndNewlines).prefix(255))),
        ]
        if survey { tags.append(("source", "survey")) }
        if let locale = locale?.trimmingCharacters(in: .whitespacesAndNewlines), !locale.isEmpty {
            tags.append(("locale", String(locale.prefix(255))))
        }
        var xml = "<osm><changeset>"
        for (k, v) in tags {
            xml += "<tag k=\"\(xmlEscape(k))\" v=\"\(xmlEscape(v))\"/>"
        }
        xml += "</changeset></osm>"
        return xml
    }

    public static func modifyElementXml(
        loaded: LoadedOsmElement,
        differences: [TagDifference],
        changesetId: Int64
    ) -> String {
        var updated = loaded.tags
        for diff in differences {
            if let to = diff.to { updated[diff.key] = to } else { updated.removeValue(forKey: diff.key) }
        }
        var xml = "<osmChange version=\"0.6\" generator=\"Wayline\"><modify>"
        xml += "<\(loaded.type) id=\"\(loaded.id)\" version=\"\(loaded.version)\" changeset=\"\(changesetId)\""
        if loaded.type == "node", let lat = loaded.lat, let lon = loaded.lon {
            xml += " lat=\"\(formatCoordinate(lat))\" lon=\"\(formatCoordinate(lon))\""
        }
        xml += ">"
        if loaded.type == "way" {
            for ref in loaded.nodes { xml += "<nd ref=\"\(ref)\"/>" }
        } else if loaded.type == "relation" {
            for m in loaded.members {
                xml += "<member type=\"\(xmlEscape(m.type))\" ref=\"\(m.ref)\" role=\"\(xmlEscape(m.role))\"/>"
            }
        }
        for (k, v) in updated.sorted(by: { $0.key < $1.key }) {
            let trimmed = v.trimmingCharacters(in: .whitespacesAndNewlines)
            if k.isEmpty || trimmed.isEmpty { continue }
            xml += "<tag k=\"\(xmlEscape(k))\" v=\"\(xmlEscape(String(trimmed.prefix(255))))\"/>"
        }
        xml += "</\(loaded.type)></modify></osmChange>"
        return xml
    }

    public static func newNodeXml(point: LonLat, tags: [String: String], changesetId: Int64) -> String {
        var xml = "<osmChange version=\"0.6\" generator=\"Wayline\"><create>"
        xml += "<node id=\"-1\" lat=\"\(formatCoordinate(point.lat))\" lon=\"\(formatCoordinate(point.lon))\" changeset=\"\(changesetId)\">"
        for (k, v) in tags.sorted(by: { $0.key < $1.key }) {
            let trimmed = v.trimmingCharacters(in: .whitespacesAndNewlines)
            if k.isEmpty || trimmed.isEmpty { continue }
            xml += "<tag k=\"\(xmlEscape(k))\" v=\"\(xmlEscape(String(trimmed.prefix(255))))\"/>"
        }
        xml += "</node></create></osmChange>"
        return xml
    }

    public static func parseCreatedNodeId(_ diffXml: String) -> String? {
        let pattern = "<node[^>]*\\bold_id=\"-1\"[^>]*\\bnew_id=\"(\\d+)\"|<node[^>]*\\bnew_id=\"(\\d+)\"[^>]*\\bold_id=\"-1\""
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: diffXml, range: NSRange(diffXml.startIndex..., in: diffXml))
        else { return nil }
        for group in 1...2 {
            let range = match.range(at: group)
            if range.location != NSNotFound, let swiftRange = Range(range, in: diffXml) {
                return "node/" + diffXml[swiftRange]
            }
        }
        return nil
    }
}

/// HTTP client for OpenStreetMap OAuth 2.0, Notes, and v0.6 edits.
public final class OsmContributeClient: @unchecked Sendable {
    private let session: URLSession
    private let userAgent: String
    private let conflictMessage = "Someone changed this place on OpenStreetMap a moment ago. Open it again to see the new details."

    public init(session: URLSession = .shared, userAgent: String) {
        self.session = session
        self.userAgent = userAgent
    }

    public func exchangeCode(
        endpoint: OsmEndpoint,
        code: String,
        verifier: String,
        redirectUri: String = ContributionsConfig.mobileRedirectUri
    ) async throws -> OsmSession {
        var req = URLRequest(url: URL(string: endpoint.website.trimmingSlashes() + "/oauth2/token")!)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        req.httpBody = formEncode([
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirectUri,
            "client_id": endpoint.clientId,
            "code_verifier": verifier,
        ])
        let tokenData = try await execute(req, fallback: "The sign-in could not be completed.")
        guard let tokenJson = try? JSONSerialization.jsonObject(with: tokenData) as? [String: Any],
              let token = tokenJson["access_token"] as? String, !token.isEmpty
        else { throw OsmContributeError(status: 500, message: "The sign-in could not be completed.") }

        var userReq = URLRequest(url: URL(string: endpoint.api.trimmingSlashes() + "/api/0.6/user/details.json")!)
        userReq.setValue("application/json", forHTTPHeaderField: "Accept")
        userReq.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        userReq.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let userData = try await execute(userReq, fallback: "Your OpenStreetMap account details are unavailable.")
        guard let root = try? JSONSerialization.jsonObject(with: userData) as? [String: Any],
              let user = root["user"] as? [String: Any],
              let idNum = user["id"] as? NSNumber
        else { throw OsmContributeError(status: 500, message: "Your OpenStreetMap account details are unavailable.") }
        let displayName = (user["display_name"] as? String) ?? "OpenStreetMap user"
        return OsmSession(token: token, userId: idNum.int64Value, userName: displayName, server: endpoint.api.trimmingSlashes())
    }

    public func revokeToken(endpoint: OsmEndpoint, token: String) async {
        guard let url = URL(string: endpoint.website.trimmingSlashes() + "/oauth2/revoke") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        req.httpBody = formEncode(["token": token, "client_id": endpoint.clientId])
        _ = try? await session.data(for: req)
    }

    public func loadElement(endpoint: OsmEndpoint, osmId: String) async throws -> LoadedOsmElement {
        let parts = osmId.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "/").map(String.init)
        guard parts.count == 2, ["node", "way", "relation"].contains(parts[0]), Int64(parts[1]) != nil else {
            throw OsmContributeError(status: 400, message: "This place is not linked to OpenStreetMap.")
        }
        var req = URLRequest(url: URL(string: "\(endpoint.api.trimmingSlashes())/api/0.6/\(parts[0])/\(parts[1]).json")!)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let data: Data
        do {
            data = try await execute(req, fallback: "Could not load this place from OpenStreetMap.")
        } catch let err as OsmContributeError where err.status == 410 {
            throw OsmContributeError(status: 410, message: "This place was removed from OpenStreetMap.")
        }
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let elements = root["elements"] as? [[String: Any]],
              let el = elements.first
        else { throw OsmContributeError(status: 404, message: "This place was removed from OpenStreetMap.") }
        return parseElement(el)
    }

    public func saveTags(
        endpoint: OsmEndpoint,
        token: String,
        loaded: LoadedOsmElement,
        changes: [String: String?],
        comment: String,
        survey: Bool,
        locale: String? = nil
    ) async throws -> OsmUploadResult? {
        let diffs = OsmChangeBuilder.tagDifferences(current: loaded.tags, changes: changes)
        if diffs.isEmpty { return nil }
        return try await uploadChange(endpoint: endpoint, token: token, comment: comment, survey: survey, locale: locale) { id in
            OsmChangeBuilder.modifyElementXml(loaded: loaded, differences: diffs, changesetId: id)
        }
    }

    public func createPlace(
        endpoint: OsmEndpoint,
        token: String,
        point: LonLat,
        tags: [String: String],
        comment: String,
        survey: Bool,
        locale: String? = nil
    ) async throws -> OsmUploadResult {
        try await uploadChange(endpoint: endpoint, token: token, comment: comment, survey: survey, locale: locale) { id in
            OsmChangeBuilder.newNodeXml(point: point, tags: tags, changesetId: id)
        }
    }

    public func createNote(
        endpoint: OsmEndpoint,
        token: String?,
        point: LonLat,
        text: String
    ) async throws -> OsmNoteResult {
        var req = URLRequest(url: URL(string: endpoint.api.trimmingSlashes() + "/api/0.6/notes.json")!)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        if let token, !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        req.httpBody = formEncode([
            "lat": OsmChangeBuilder.formatCoordinate(point.lat),
            "lon": OsmChangeBuilder.formatCoordinate(point.lon),
            "text": text,
        ])
        let data = try await execute(req, fallback: "Could not send note to OpenStreetMap.")
        let props = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["properties"] as? [String: Any]
        let id = (props?["id"] as? NSNumber)?.int64Value
        let url = id.map { "\(endpoint.website.trimmingSlashes())/note/\($0)" }
        return OsmNoteResult(noteId: id, url: url)
    }

    public func featuresNear(
        endpoint: OsmEndpoint,
        point: LonLat,
        metres: Double = 60
    ) async throws -> [NearbyOsmFeature] {
        let dLat = metres / 111_320.0
        let dLon = dLat / max(0.2, cos(point.lat * .pi / 180.0))
        let bbox = [point.lon - dLon, point.lat - dLat, point.lon + dLon, point.lat + dLat]
            .map(OsmChangeBuilder.formatCoordinate)
            .joined(separator: ",")
        var req = URLRequest(url: URL(string: "\(endpoint.api.trimmingSlashes())/api/0.6/map.json?bbox=\(bbox)")!)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let data = try await execute(req, fallback: "Could not check nearby places on OpenStreetMap.")
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let elements = root["elements"] as? [[String: Any]]
        else { return [] }
        var nodes: [Int64: LonLat] = [:]
        for obj in elements where (obj["type"] as? String) == "node" {
            if let id = (obj["id"] as? NSNumber)?.int64Value,
               let lat = (obj["lat"] as? NSNumber)?.doubleValue,
               let lon = (obj["lon"] as? NSNumber)?.doubleValue {
                nodes[id] = LonLat(lon, lat)
            }
        }
        var found: [NearbyOsmFeature] = []
        for obj in elements {
            guard let type = obj["type"] as? String, type != "relation",
                  let rawTags = obj["tags"] as? [String: Any],
                  let id = (obj["id"] as? NSNumber)?.int64Value
            else { continue }
            var tags: [String: String] = [:]
            for (k, v) in rawTags { if let s = v as? String { tags[k] = s } }
            guard let name = tags["name"]?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { continue }
            let featurePoint: LonLat?
            if type == "node" {
                featurePoint = nodes[id]
            } else {
                let refs = (obj["nodes"] as? [NSNumber])?.map(\.int64Value) ?? []
                let corners = refs.compactMap { nodes[$0] }
                if corners.isEmpty {
                    featurePoint = nil
                } else {
                    let lon = corners.map(\.lon).reduce(0, +) / Double(corners.count)
                    let lat = corners.map(\.lat).reduce(0, +) / Double(corners.count)
                    featurePoint = LonLat(lon, lat)
                }
            }
            guard let pt = featurePoint else { continue }
            let dist = approximateMeters(point, pt)
            if dist <= metres {
                found.append(NearbyOsmFeature(osmId: "\(type)/\(id)", name: name, point: pt, tags: tags, distanceMeters: dist))
            }
        }
        return found.sorted { $0.distanceMeters < $1.distanceMeters }
    }

    private func uploadChange(
        endpoint: OsmEndpoint,
        token: String,
        comment: String,
        survey: Bool,
        locale: String?,
        buildXml: (Int64) -> String
    ) async throws -> OsmUploadResult {
        var createReq = URLRequest(url: URL(string: endpoint.api.trimmingSlashes() + "/api/0.6/changeset/create")!)
        createReq.httpMethod = "PUT"
        createReq.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        createReq.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        createReq.setValue("text/xml; charset=utf-8", forHTTPHeaderField: "Content-Type")
        createReq.httpBody = Data(OsmChangeBuilder.changesetXml(comment: comment, survey: survey, locale: locale).utf8)
        let idData = try await execute(createReq, fallback: "OpenStreetMap did not open a changeset.")
        guard let idStr = String(data: idData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              let id = Int64(idStr)
        else { throw OsmContributeError(status: 500, message: "OpenStreetMap did not open a changeset.") }
        defer {
            let closeUrl = URL(string: "\(endpoint.api.trimmingSlashes())/api/0.6/changeset/\(id)/close")!
            var closeReq = URLRequest(url: closeUrl)
            closeReq.httpMethod = "PUT"
            closeReq.setValue(userAgent, forHTTPHeaderField: "User-Agent")
            closeReq.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            Task { _ = try? await self.session.data(for: closeReq) }
        }
        var uploadReq = URLRequest(url: URL(string: "\(endpoint.api.trimmingSlashes())/api/0.6/changeset/\(id)/upload")!)
        uploadReq.httpMethod = "POST"
        uploadReq.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        uploadReq.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        uploadReq.setValue("text/xml; charset=utf-8", forHTTPHeaderField: "Content-Type")
        uploadReq.httpBody = Data(buildXml(id).utf8)
        let diffData: Data
        do {
            diffData = try await execute(uploadReq, fallback: "OpenStreetMap did not accept the change.")
        } catch let err as OsmContributeError where err.status == 409 {
            throw OsmContributeError(status: 409, message: conflictMessage)
        }
        let diffXml = String(data: diffData, encoding: .utf8) ?? ""
        let created = OsmChangeBuilder.parseCreatedNodeId(diffXml)
        let site = endpoint.website.trimmingSlashes()
        return OsmUploadResult(
            changesetId: id,
            changesetUrl: "\(site)/changeset/\(id)",
            createdFeature: created,
            featureUrl: created.map { "\(site)/\($0)" }
        )
    }

    private func parseElement(_ obj: [String: Any]) -> LoadedOsmElement {
        let type = (obj["type"] as? String) ?? "node"
        let id = (obj["id"] as? NSNumber)?.int64Value ?? 0
        let version = (obj["version"] as? NSNumber)?.intValue ?? 1
        let lat = (obj["lat"] as? NSNumber)?.doubleValue
        let lon = (obj["lon"] as? NSNumber)?.doubleValue
        let nodes = (obj["nodes"] as? [NSNumber])?.map(\.int64Value) ?? []
        let members: [OsmMember] = (obj["members"] as? [[String: Any]] ?? []).compactMap { m in
            guard let t = m["type"] as? String, let ref = (m["ref"] as? NSNumber)?.int64Value else { return nil }
            return OsmMember(type: t, ref: ref, role: (m["role"] as? String) ?? "")
        }
        var tags: [String: String] = [:]
        if let raw = obj["tags"] as? [String: Any] {
            for (k, v) in raw { if let s = v as? String { tags[k] = s } }
        }
        return LoadedOsmElement(type: type, id: id, version: version, lat: lat, lon: lon, nodes: nodes, members: members, tags: tags)
    }

    private func formEncode(_ pairs: [String: String]) -> Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let encoded = pairs.map { key, value in
            let k = key.addingPercentEncoding(withAllowedCharacters: allowed) ?? key
            let v = value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
            return "\(k)=\(v)"
        }.joined(separator: "&")
        return Data(encoded.utf8)
    }

    private func execute(_ request: URLRequest, fallback: String) async throws -> Data {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw OsmContributeError(status: 0, message: "OpenStreetMap could not be reached. Check your connection.")
        }
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(code) else {
            let text = String(data: data, encoding: .utf8) ?? ""
            let friendly: String
            switch code {
            case 401, 403: friendly = "OpenStreetMap needs you to sign in again."
            case 429: friendly = "OpenStreetMap is limiting requests right now. Try again in a few minutes."
            case 500...599: friendly = "OpenStreetMap is unavailable right now. Try again later."
            default: friendly = text.isEmpty ? fallback : String(text.prefix(240))
            }
            throw OsmContributeError(status: code, message: friendly)
        }
        return data
    }
}
