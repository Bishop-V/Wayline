import CryptoKit
import Foundation

// Keeps saved lists in step across a person's signed-in devices, through their home server. Mirrors the web app's
// src/list-sync.ts and android/core/.../ListSync.kt: the same items, keys, encryption and merge rules, so a phone
// and a browser read each other's changes. The key comes from the home server, which keeps it, so whoever runs the
// server could read the lists.

/// A change log entry from the server: an encrypted item, or a removal when `data` is nil.
public struct SyncChange: Codable, Equatable, Sendable {
    public var item: String
    public var seq: Int64
    public var data: String?

    private enum CodingKeys: String, CodingKey { case item, seq, data }

    public init(item: String, seq: Int64 = 0, data: String?) {
        self.item = item
        self.seq = seq
        self.data = data
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        item = try container.decode(String.self, forKey: .item)
        seq = try container.decodeIfPresent(Int64.self, forKey: .seq) ?? 0
        data = try container.decodeIfPresent(String.self, forKey: .data)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(item, forKey: .item)
        try container.encode(data, forKey: .data)
    }
}

public struct SyncChanges: Codable, Equatable, Sendable {
    public var changes: [SyncChange]
    public var latest: Int64
    public var more: Bool

    public init(changes: [SyncChange], latest: Int64, more: Bool) {
        self.changes = changes
        self.latest = latest
        self.more = more
    }
}

/// What this device remembers between syncs: where it got to, and each item as it last agreed with the server.
public struct ListSyncState: Codable, Equatable, Sendable {
    public var seq: Int64
    public var known: [String: String]
    public var keyCheck: String?
}

/// The server side of a sync, so the sync itself can be tested without a network.
public protocol ListSyncServer: Sendable {
    func changes(since: Int64) async throws -> SyncChanges
    func send(since: Int64, changes: [SyncChange]) async throws -> SyncChanges
}

public enum ListRecords {
    /// A record's JSON with keys sorted, so the same record always reads the same whichever device wrote it.
    public static func canonical(_ value: JSONValue) -> String {
        switch value {
        case .object(let object):
            return "{" + object.keys.sorted().map { canonical(.string($0)) + ":" + canonical(object[$0]!) }.joined(separator: ",") + "}"
        case .array(let items): return "[" + items.map(canonical).joined(separator: ",") + "]"
        case .string(let text):
            let data = (try? JSONEncoder().encode(text)) ?? Data()
            return String(decoding: data, as: UTF8.self)
        case .number(let number):
            if number == number.rounded(), abs(number) < 1e15 { return String(Int64(number)) }
            return String(number)
        case .bool(let flag): return flag ? "true" : "false"
        case .null: return "null"
        }
    }

    /// Every list and entry as an item, under a key that names it on this device only.
    public static func records(_ state: SavedLists) -> [String: [String: JSONValue]] {
        var records: [String: [String: JSONValue]] = [:]
        for (position, list) in state.lists.enumerated() {
            var record: [String: JSONValue] = [
                "kind": .string("list"), "id": .string(list.id), "name": .string(list.name),
                "description": .string(list.description), "icon": .string(list.icon), "color": .string(list.color),
                "shown": .bool(list.shown), "position": .number(Double(position)),
            ]
            if let starter = list.starter { record["starter"] = .string(starter) }
            records["list:" + list.id] = record
            for (index, entry) in list.entries.enumerated() {
                let key = SavedListRules.placeKey(id: entry.place["id"]?.stringValue ?? "", osm: entry.place["osm"]?.stringValue)
                var item: [String: JSONValue] = [
                    "kind": .string("entry"), "list": .string(list.id), "place": .object(entry.place),
                    "savedAt": .number(Double(entry.savedAt)), "position": .number(Double(index)),
                ]
                if let note = entry.note, !note.isEmpty { item["note"] = .string(note) }
                records["entry:\(list.id):\(key)"] = item
            }
        }
        return records
    }

    /// The lists the items make, in their order. Entries of a list that no longer exists are dropped.
    public static func lists(_ records: [String: [String: JSONValue]]) -> SavedLists {
        func number(_ record: [String: JSONValue], _ key: String) -> Double { record[key]?.numberValue ?? 0 }
        func text(_ record: [String: JSONValue], _ key: String) -> String { record[key]?.stringValue ?? "" }
        let lists = records.values.filter { text($0, "kind") == "list" }
            .sorted { (number($0, "position"), text($0, "id")) < (number($1, "position"), text($1, "id")) }
        let entries = records.values.filter { text($0, "kind") == "entry" }
            .sorted { (number($0, "position"), number($0, "savedAt")) < (number($1, "position"), number($1, "savedAt")) }
        let stored: JSONValue = .object([
            "version": .number(1),
            "lists": .array(lists.map { list in
                var fields = list.filter { $0.key != "kind" && $0.key != "position" }
                fields["entries"] = .array(entries.filter { text($0, "list") == text(list, "id") }.map { entry in
                    .object(entry.filter { ["place", "savedAt", "note"].contains($0.key) })
                })
                return .object(fields)
            }),
        ])
        return SavedListRules.read(try? JSONEncoder().encode(stored))
    }

    public struct Merge {
        public var next: [String: [String: JSONValue]]
        public var push: [String: [String: JSONValue]?]
    }

    /// Puts the server's changes into this device's items. A change this device made since the last sync, which the
    /// server hasn't seen yet, is kept over the server's. Returns the items to keep and the changes to send.
    public static func merge(local: [String: [String: JSONValue]], known: [String: String], remote: [String: [String: JSONValue]?]) -> Merge {
        var next = local
        var base = known
        func same(_ record: [String: JSONValue]?, _ text: String?) -> Bool { record.map { canonical(.object($0)) } == text }
        for (key, record) in remote {
            if let record { base[key] = canonical(.object(record)) } else { base.removeValue(forKey: key) }
            if !same(local[key], known[key]) { continue }
            if let record { next[key] = record } else { next.removeValue(forKey: key) }
        }
        // A list removed elsewhere takes its entries with it.
        let listIds = Set(next.values.filter { $0["kind"]?.stringValue == "list" }.compactMap { $0["id"]?.stringValue })
        next = next.filter { $0.value["kind"]?.stringValue != "entry" || listIds.contains($0.value["list"]?.stringValue ?? "") }
        var push: [String: [String: JSONValue]?] = [:]
        for (key, record) in next where !same(record, base[key]) { push[key] = .some(record) }
        for key in base.keys where next[key] == nil { push[key] = .some(nil) }
        return Merge(next: next, push: push)
    }
}

private func base64url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}

private func fromBase64url(_ text: String) -> Data? {
    var plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    plain += String(repeating: "=", count: (4 - plain.count % 4) % 4)
    return Data(base64Encoded: plain)
}

/// The account's key, split into one for encrypting items and one for naming them, exactly as the web app does.
public struct ListSyncCrypto: Sendable {
    private let sealing: SymmetricKey
    private let naming: SymmetricKey

    public init?(key: String) {
        guard let raw = fromBase64url(key) else { return nil }
        let secret = SymmetricKey(data: raw)
        func derive(_ info: String) -> SymmetricKey {
            HKDF<SHA256>.deriveKey(inputKeyMaterial: secret, salt: Data(), info: Data(info.utf8), outputByteCount: 32)
        }
        sealing = derive("wayline list sync v1: items")
        naming = derive("wayline list sync v1: ids")
    }

    /// The id the server knows an item by, which only this account's devices can work out.
    public func itemId(_ name: String) -> String {
        base64url(Data(HMAC<SHA256>.authenticationCode(for: Data(name.utf8), using: naming)).prefix(24))
    }

    public func seal(_ itemId: String, _ value: JSONValue) throws -> String {
        let box = try AES.GCM.seal(try JSONEncoder().encode(value), using: sealing, authenticating: Data(itemId.utf8))
        guard let combined = box.combined else { throw WaylineError("That item could not be sealed.") }
        return base64url(combined)
    }

    /// Opens an item; throws when it was sealed with another key or under another id.
    public func open(_ itemId: String, _ data: String) throws -> JSONValue {
        guard let bytes = fromBase64url(data), bytes.count > 28 else { throw WaylineError("That item could not be read.") }
        let box = try AES.GCM.SealedBox(combined: bytes)
        let plain = try AES.GCM.open(box, using: sealing, authenticating: Data(itemId.utf8))
        return try JSONDecoder().decode(JSONValue.self, from: plain)
    }
}

/// What a sync came to: the lists to keep, and what to remember for next time.
public struct ListSyncResult: Sendable {
    public var lists: SavedLists
    public var state: ListSyncState
    public var changed: Bool
    public var again: Bool
}

public enum ListSync {
    /// One sync: reads what changed on the server since last time, keeps this device's own unsent changes over the
    /// server's, and sends this device's changes back. `saved` is nil on this device's first sync for the account.
    public static func sync(server: ListSyncServer, crypto: ListSyncCrypto, saved: ListSyncState?, current: SavedLists) async throws -> ListSyncResult {
        let keyCheck = crypto.itemId("key check")
        // A new key starts over as a first sync: items under the old key no longer open, and their ids don't match.
        let state = saved.flatMap { $0.keyCheck == nil || $0.keyCheck == keyCheck ? $0 : nil }
        var known = state?.known ?? [:]
        var since = state?.seq ?? 0
        let local = ListRecords.records(current)
        var names: [String: String] = [:]
        for key in Set(known.keys).union(local.keys) { names[crypto.itemId(key)] = key }
        var remote: [String: [String: JSONValue]?] = [:]
        while true {
            let page = try await server.changes(since: since)
            for change in page.changes {
                guard let data = change.data else {
                    if let key = names[change.item] { remote[key] = .some(nil) }
                    continue
                }
                // An item that doesn't open with this account's key, or whose id doesn't match its name, is skipped.
                guard let opened = try? crypto.open(change.item, data), let object = opened.objectValue,
                      let key = object["key"]?.stringValue, let record = object["record"]?.objectValue,
                      ["list", "entry"].contains(record["kind"]?.stringValue ?? ""),
                      crypto.itemId(key) == change.item else { continue }
                remote[key] = .some(record)
            }
            since = page.latest
            if !page.more { break }
        }
        // The first sync for this account on this device: where the server already has an item, its copy wins, so a
        // new device's untouched starter lists don't undo changes made elsewhere. Items only here are sent.
        if state == nil {
            for key in remote.keys { if let record = local[key] { known[key] = ListRecords.canonical(.object(record)) } }
        }
        let merge = ListRecords.merge(local: local, known: known, remote: remote)
        let merged = ListRecords.lists(merge.next)
        var seq = since
        var again = false
        if !merge.push.isEmpty {
            var sent = Set<String>()
            var changes: [SyncChange] = []
            for (key, record) in merge.push {
                let item = crypto.itemId(key)
                sent.insert(item)
                let data = try record.map { try crypto.seal(item, .object(["key": .string(key), "record": .object($0)])) }
                changes.append(SyncChange(item: item, data: data))
            }
            var start = 0
            while start < changes.count {
                let chunk = Array(changes[start..<min(start + 500, changes.count)])
                let answer = try await server.send(since: seq, changes: chunk)
                // Another device's change in the same moment is read on the next sync.
                if answer.changes.contains(where: { !sent.contains($0.item) }) { again = true } else { seq = answer.latest }
                start += 500
            }
        }
        let settled = ListRecords.records(merged).mapValues { ListRecords.canonical(.object($0)) }
        return ListSyncResult(
            lists: merged,
            state: ListSyncState(seq: seq, known: settled, keyCheck: keyCheck),
            changed: merged != current,
            again: again
        )
    }
}
