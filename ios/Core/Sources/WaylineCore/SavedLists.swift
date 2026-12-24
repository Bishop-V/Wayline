import Foundation

// Saved lists: several named lists of places, kept on this device and private. Mirrors src/saved-lists.ts in the web
// app and android/core/.../SavedLists.kt, with the same starter lists, icons, colours and rules.
//
// Lists are stored in the web app's own JSON shape, so the encrypted sync between a person's devices can carry them
// unchanged. Each entry keeps its place as the JSON it was saved with, so fields this app doesn't use survive.

/// Any JSON value, so a saved place keeps fields this app doesn't read.
public enum JSONValue: Equatable, Sendable, Codable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }

    var stringValue: String? { if case .string(let value) = self { return value }; return nil }
    var numberValue: Double? { if case .number(let value) = self { return value }; return nil }
    var objectValue: [String: JSONValue]? { if case .object(let value) = self { return value }; return nil }
    var arrayValue: [JSONValue]? { if case .array(let value) = self { return value }; return nil }
}

/// A place on a list, as it was when saved.
public struct SavedEntry: Equatable, Sendable, Codable {
    public var place: [String: JSONValue]
    public var savedAt: Int64
    public var note: String?
}

public struct SavedList: Equatable, Identifiable, Sendable, Codable {
    public var id: String
    public var name: String
    public var description: String
    /// A name from `SavedListRules.iconNames`, or an emoji.
    public var icon: String
    public var color: String
    public var shown: Bool
    /// Set on the four lists everyone starts with. They can be renamed but not deleted.
    public var starter: String?
    public var entries: [SavedEntry]
}

public struct SavedLists: Equatable, Sendable, Codable {
    public var version: Int
    public var lists: [SavedList]
}

/// A place on a list shown on the map, with that list's look.
public struct SavedPin: Equatable, Sendable {
    public var place: Place
    public var icon: String
    public var color: String
    public var listName: String
}

public enum SavedListRules {
    /// Saved places show as pins from this zoom, where other place pins start, as on the web.
    public static let pinMinZoom = 10.5
    public static let maxName = 60
    public static let maxDescription = 300

    /// The drawn icons a list can have; any single emoji works too.
    public static let iconNames: Set<String> = [
        "heart", "flag", "luggage", "bookmark", "star", "utensils", "coffee", "house", "briefcase", "camera", "music",
        "tree-pine", "mountain", "shopping-bag", "dumbbell", "plane", "gift", "book-open", "graduation-cap", "sparkles",
    ]

    /// Colours for lists people make, taken in turn. Each is dark enough for a white icon on it.
    public static let listColors = ["#b45309", "#0e7490", "#7c3aed", "#be123c", "#15803d", "#4338ca", "#a21caf", "#475569"]

    private struct Starter {
        let id: String
        let name: String
        let icon: String
        let color: String
    }

    private static let starters = [
        Starter(id: "favourites", name: "Favourites", icon: "heart", color: "#c2185b"),
        Starter(id: "want-to-go", name: "Want to go", icon: "flag", color: "#00796b"),
        Starter(id: "trips", name: "Trips", icon: "luggage", color: "#6a1b9a"),
        Starter(id: "saved", name: "Saved places", icon: "bookmark", color: "#2f5fb3"),
    ]

    private static func starterList(_ starter: Starter) -> SavedList {
        SavedList(id: starter.id, name: starter.name, description: "", icon: starter.icon, color: starter.color, shown: true,
                  starter: starter.id, entries: [])
    }

    public static func cleanText(_ value: String?, limit: Int) -> String {
        guard let value else { return "" }
        let collapsed = value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return String(collapsed.prefix(limit))
    }

    /// One emoji, or a drawn icon's name. Emoji are told apart by having no letters or digits.
    public static func validIcon(_ icon: String?) -> Bool {
        guard let icon else { return false }
        if iconNames.contains(icon) { return true }
        return !icon.isEmpty && icon.utf16.count <= 16 && icon.count == 1
            && !icon.contains { $0.isLetter || $0.isNumber || $0.isWhitespace }
    }

    private static func isOsmReference(_ value: String) -> Bool {
        let parts = value.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count == 2 && ["node", "way", "relation"].contains(String(parts[0])) && !parts[1].isEmpty
            && parts[1].allSatisfy { $0.isASCII && $0.isNumber }
    }

    /// The key a place has on the map and across devices: its OpenStreetMap feature, or its own id.
    public static func placeKey(id: String, osm: String?) -> String {
        if let osm, isOsmReference(osm) { return osm }
        for prefix in ["osm:", "motis:"] where id.hasPrefix(prefix) {
            let rest = String(id.dropFirst(prefix.count))
            if isOsmReference(rest) { return rest }
            let parts = rest.split(separator: ":", omittingEmptySubsequences: false)
            if prefix == "osm:", parts.count == 2 {
                let reference = "\(parts[0])/\(parts[1])"
                if isOsmReference(reference) { return reference }
            }
        }
        // Places picked from the web map's own index carry the OSM type in the high bits of their number.
        for prefix in ["pois:", "places:"] where id.hasPrefix(prefix) {
            if let encoded = Int64(id.dropFirst(prefix.count)), encoded >= 0 {
                let step: Int64 = 1 << 44
                let types = ["", "node", "way", "relation"]
                let index = Int(encoded / step)
                if index > 0, index < types.count { return "\(types[index])/\(encoded % step)" }
            }
        }
        return id
    }

    public static func placeKey(_ place: Place) -> String { placeKey(id: place.id, osm: place.osmId) }

    private static func entryKey(_ entry: SavedEntry) -> String {
        placeKey(id: entry.place["id"]?.stringValue ?? "", osm: entry.place["osm"]?.stringValue)
    }

    /// The place as the web app keeps it: id, name, point, kind and, when known, area, address and OSM feature.
    public static func placeJSON(_ place: Place) -> [String: JSONValue] {
        var value: [String: JSONValue] = [
            "id": .string(place.id),
            "name": .string(place.name),
            "point": .array([.number(place.point.lon), .number(place.point.lat)]),
            "kind": .string(place.kind),
        ]
        if let area = place.area { value["area"] = .string(area) }
        if let address = place.address { value["address"] = .string(address) }
        let key = placeKey(place)
        if isOsmReference(key) { value["osm"] = .string(key) }
        return value
    }

    /// The place an entry was saved with, or nil when what's stored isn't a place.
    public static func place(_ entry: SavedEntry) -> Place? { placeFrom(entry.place) }

    private static func placeFrom(_ value: [String: JSONValue]) -> Place? {
        guard let id = value["id"]?.stringValue, let name = value["name"]?.stringValue,
              let point = value["point"]?.arrayValue?.compactMap({ $0.numberValue }), point.count == 2,
              point.allSatisfy({ $0.isFinite }) else { return nil }
        let osm = value["osm"]?.stringValue
        return Place(
            id: id, name: name, point: LonLat(point[0], point[1]), kind: value["kind"]?.stringValue ?? "place",
            area: value["area"]?.stringValue, address: value["address"]?.stringValue,
            osmId: osm.flatMap { isOsmReference($0) ? $0 : nil }
        )
    }

    private static func cleanEntries(_ value: JSONValue?, now: Int64) -> [SavedEntry] {
        var entries: [SavedEntry] = []
        for item in value?.arrayValue ?? [] {
            guard let object = item.objectValue else { continue }
            let wrapped = object["place"]?.objectValue
            let placeObject = wrapped ?? object
            guard placeFrom(placeObject) != nil else { continue }
            let note = wrapped == nil ? "" : cleanText(object["note"]?.stringValue, limit: maxDescription)
            let entry = SavedEntry(
                place: placeObject,
                savedAt: wrapped == nil ? now : (object["savedAt"]?.numberValue).map { Int64($0) } ?? now,
                note: note.isEmpty ? nil : note
            )
            if entries.contains(where: { entryKey($0) == entryKey(entry) }) { continue }
            entries.append(entry)
        }
        return entries
    }

    private static func isColor(_ value: String) -> Bool {
        value.count == 7 && value.hasPrefix("#") && value.dropFirst().allSatisfy { $0.isHexDigit }
    }

    private static func newId(now: Int64, salt: Int) -> String {
        "list-" + String(now, radix: 36) + "-" + String(Int64.random(in: 0..<2_176_782_336) + Int64(salt), radix: 36)
    }

    public static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    /// Reads stored lists, cleaning what doesn't fit. With nothing stored, it starts the four starter lists.
    public static func read(_ raw: Data?, now: Int64 = nowMs()) -> SavedLists {
        let stored = raw.flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) }?.objectValue
        var lists: [SavedList] = []
        var counter = 0
        for item in stored?["lists"]?.arrayValue ?? [] {
            guard let object = item.objectValue else { continue }
            let starter = starters.first { $0.id == object["starter"]?.stringValue }
            if let starter, lists.contains(where: { $0.starter == starter.id }) { continue }
            var id = object["id"]?.stringValue ?? ""
            if id.isEmpty { id = newId(now: now, salt: counter); counter += 1 }
            if lists.contains(where: { $0.id == id }) { continue }
            var name = cleanText(object["name"]?.stringValue, limit: maxName)
            if name.isEmpty { name = starter?.name ?? "" }
            if name.isEmpty { continue }
            let icon = object["icon"]?.stringValue
            let color = object["color"]?.stringValue
            var shown = true
            if case .bool(false)? = object["shown"] { shown = false }
            lists.append(SavedList(
                id: id,
                name: name,
                description: cleanText(object["description"]?.stringValue, limit: maxDescription),
                icon: validIcon(icon) ? icon! : starter?.icon ?? "bookmark",
                color: color.flatMap { isColor($0) ? $0 : nil } ?? starter?.color ?? listColors[0],
                shown: shown,
                starter: starter?.id,
                entries: cleanEntries(object["entries"], now: now)
            ))
        }
        // A starter list missing from what was kept comes back empty, in its usual place.
        for (index, starter) in starters.enumerated() where !lists.contains(where: { $0.starter == starter.id }) {
            lists.insert(starterList(starter), at: min(index, lists.count))
        }
        return SavedLists(version: 1, lists: lists)
    }

    public static func encode(_ state: SavedLists) -> Data {
        (try? JSONEncoder().encode(state)) ?? Data()
    }

    private static func update(_ state: SavedLists, _ id: String, _ change: (SavedList) -> SavedList) -> SavedLists {
        var next = state
        next.lists = state.lists.map { $0.id == id ? change($0) : $0 }
        return next
    }

    public static func listById(_ state: SavedLists, _ id: String) -> SavedList? { state.lists.first { $0.id == id } }

    public static func inList(_ list: SavedList, _ place: Place) -> Bool {
        let key = placeKey(place)
        return list.entries.contains { entryKey($0) == key }
    }

    public static func listsWith(_ state: SavedLists, _ place: Place) -> [SavedList] { state.lists.filter { inList($0, place) } }

    /// Adds a place to a list, or takes it off when it's already there. New places go to the top.
    public static func togglePlace(_ state: SavedLists, _ id: String, _ place: Place, now: Int64 = nowMs()) -> SavedLists {
        update(state, id) { list in
            var next = list
            let key = placeKey(place)
            if list.entries.contains(where: { entryKey($0) == key }) {
                next.entries = list.entries.filter { entryKey($0) != key }
            } else {
                next.entries = [SavedEntry(place: placeJSON(place), savedAt: now, note: nil)] + list.entries
            }
            return next
        }
    }

    public static func removePlace(_ state: SavedLists, _ id: String, _ place: Place) -> SavedLists {
        update(state, id) { list in
            var next = list
            next.entries = list.entries.filter { entryKey($0) != placeKey(place) }
            return next
        }
    }

    /// Makes a new list with the next colour. Returns nil when the name is blank.
    public static func createList(_ state: SavedLists, name: String, icon: String = "bookmark", now: Int64 = nowMs()) -> (SavedLists, SavedList)? {
        let clean = cleanText(name, limit: maxName)
        guard !clean.isEmpty else { return nil }
        let custom = state.lists.filter { $0.starter == nil }.count
        let list = SavedList(
            id: newId(now: now, salt: state.lists.count), name: clean, description: "",
            icon: validIcon(icon) ? icon : "bookmark", color: listColors[custom % listColors.count], shown: true,
            starter: nil, entries: []
        )
        var next = state
        next.lists.append(list)
        return (next, list)
    }

    public static func renameList(_ state: SavedLists, _ id: String, name: String) -> SavedLists {
        let clean = cleanText(name, limit: maxName)
        if clean.isEmpty { return state }
        return update(state, id) { var next = $0; next.name = clean; return next }
    }

    public static func setShown(_ state: SavedLists, _ id: String, _ shown: Bool) -> SavedLists {
        update(state, id) { var next = $0; next.shown = shown; return next }
    }

    /// Deletes a list people made. Starter lists stay.
    public static func deleteList(_ state: SavedLists, _ id: String) -> SavedLists {
        var next = state
        next.lists = state.lists.filter { $0.id != id || $0.starter != nil }
        return next
    }

    /// A list's places, newest first, as they were saved.
    public static func places(_ list: SavedList) -> [Place] { list.entries.compactMap { SavedListRules.place($0) } }

    /// Places on lists shown on the map, each with the icon and colour of the first shown list it is on.
    public static func shownPins(_ state: SavedLists) -> [SavedPin] {
        var seen = Set<String>()
        var pins: [SavedPin] = []
        for list in state.lists where list.shown {
            for entry in list.entries {
                guard let place = SavedListRules.place(entry), seen.insert(placeKey(place)).inserted else { continue }
                pins.append(SavedPin(place: place, icon: list.icon, color: list.color, listName: list.name))
            }
        }
        return pins
    }

    /// A short line for a list, as the web app words it: that it's private, and how many places.
    public static func summary(_ list: SavedList) -> String {
        let count = list.entries.count
        return "Private · " + (count == 1 ? "1 place" : "\(count) places")
    }
}

/// Places opened or searched for lately that point at a place, newest first.
public func recentPlaces(_ recents: [RecentSearch]) -> [RecentSearch] {
    recents.filter { $0.placeId != nil && $0.lat != nil && $0.lon != nil }
}
