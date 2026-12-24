package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// Keeps saved lists in step across a person's signed-in devices, through their home server. Mirrors the web app's
// src/list-sync.ts and ios/Core/Sources/WaylineCore/ListSync.swift: the same items, keys, encryption and merge rules,
// so a phone and a browser read each other's changes.
//
// The device encrypts every list and every saved place before it leaves it (AES-256-GCM, with the item's id bound
// in), and names each one with an id it derives from the key, so the server holds only ciphertext it can't place.
// The key comes from the home server, which keeps it, so whoever runs the server could read the lists.

/** A change log entry from the server: an encrypted item, or a removal when [data] is null. */
@Serializable
data class SyncChange(val item: String, val seq: Long = 0, val data: String? = null)

@Serializable
data class SyncChanges(val changes: List<SyncChange> = emptyList(), val latest: Long = 0, val more: Boolean = false)

/** What this device remembers between syncs: where it got to, and each item as it last agreed with the server. */
@Serializable
data class ListSyncState(val seq: Long = 0, val known: Map<String, String> = emptyMap(), val keyCheck: String? = null)

/** The server side of a sync, so the sync itself can be tested without a network. */
interface ListSyncServer {
    suspend fun changes(since: Long): SyncChanges
    suspend fun send(since: Long, changes: List<SyncChange>): SyncChanges
}

object ListRecords {
    private val json = Json { ignoreUnknownKeys = true }

    /** A record's JSON with keys sorted, so the same record always reads the same whichever device wrote it. */
    fun canonical(element: JsonElement): String = when (element) {
        is JsonObject -> element.keys.sorted().joinToString(",", "{", "}") { key ->
            JsonPrimitive(key).toString() + ":" + canonical(element.getValue(key))
        }
        is JsonArray -> element.joinToString(",", "[", "]") { canonical(it) }
        is JsonNull -> "null"
        is JsonPrimitive -> if (element.isString) element.toString() else number(element.content)
    }

    private fun number(content: String): String {
        val value = content.toDoubleOrNull() ?: return content
        return if (value == Math.floor(value) && Math.abs(value) < 1e15) value.toLong().toString() else value.toString()
    }

    /** Every list and entry as an item, under a key that names it on this device only. */
    fun records(state: SavedLists): Map<String, JsonObject> {
        val records = linkedMapOf<String, JsonObject>()
        state.lists.forEachIndexed { position, list ->
            records["list:" + list.id] = buildJsonObject {
                put("kind", "list")
                put("id", list.id)
                put("name", list.name)
                put("description", list.description)
                put("icon", list.icon)
                put("color", list.color)
                put("shown", list.shown)
                list.starter?.let { put("starter", it) }
                put("position", position)
            }
            list.entries.forEachIndexed { index, entry ->
                val place = entry.place
                val key = SavedListRules.placeKey(
                    (place["id"] as? JsonPrimitive)?.contentOrNull.orEmpty(),
                    (place["osm"] as? JsonPrimitive)?.contentOrNull,
                )
                records["entry:${list.id}:$key"] = buildJsonObject {
                    put("kind", "entry")
                    put("list", list.id)
                    put("place", place)
                    put("savedAt", entry.savedAt)
                    entry.note?.takeIf { it.isNotEmpty() }?.let { put("note", it) }
                    put("position", index)
                }
            }
        }
        return records
    }

    private fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonObject.number(key: String) = (this[key] as? JsonPrimitive)?.content?.toDoubleOrNull()

    /** The lists the items make, in their order. Entries of a list that no longer exists are dropped. */
    fun lists(records: Map<String, JsonObject>): SavedLists {
        val lists = records.values.filter { it.text("kind") == "list" }
            .sortedWith(compareBy<JsonObject>({ it.number("position") ?: 0.0 }, { it.text("id").orEmpty() }))
        val entries = records.values.filter { it.text("kind") == "entry" }
            .sortedWith(compareBy<JsonObject>({ it.number("position") ?: 0.0 }, { it.number("savedAt") ?: 0.0 }))
        val stored = buildJsonObject {
            put("version", 1)
            put("lists", JsonArray(lists.map { list ->
                JsonObject(list.filterKeys { it != "kind" && it != "position" } + mapOf(
                    "entries" to JsonArray(entries.filter { it.text("list") == list.text("id") }.map { entry ->
                        JsonObject(entry.filterKeys { it == "place" || it == "savedAt" || it == "note" })
                    }),
                ))
            }))
        }
        return SavedListRules.read(stored.toString())
    }

    data class Merge(val next: Map<String, JsonObject>, val push: Map<String, JsonObject?>)

    /**
     * Puts the server's changes into this device's items. A change this device made since the last sync, which the
     * server hasn't seen yet, is kept over the server's. Returns the items to keep and the changes to send.
     */
    fun merge(local: Map<String, JsonObject>, known: Map<String, String>, remote: Map<String, JsonObject?>): Merge {
        val next = LinkedHashMap(local)
        val base = HashMap(known)
        fun same(record: JsonObject?, text: String?) = record?.let { canonical(it) } == text
        for ((key, record) in remote) {
            if (record != null) base[key] = canonical(record) else base.remove(key)
            if (!same(local[key], known[key])) continue
            if (record != null) next[key] = record else next.remove(key)
        }
        // A list removed elsewhere takes its entries with it.
        val listIds = next.values.filter { it.text("kind") == "list" }.mapNotNull { it.text("id") }.toSet()
        next.entries.removeAll { (_, record) -> record.text("kind") == "entry" && record.text("list") !in listIds }
        val push = linkedMapOf<String, JsonObject?>()
        for ((key, record) in next) if (!same(record, base[key])) push[key] = record
        for (key in base.keys) if (key !in next) push[key] = null
        return Merge(next, push)
    }

    internal fun parse(text: String): JsonElement = json.parseToJsonElement(text)
}

/** The account's key, split into one for encrypting items and one for naming them, exactly as the web app does. */
class ListSyncCrypto(key: String) {
    private val sealing: SecretKeySpec
    private val naming: SecretKeySpec

    init {
        val raw = fromBase64url(key)
        sealing = SecretKeySpec(hkdf(raw, "wayline list sync v1: items"), "AES")
        naming = SecretKeySpec(hkdf(raw, "wayline list sync v1: ids"), "HmacSHA256")
    }

    /** The id the server knows an item by, which only this account's devices can work out. */
    fun itemId(name: String): String {
        val mac = Mac.getInstance("HmacSHA256").apply { init(naming) }.doFinal(name.toByteArray(Charsets.UTF_8))
        return base64url(mac.copyOf(24))
    }

    fun seal(itemId: String, value: JsonElement): String {
        val iv = ByteArray(12).also { random.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, sealing, GCMParameterSpec(128, iv))
        cipher.updateAAD(itemId.toByteArray(Charsets.UTF_8))
        return base64url(iv + cipher.doFinal(value.toString().toByteArray(Charsets.UTF_8)))
    }

    /** Opens an item; throws when it was sealed with another key or under another id. */
    fun open(itemId: String, data: String): JsonElement {
        val bytes = fromBase64url(data)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, sealing, GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        cipher.updateAAD(itemId.toByteArray(Charsets.UTF_8))
        return ListRecords.parse(String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8))
    }

    companion object {
        private val random = SecureRandom()

        fun base64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        fun fromBase64url(text: String): ByteArray = Base64.getUrlDecoder().decode(text)

        /** HKDF-SHA256 with an empty salt, one 32-byte block, as WebCrypto's HKDF gives. */
        fun hkdf(secret: ByteArray, info: String): ByteArray {
            val extract = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(ByteArray(32), "HmacSHA256")) }
            val prk = extract.doFinal(secret)
            val expand = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(prk, "HmacSHA256")) }
            return expand.doFinal(info.toByteArray(Charsets.UTF_8) + byteArrayOf(1))
        }
    }
}

/** What a sync came to: the lists to keep, and what to remember for next time. */
data class ListSyncResult(val lists: SavedLists, val state: ListSyncState, val changed: Boolean, val again: Boolean)

object ListSync {
    private const val PAGE = 500

    private fun isRecord(value: JsonElement?): Pair<String, JsonObject>? {
        val obj = value as? JsonObject ?: return null
        val key = (obj["key"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val record = obj["record"] as? JsonObject ?: return null
        val kind = (record["kind"] as? JsonPrimitive)?.contentOrNull
        return if (kind == "list" || kind == "entry") key to record else null
    }

    /**
     * One sync: reads what changed on the server since last time, keeps this device's own unsent changes over the
     * server's, and sends this device's changes back. [saved] is null on this device's first sync for the account.
     */
    suspend fun sync(server: ListSyncServer, crypto: ListSyncCrypto, saved: ListSyncState?, current: SavedLists): ListSyncResult {
        val keyCheck = crypto.itemId("key check")
        // A new key starts over as a first sync: items under the old key no longer open, and their ids don't match.
        val state = saved?.takeIf { it.keyCheck == null || it.keyCheck == keyCheck }
        val known = LinkedHashMap(state?.known.orEmpty())
        var since = state?.seq ?: 0L
        val local = ListRecords.records(current)
        // Item ids for every item this device knows, to place the server's removals.
        val names = (known.keys + local.keys).associateBy { crypto.itemId(it) }
        val remote = linkedMapOf<String, JsonObject?>()
        while (true) {
            val page = server.changes(since)
            for (change in page.changes) {
                val data = change.data
                if (data == null) {
                    names[change.item]?.let { remote[it] = null }
                    continue
                }
                val opened = runCatching { crypto.open(change.item, data) }.getOrNull()
                // An item that doesn't open with this account's key, or whose id doesn't match its name, is skipped.
                val (key, record) = isRecord(opened) ?: continue
                if (crypto.itemId(key) == change.item) remote[key] = record
            }
            since = page.latest
            if (!page.more) break
        }
        // The first sync for this account on this device: where the server already has an item, its copy wins, so a
        // new device's untouched starter lists don't undo changes made elsewhere. Items only here are sent.
        if (state == null) for (key in remote.keys) local[key]?.let { known[key] = ListRecords.canonical(it) }
        val merge = ListRecords.merge(local, known, remote)
        val merged = ListRecords.lists(merge.next)
        val changed = merged != current
        val settled = ListRecords.records(merged)
        var seq = since
        var again = false
        if (merge.push.isNotEmpty()) {
            val sent = mutableSetOf<String>()
            val changes = merge.push.map { (key, record) ->
                val item = crypto.itemId(key)
                sent += item
                SyncChange(item, data = record?.let { crypto.seal(item, buildJsonObject { put("key", key); put("record", it) }) })
            }
            for (chunk in changes.chunked(PAGE)) {
                val answer = server.send(seq, chunk)
                // Another device's change in the same moment is read on the next sync.
                if (answer.changes.any { it.item !in sent }) again = true else seq = answer.latest
            }
        }
        return ListSyncResult(
            lists = merged,
            state = ListSyncState(seq, settled.mapValues { ListRecords.canonical(it.value) }, keyCheck),
            changed = changed,
            again = again,
        )
    }
}
