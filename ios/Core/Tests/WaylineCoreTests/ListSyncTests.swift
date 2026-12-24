import XCTest
@testable import WaylineCore

final class ListSyncTests: XCTestCase {
    private let key = Data(repeating: 3, count: 32).base64EncodedString()
        .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    private let webItem = "f2KGSk1Q6TKjLtUF00afZH9Aob7wVLXybVMvbg6kuigYr57Vum5DDF_jewXAP-mD4ad6WfbsLOkecOOBPMC51LjhiEciXAk2LnjAL7KDGoG316ZEwUk8OqlIBCBzfvfEwW5ZQJg9po1dlvbROkJZ0tdC17KbwrzuM8BxB1tZ783pDq2w0gsemaVqyoGMETY6x0N2T5eiJIacao8zA66tZ1PKL00JYG6daUMuahVnqSgXLXY4Ef5EC661mtfgW_18lGpXOTJpohlALUAH3QEEmnY"

    private func place(_ n: Int) -> Place {
        Place(id: "osm:node:\(n)", name: "Place \(n)", point: LonLat(Double(n) / 10, Double(n) / 10), kind: "cafe", osmId: "node/\(n)")
    }

    /// An item the web app sealed with this key (made with src/list-sync.ts), so the phone reads exactly its format.
    func testOpensAnItemTheWebAppSealed() throws {
        let crypto = ListSyncCrypto(key: key)!
        XCTAssertEqual(crypto.itemId("list:favourites"), "s-wxaBZKNNoVq1lRcf7HXqNgKMJS5etQ")
        XCTAssertEqual(crypto.itemId("key check"), "JDjGTrx3tZXfhX7p_0PoDh5IwIfCKha1")
        let opened = try crypto.open("s-wxaBZKNNoVq1lRcf7HXqNgKMJS5etQ", webItem).objectValue!
        XCTAssertEqual(opened["key"], .string("list:favourites"))
        XCTAssertEqual(opened["record"]?.objectValue?["name"], .string("Best"))
        XCTAssertThrowsError(try crypto.open(crypto.itemId("list:trips"), webItem))
        let sealed = try crypto.seal("x", .string("hello"))
        XCTAssertEqual(try crypto.open("x", sealed), .string("hello"))
    }

    func testListsTurnIntoItemsAndBackUnchanged() {
        var state = SavedListRules.read(nil, now: 1000)
        state = SavedListRules.togglePlace(state, "favourites", place(1), now: 2000)
        state = SavedListRules.togglePlace(state, "favourites", place(2), now: 3000)
        let records = ListRecords.records(state)
        XCTAssertEqual(records.count, state.lists.count + 2)
        XCTAssertEqual(ListRecords.lists(records), state)
    }

    private final class FakeServer: ListSyncServer, @unchecked Sendable {
        var items: [String: (seq: Int64, data: String?)] = [:]
        var seq: Int64 = 0
        var seen: [String] = []
        func changes(since: Int64) async throws -> SyncChanges {
            let changes = items.filter { $0.value.seq > since }.map { SyncChange(item: $0.key, seq: $0.value.seq, data: $0.value.data) }
                .sorted { $0.seq < $1.seq }
            return SyncChanges(changes: changes, latest: max(since, seq), more: false)
        }
        func send(since: Int64, changes: [SyncChange]) async throws -> SyncChanges {
            for change in changes {
                seq += 1
                items[change.item] = (seq, change.data)
                if let data = change.data { seen.append(data) }
            }
            return try await self.changes(since: since)
        }
    }

    private final class Device {
        let server: FakeServer
        let crypto: ListSyncCrypto
        var lists = SavedListRules.read(nil, now: 1000)
        var state: ListSyncState?
        init(_ server: FakeServer, key: String) {
            self.server = server
            crypto = ListSyncCrypto(key: key)!
        }
        func run() async throws {
            for _ in 0..<2 {
                let result = try await ListSync.sync(server: server, crypto: crypto, saved: state, current: lists)
                lists = result.lists
                state = result.state
            }
        }
    }

    private func names(_ state: SavedLists, _ id: String = "favourites") -> [String] {
        SavedListRules.places(SavedListRules.listById(state, id)!).map(\.name)
    }

    func testTwoDevicesConverge() async throws {
        let server = FakeServer()
        let phone = Device(server, key: key)
        let tablet = Device(server, key: key)
        try await phone.run()
        try await tablet.run()
        phone.lists = SavedListRules.togglePlace(phone.lists, "favourites", place(1), now: 2000)
        try await phone.run()
        try await tablet.run()
        XCTAssertEqual(names(tablet.lists), ["Place 1"])
        phone.lists = SavedListRules.togglePlace(phone.lists, "favourites", place(2), now: 3000)
        tablet.lists = SavedListRules.renameList(SavedListRules.togglePlace(tablet.lists, "favourites", place(3), now: 4000), "favourites", name: "Best")
        try await phone.run()
        try await tablet.run()
        try await phone.run()
        XCTAssertEqual(phone.lists, tablet.lists)
        XCTAssertEqual(names(phone.lists).sorted(), ["Place 1", "Place 2", "Place 3"])
        XCTAssertEqual(phone.lists.lists[0].name, "Best")
    }

    func testANewDeviceTakesTheAccountsLists() async throws {
        let server = FakeServer()
        let phone = Device(server, key: key)
        phone.lists = SavedListRules.renameList(SavedListRules.togglePlace(phone.lists, "favourites", place(1), now: 2000), "favourites", name: "Best")
        try await phone.run()
        let tablet = Device(server, key: key)
        tablet.lists = SavedListRules.togglePlace(tablet.lists, "want-to-go", place(9), now: 2500)
        try await tablet.run()
        try await phone.run()
        XCTAssertEqual(tablet.lists.lists[0].name, "Best")
        XCTAssertEqual(names(phone.lists, "want-to-go"), ["Place 9"])
        XCTAssertEqual(phone.lists, tablet.lists)
    }
}
