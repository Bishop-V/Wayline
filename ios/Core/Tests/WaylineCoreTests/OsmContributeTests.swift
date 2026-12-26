import XCTest
@testable import WaylineCore

final class OsmContributeTests: XCTestCase {
    func testPkceChallengeMatchesRfc7636Vector() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        XCTAssertEqual("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", OsmPkce.codeChallenge(verifier: verifier))
    }

    func testPkceAuthorizeUrlAndCallbackValidateState() {
        let config = ContributionsConfig(clientId: "test-client", testClientId: "dev-client")
        let ep = config.endpoint(useTestServer: true)
        XCTAssertTrue(ep.isTestServer)
        XCTAssertEqual("dev-client", ep.clientId)
        let url = OsmPkce.authorizeUrl(endpoint: ep, state: "abc123", challenge: "chal456")
        XCTAssertTrue(url.contains("client_id=dev-client"))
        XCTAssertTrue(url.contains("redirect_uri=wayline://osm-login") || url.contains("redirect_uri=wayline%3A%2F%2Fosm-login"))
        XCTAssertTrue(url.contains("code_challenge=chal456"))
        XCTAssertTrue(url.contains("code_challenge_method=S256"))

        XCTAssertEqual(
            OsmAuthCallbackResult.code("xyz"),
            OsmPkce.parseCallback(urlString: "wayline://osm-login?code=xyz&state=abc123", expectedState: "abc123")
        )
        XCTAssertEqual(
            OsmAuthCallbackResult.cancelled,
            OsmPkce.parseCallback(urlString: "wayline://osm-login?error=access_denied&state=abc123", expectedState: "abc123")
        )
        if case .error = OsmPkce.parseCallback(urlString: "wayline://osm-login?code=xyz&state=wrong", expectedState: "abc123") {
            // Expected.
        } else {
            XCTFail("Expected state mismatch error")
        }
    }

    func testXmlBuildersProduceValidOsmChangePayloads() {
        let cs = OsmChangeBuilder.changesetXml(comment: "Fix \"hours\" & <name>", survey: true, locale: "en-CA")
        XCTAssertTrue(cs.contains("<tag k=\"created_by\" v=\"Wayline\"/>"))
        XCTAssertTrue(cs.contains("<tag k=\"comment\" v=\"Fix &quot;hours&quot; &amp; &lt;name&gt;\"/>"))
        XCTAssertTrue(cs.contains("<tag k=\"source\" v=\"survey\"/>"))
        XCTAssertTrue(cs.contains("<tag k=\"locale\" v=\"en-CA\"/>"))

        let way = LoadedOsmElement(
            type: "way",
            id: 42,
            version: 3,
            nodes: [101, 102],
            tags: ["amenity": "cafe", "name": "Old Bean"]
        )
        let diffs = OsmChangeBuilder.tagDifferences(
            current: way.tags,
            changes: ["name": "New Bean", "phone": "+1-555-0100", "amenity": "cafe"]
        )
        XCTAssertEqual(2, diffs.count)
        let mod = OsmChangeBuilder.modifyElementXml(loaded: way, differences: diffs, changesetId: 99)
        XCTAssertTrue(mod.contains("<way id=\"42\" version=\"3\" changeset=\"99\">"))
        XCTAssertTrue(mod.contains("<nd ref=\"101\"/><nd ref=\"102\"/>"))
        XCTAssertTrue(mod.contains("<tag k=\"name\" v=\"New Bean\"/>"))
        XCTAssertTrue(mod.contains("<tag k=\"phone\" v=\"+1-555-0100\"/>"))
        XCTAssertFalse(mod.contains("Old Bean"))

        let created = OsmChangeBuilder.newNodeXml(point: LonLat(-114.07, 51.045), tags: ["amenity": "cafe", "name": "Moonbeam"], changesetId: 7)
        XCTAssertTrue(created.contains("<node id=\"-1\" lat=\"51.0450000\" lon=\"-114.0700000\" changeset=\"7\">"))
        XCTAssertTrue(created.contains("<tag k=\"name\" v=\"Moonbeam\"/>"))

        let diffResp = "<diffResult version=\"0.6\"><node old_id=\"-1\" new_id=\"123456\" new_version=\"1\"/></diffResult>"
        XCTAssertEqual("node/123456", OsmChangeBuilder.parseCreatedNodeId(diffResp))
    }

    func testEditRulesAndQuestionPickerMatchWebBehaviour() {
        let currentTags = ["amenity": "cafe", "name": "Bean", "contact:phone": "+1-555-0100"]
        var draft = OsmEditRules.draftFromTags(currentTags)
        XCTAssertEqual("", draft.comment)
        XCTAssertTrue(OsmEditRules.buildEditTagChanges(currentTags: currentTags, draft: draft).isEmpty)
        draft.phone = "+1-555-0199"
        draft.outdoorSeating = "yes"
        let changes = OsmEditRules.buildEditTagChanges(currentTags: currentTags, draft: draft)
        XCTAssertEqual("+1-555-0199", changes["contact:phone"] ?? nil)
        XCTAssertFalse(changes.keys.contains("phone"))
        XCTAssertEqual("yes", changes["outdoor_seating"] ?? nil)

        let config = ContributionsConfig()
        let stalePlace = Place(
            id: "p1", name: "Roast Co", point: LonLat(0.0, 0.0), kind: "cafe",
            osmId: "node/10", checkDate: "2020-01-01"
        )
        let q1 = PlaceQuestionPicker.pick(place: stalePlace, config: config, handledOsmIds: [], todayIso: "2026-12-26")
        XCTAssertEqual(.stillOpen, q1?.kind)
        XCTAssertEqual("Confirm Roast Co is open", q1?.choices.first?.comment)
        XCTAssertNil(PlaceQuestionPicker.pick(place: stalePlace, config: config, handledOsmIds: ["node/10"], todayIso: "2026-12-26"))

        let noWheelchair = Place(
            id: "p1", name: "Roast Co", point: LonLat(0.0, 0.0), kind: "cafe",
            osmId: "node/10", checkDate: "2026-12-01"
        )
        XCTAssertEqual(.wheelchair, PlaceQuestionPicker.pick(place: noWheelchair, config: config, handledOsmIds: [], todayIso: "2026-12-26")?.kind)

        let noHours = Place(
            id: "p1", name: "Roast Co", point: LonLat(0.0, 0.0), kind: "cafe",
            osmId: "node/10", wheelchair: "yes", checkDate: "2026-12-01"
        )
        XCTAssertEqual(.openingHours, PlaceQuestionPicker.pick(place: noHours, config: config, handledOsmIds: [], todayIso: "2026-12-26")?.kind)

        let noteText = PlaceQuestionPicker.formatNoteText(
            placeName: "Roast Co", osmId: "node/10", report: "Closed down",
            todayIso: "2026-12-26", osmWebsite: "https://master.apis.dev.openstreetmap.org"
        )
        XCTAssertTrue(noteText.contains("Place: Roast Co (https://master.apis.dev.openstreetmap.org/node/10)"))
        XCTAssertTrue(noteText.contains("Sent from Wayline by a visitor on 2026-12-26."))
    }

    func testMissingPlaceCategoriesAndWarningsWork() {
        XCTAssertTrue(MissingPlaceCategory.search("coffee").contains { $0.id == "cafe" })
        XCTAssertTrue(MissingPlaceCategory.search("haircut").contains { $0.id == "hairdresser" })
        XCTAssertTrue(MissingPlaceCategory.search("teeth").contains { $0.id == "dentist" })
        XCTAssertFalse(OsmEditRules.nameWarnings(name: "CAFE", categoryLabel: "Café").isEmpty)
        XCTAssertFalse(OsmEditRules.nameWarnings(name: "Café", categoryLabel: "Café").isEmpty)
        XCTAssertFalse(OsmEditRules.nameWarnings(name: "https://example.com", categoryLabel: "Café").isEmpty)
        XCTAssertTrue(OsmEditRules.nameWarnings(name: "Moonbeam Roasters", categoryLabel: "Café").isEmpty)
    }
}
