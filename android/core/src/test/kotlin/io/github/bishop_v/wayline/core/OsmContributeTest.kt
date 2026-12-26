package io.github.bishop_v.wayline.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class OsmContributeTest {
    @Test
    fun pkceChallengeMatchesRfc7636Vector() {
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", OsmPkce.codeChallenge(verifier))
    }

    @Test
    fun pkceAuthorizeUrlAndCallbackValidateState() {
        val config = ContributionsConfig(clientId = "test-client", testClientId = "dev-client")
        val ep = config.endpoint(useTestServer = true)
        assertTrue(ep.isTestServer)
        assertEquals("dev-client", ep.clientId)
        val url = OsmPkce.authorizeUrl(ep, state = "abc123", challenge = "chal456")
        assertTrue(url.contains("client_id=dev-client"))
        assertTrue(url.contains("redirect_uri=wayline%3A%2F%2Fosm-login"))
        assertTrue(url.contains("code_challenge=chal456"))
        assertTrue(url.contains("code_challenge_method=S256"))

        assertEquals(
            OsmAuthCallbackResult.Code("xyz"),
            OsmPkce.parseCallback("wayline://osm-login?code=xyz&state=abc123", expectedState = "abc123"),
        )
        assertEquals(
            OsmAuthCallbackResult.Cancelled,
            OsmPkce.parseCallback("wayline://osm-login?error=access_denied&state=abc123", expectedState = "abc123"),
        )
        assertTrue(
            OsmPkce.parseCallback("wayline://osm-login?code=xyz&state=wrong", expectedState = "abc123") is OsmAuthCallbackResult.Error,
        )
    }

    @Test
    fun xmlBuildersProduceValidOsmChangePayloads() {
        val cs = OsmChangeBuilder.changesetXml("Fix \"hours\" & <name>", survey = true, locale = "en-CA")
        assertTrue(cs.contains("""<tag k="created_by" v="Wayline"/>"""))
        assertTrue(cs.contains("""<tag k="comment" v="Fix &quot;hours&quot; &amp; &lt;name&gt;"/>"""))
        assertTrue(cs.contains("""<tag k="source" v="survey"/>"""))
        assertTrue(cs.contains("""<tag k="locale" v="en-CA"/>"""))

        val way = LoadedOsmElement(
            type = "way",
            id = 42L,
            version = 3,
            nodes = listOf(101L, 102L),
            tags = mapOf("amenity" to "cafe", "name" to "Old Bean"),
        )
        val diffs = OsmChangeBuilder.tagDifferences(way.tags, mapOf("name" to "New Bean", "phone" to "+1-555-0100", "amenity" to "cafe"))
        assertEquals(2, diffs.size)
        val mod = OsmChangeBuilder.modifyElementXml(way, diffs, changesetId = 99L)
        assertTrue(mod.contains("""<way id="42" version="3" changeset="99">"""))
        assertTrue(mod.contains("""<nd ref="101"/><nd ref="102"/>"""))
        assertTrue(mod.contains("""<tag k="name" v="New Bean"/>"""))
        assertTrue(mod.contains("""<tag k="phone" v="+1-555-0100"/>"""))
        assertFalse(mod.contains("Old Bean"))

        val created = OsmChangeBuilder.newNodeXml(LonLat(-114.07, 51.045), mapOf("amenity" to "cafe", "name" to "Moonbeam"), 7L)
        assertTrue(created.contains("""<node id="-1" lat="51.0450000" lon="-114.0700000" changeset="7">"""))
        assertTrue(created.contains("""<tag k="name" v="Moonbeam"/>"""))

        val diffResp = """<diffResult version="0.6"><node old_id="-1" new_id="123456" new_version="1"/></diffResult>"""
        assertEquals("node/123456", OsmChangeBuilder.parseCreatedNodeId(diffResp))
    }

    @Test
    fun editRulesAndQuestionPickerMatchWebBehaviour() {
        val currentTags = mapOf("amenity" to "cafe", "name" to "Bean", "contact:phone" to "+1-555-0100")
        val draft = OsmEditRules.draftFromTags(currentTags)
        assertEquals("", draft.comment)
        assertTrue(OsmEditRules.buildEditTagChanges(currentTags, draft).isEmpty())
        val updated = draft.copy(phone = "+1-555-0199", outdoorSeating = "yes")
        val changes = OsmEditRules.buildEditTagChanges(currentTags, updated)
        assertEquals("+1-555-0199", changes["contact:phone"])
        assertNull(changes["phone"])
        assertEquals("yes", changes["outdoor_seating"])

        val config = ContributionsConfig()
        val stalePlace = Place(
            id = "p1", name = "Roast Co", point = LonLat(0.0, 0.0), kind = "cafe",
            osmId = "node/10", checkDate = "2020-01-01",
        )
        val q1 = PlaceQuestionPicker.pick(stalePlace, config, emptySet(), todayIso = "2026-12-26")
        assertNotNull(q1)
        assertEquals(PlaceQuestionKind.STILL_OPEN, q1.kind)
        assertEquals("Confirm Roast Co is open", q1.choices.first().comment)
        assertNull(PlaceQuestionPicker.pick(stalePlace, config, setOf("node/10"), todayIso = "2026-12-26"))

        val noWheelchair = stalePlace.copy(checkDate = "2026-12-01")
        assertEquals(
            PlaceQuestionKind.WHEELCHAIR,
            PlaceQuestionPicker.pick(noWheelchair, config, emptySet(), todayIso = "2026-12-26")?.kind,
        )

        val noHours = noWheelchair.copy(wheelchair = "yes")
        assertEquals(
            PlaceQuestionKind.OPENING_HOURS,
            PlaceQuestionPicker.pick(noHours, config, emptySet(), todayIso = "2026-12-26")?.kind,
        )

        val noteText = PlaceQuestionPicker.formatNoteText("Roast Co", "node/10", "Closed down", "2026-12-26", "https://master.apis.dev.openstreetmap.org")
        assertTrue(noteText.contains("Place: Roast Co (https://master.apis.dev.openstreetmap.org/node/10)"))
        assertTrue(noteText.contains("Sent from Wayline by a visitor on 2026-12-26."))
    }

    @Test
    fun missingPlaceCategoriesAndWarningsWork() {
        assertTrue(MissingPlaceCategory.search("coffee").any { it.id == "cafe" })
        assertTrue(MissingPlaceCategory.search("haircut").any { it.id == "hairdresser" })
        assertTrue(MissingPlaceCategory.search("teeth").any { it.id == "dentist" })
        assertTrue(OsmEditRules.nameWarnings("CAFE", "Café").isNotEmpty())
        assertTrue(OsmEditRules.nameWarnings("Café", "Café").isNotEmpty())
        assertTrue(OsmEditRules.nameWarnings("https://example.com", "Café").isNotEmpty())
        assertTrue(OsmEditRules.nameWarnings("Moonbeam Roasters", "Café").isEmpty())
    }

    @Test
    fun clientSavesTagsAndCreatesNoteAgainstMockServer() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val base = server.url("").toString().trimEnd('/')
            val endpoint = OsmEndpoint(website = base, api = base, clientId = "c", isTestServer = true)
            val client = OsmContributeClient(OkHttpClient(), "Wayline-Test/0.1")

            server.enqueue(MockResponse().setBody("""{"elements":[{"type":"node","id":5,"version":2,"lat":51.0,"lon":-114.0,"tags":{"name":"Bean","amenity":"cafe"}}]}"""))
            val loaded = client.loadElement(endpoint, "node/5")
            assertEquals("node/5", loaded.osmId)
            assertEquals(2, loaded.version)

            server.enqueue(MockResponse().setBody("123")) // create changeset
            server.enqueue(MockResponse().setBody("""<diffResult version="0.6"></diffResult>""")) // upload
            server.enqueue(MockResponse().setBody("")) // close
            val uploaded = client.saveTags(endpoint, "tok", loaded, mapOf("wheelchair" to "yes"), "Add wheelchair", survey = true)
            assertNotNull(uploaded)
            assertEquals(123L, uploaded.changesetId)

            server.enqueue(MockResponse().setBody("""{"properties":{"id":88}}"""))
            val note = client.createNote(endpoint, token = null, point = LonLat(-114.0, 51.0), text = "New bakery")
            assertEquals(88L, note.noteId)
            assertEquals("$base/note/88", note.url)

            server.enqueue(MockResponse().setResponseCode(410).setBody("Gone"))
            val gone = runCatching { client.loadElement(endpoint, "node/9") }.exceptionOrNull()
            assertTrue(gone?.message?.contains("removed") == true)
        } finally {
            server.shutdown()
        }
    }
}
