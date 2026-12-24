package io.github.bishop_v.wayline.core

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ListSyncTest {
    private val key = ListSyncCrypto.base64url(ByteArray(32) { 3 })

    private fun place(n: Int) = Place(id = "osm:node:$n", name = "Place $n", point = LonLat(n / 10.0, n / 10.0), kind = "cafe", osmId = "node/$n")

    /** An item the web app sealed with this key (made with src/list-sync.ts), so the phone reads exactly its format. */
    @Test
    fun opensAnItemTheWebAppSealed() {
        val crypto = ListSyncCrypto(key)
        assertEquals("s-wxaBZKNNoVq1lRcf7HXqNgKMJS5etQ", crypto.itemId("list:favourites"))
        assertEquals("JDjGTrx3tZXfhX7p_0PoDh5IwIfCKha1", crypto.itemId("key check"))
        val opened = crypto.open("s-wxaBZKNNoVq1lRcf7HXqNgKMJS5etQ", WEB_ITEM).jsonObject
        assertEquals("list:favourites", opened["key"]!!.jsonPrimitive.content)
        assertEquals("Best", opened["record"]!!.jsonObject["name"]!!.jsonPrimitive.content)
        // Bound to its id, and to the key.
        assertFailsWith<Exception> { crypto.open(crypto.itemId("list:trips"), WEB_ITEM) }
        assertFailsWith<Exception> { ListSyncCrypto(ListSyncCrypto.base64url(ByteArray(32) { 4 })).open("s-wxaBZKNNoVq1lRcf7HXqNgKMJS5etQ", WEB_ITEM) }
    }

    @Test
    fun listsTurnIntoItemsAndBackUnchanged() {
        var state = SavedListRules.read(null, 1000)
        state = SavedListRules.togglePlace(state, "favourites", place(1), 2000)
        state = SavedListRules.togglePlace(state, "favourites", place(2), 3000)
        val records = ListRecords.records(state)
        assertEquals(state.lists.size + 2, records.size)
        assertEquals(state, ListRecords.lists(records))
        assertEquals(ListRecords.canonical(records.values.first()), ListRecords.canonical(ListRecords.parse(records.values.first().toString())))
    }

    /** The server's change log, in memory. */
    private class FakeServer : ListSyncServer {
        val items = linkedMapOf<String, Pair<Long, String?>>()
        var seq = 0L
        val seen = mutableListOf<String>()
        override suspend fun changes(since: Long) = SyncChanges(
            items.filter { it.value.first > since }.map { SyncChange(it.key, it.value.first, it.value.second) }.sortedBy { it.seq },
            maxOf(since, seq),
            false,
        )
        override suspend fun send(since: Long, changes: List<SyncChange>): SyncChanges {
            for (change in changes) {
                items[change.item] = ++seq to change.data
                change.data?.let { seen += it }
            }
            return changes(since)
        }
    }

    private class Device(val server: FakeServer, key: String) {
        val crypto = ListSyncCrypto(key)
        var lists = SavedListRules.read(null, 1000)
        var state: ListSyncState? = null
        suspend fun run() {
            repeat(2) {
                val result = ListSync.sync(server, crypto, state, lists)
                lists = result.lists
                state = result.state
            }
        }
    }

    private fun names(state: SavedLists, id: String = "favourites") = SavedListRules.places(SavedListRules.listById(state, id)!!).map { it.name }

    @Test
    fun twoDevicesConvergeAndTheServerSeesOnlyCiphertext() = runTest {
        val server = FakeServer()
        val phone = Device(server, key)
        val tablet = Device(server, key)
        phone.run()
        tablet.run()
        phone.lists = SavedListRules.togglePlace(phone.lists, "favourites", place(1), 2000)
        phone.run()
        tablet.run()
        assertEquals(listOf("Place 1"), names(tablet.lists))
        phone.lists = SavedListRules.togglePlace(phone.lists, "favourites", place(2), 3000)
        tablet.lists = SavedListRules.renameList(SavedListRules.togglePlace(tablet.lists, "favourites", place(3), 4000), "favourites", "Best")
        phone.run()
        tablet.run()
        phone.run()
        assertEquals(phone.lists, tablet.lists)
        assertEquals(listOf("Place 1", "Place 2", "Place 3"), names(phone.lists).sorted())
        assertEquals("Best", phone.lists.lists[0].name)
        assertTrue(server.seen.none { String(ListSyncCrypto.fromBase64url(it), Charsets.ISO_8859_1).contains("Place") })
    }

    @Test
    fun aNewDeviceTakesTheAccountsListsAndAddsWhatOnlyItHas() = runTest {
        val server = FakeServer()
        val phone = Device(server, key)
        phone.lists = SavedListRules.renameList(SavedListRules.togglePlace(phone.lists, "favourites", place(1), 2000), "favourites", "Best")
        phone.run()
        val tablet = Device(server, key)
        tablet.lists = SavedListRules.togglePlace(tablet.lists, "want-to-go", place(9), 2500)
        tablet.run()
        phone.run()
        assertEquals("Best", tablet.lists.lists[0].name)
        assertEquals(listOf("Place 1"), names(tablet.lists))
        assertEquals(listOf("Place 9"), names(phone.lists, "want-to-go"))
        assertEquals(phone.lists, tablet.lists)
    }

    @Test
    fun aNewKeyStartsOverWithoutLosingTheLists() = runTest {
        val server = FakeServer()
        val phone = Device(server, key)
        phone.lists = SavedListRules.togglePlace(phone.lists, "favourites", place(1), 2000)
        phone.run()
        val before = phone.state!!.keyCheck
        val result = ListSync.sync(server, ListSyncCrypto(ListSyncCrypto.base64url(ByteArray(32) { 5 })), phone.state, phone.lists)
        assertFalse(result.state.keyCheck == before)
        assertEquals(listOf("Place 1"), names(result.lists))
    }

    private companion object {
        const val WEB_ITEM = "f2KGSk1Q6TKjLtUF00afZH9Aob7wVLXybVMvbg6kuigYr57Vum5DDF_jewXAP-mD4ad6WfbsLOkecOOBPMC51LjhiEciXAk2LnjAL7KDGoG316ZEwUk8OqlIBCBzfvfEwW5ZQJg9po1dlvbROkJZ0tdC17KbwrzuM8BxB1tZ783pDq2w0gsemaVqyoGMETY6x0N2T5eiJIacao8zA66tZ1PKL00JYG6daUMuahVnqSgXLXY4Ef5EC661mtfgW_18lGpXOTJpohlALUAH3QEEmnY"
    }
}
