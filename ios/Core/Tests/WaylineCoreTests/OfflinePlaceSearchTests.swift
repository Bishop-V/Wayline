import XCTest
@testable import WaylineCore

final class OfflinePlaceSearchTests: XCTestCase {
    private let places = [
        Place(id: "1", name: "Café de Flore", point: LonLat(2.3325, 48.8540), kind: "cafe"),
        Place(id: "2", name: "Jardin du Luxembourg", point: LonLat(2.3372, 48.8462), kind: "park"),
        Place(id: "3", name: "Saint-Germain-des-Prés", point: LonLat(2.3338, 48.8538), kind: "station"),
        Place(id: "4", name: "Le Comptoir du Relais", point: LonLat(2.3388, 48.8520), kind: "restaurant"),
    ]

    func testMatchesAccentedNamesAndQuickCategoryChipsOffline() {
        let textHits = OfflinePlaceSearch.search("cafe de flore", places: places)
        XCTAssertEqual(["Café de Flore"], textHits.map(\.name))

        let coffeeHits = OfflinePlaceSearch.search("Coffee", places: places)
        XCTAssertEqual(["Café de Flore"], coffeeHits.map(\.name))

        let parkHits = OfflinePlaceSearch.search("Parks", places: places)
        XCTAssertEqual(["Jardin du Luxembourg"], parkHits.map(\.name))

        let transitHits = OfflinePlaceSearch.search("Transit", places: places)
        XCTAssertEqual(["Saint-Germain-des-Prés"], transitHits.map(\.name))

        let foodHits = OfflinePlaceSearch.search("Restaurants", places: places)
        XCTAssertEqual(Set(["Café de Flore", "Le Comptoir du Relais"]), Set(foodHits.map(\.name)))
    }

    func testRewritesStyleForOfflineLocalFilesWithoutNetworkUrls() {
        let sampleStyle = """
            {
              "version": 8,
              "glyphs": "https://wayline.invalid/maps/fonts/{fontstack}/{range}.pbf",
              "sprite": "https://wayline.invalid/maps/sprites/light",
              "sources": {
                "basemap": { "type": "vector", "url": "pmtiles://https://wayline.invalid/maps/calgary.pmtiles" },
                "map-details": { "type": "geojson", "data": "https://wayline.invalid/maps/map-details.geojson" },
                "street-markings": { "type": "geojson", "data": "https://wayline.invalid/maps/street-markings.geojson" }
              }
            }
        """
        let offline = NativeStyle.resolveOffline(
            sampleStyle,
            localArchivePath: "/var/mobile/Containers/Data/Application/offline/areas/a1.pmtiles",
            localAssetsRootPath: "/var/mobile/Containers/Data/Application/offline/assets"
        )
        XCTAssertTrue(offline.contains("\"pmtiles://file:///var/mobile/Containers/Data/Application/offline/areas/a1.pmtiles\""))
        XCTAssertTrue(offline.contains("\"file:///var/mobile/Containers/Data/Application/offline/assets/maps/fonts/{fontstack}/{range}.pbf\""))
        XCTAssertTrue(offline.contains("\"file:///var/mobile/Containers/Data/Application/offline/assets/maps/sprites/light\""))
        XCTAssertFalse(offline.contains("map-details.geojson"))
        XCTAssertFalse(offline.contains("street-markings.geojson"))
        XCTAssertTrue(offline.contains("\"type\":\"FeatureCollection\",\"features\":[]"))
        XCTAssertFalse(offline.contains("wayline.invalid"))
    }

    func testNamesTheFontsAndIconsAnAreaDrawsWith() {
        let latin = OfflineMapAssets.paths(glyphRanges: [0x1E00], devanagari: false)
        XCTAssertTrue(latin.contains("maps/sprites/light.json") && latin.contains("maps/sprites/dark@2x.png"))
        XCTAssertEqual(
            ["0-255", "256-511", "7680-7935", "8192-8447"].map { "maps/fonts/Noto Sans Regular/\($0).pbf" },
            latin.filter { $0.hasSuffix(".pbf") }
        )
        XCTAssertTrue(OfflineMapAssets.paths(glyphRanges: [0xE000], devanagari: true)
            .contains("maps/fonts/Noto Sans Devanagari Regular v1/57344-57599.pbf"))
    }

    func testFindsFilesLeftFromADownloadThatWasCutShort() {
        let area = OfflineArea(
            id: "a1", name: "Nairobi", west: 36.7, south: -1.4, east: 36.9, north: -1.2,
            archiveFile: "a1.pmtiles", placesFile: "a1.places.json", sizeBytes: 10, tileCount: 1, placeCount: 1,
            createdAtEpochMs: 0, maxZoom: 15
        )
        let files = ["a1.pmtiles", "a1.places.json", "a2.pmtiles", "pmtiles_extract_1.tmp"]
        XCTAssertEqual(["a2.pmtiles", "pmtiles_extract_1.tmp"], OfflineAreaStore.leftovers(files: files, areas: [area]))
    }

    func testFormatsBytesHumanReadably() {
        XCTAssertEqual("512 B", FormatBytes.format(512))
        XCTAssertEqual("10 KB", FormatBytes.format(10_240))
        XCTAssertEqual("2.5 MB", FormatBytes.format(2_621_440))
    }

    func testBoundsHandleAntimeridian() {
        let fiji = Bounds(west: 179.5, south: -18.5, east: -179.5, north: -16.5)
        XCTAssertTrue(fiji.contains(LonLat(179.8, -17.5)))
        XCTAssertTrue(fiji.contains(LonLat(-179.8, -17.5)))
        XCTAssertFalse(fiji.contains(LonLat(0.0, -17.5)))
        XCTAssertEqual(180.0, abs(fiji.center.lon), accuracy: 1e-6)
        XCTAssertEqual(-17.5, fiji.center.lat, accuracy: 1e-6)
    }

    func testChecksOfflineStorageSpace() {
        let estimated: Int64 = 5 * 1024 * 1024
        let required = OfflineStorageCheck.requiredBytes(estimatedBytes: estimated)
        XCTAssertEqual(20 * 1024 * 1024, required)
        XCTAssertNil(OfflineStorageCheck.insufficientSpaceMessage(estimatedBytes: estimated, availableBytes: required))
        let message = OfflineStorageCheck.insufficientSpaceMessage(estimatedBytes: estimated, availableBytes: required - 1)
        XCTAssertTrue(message?.contains("Not enough free storage") == true)
    }

    func testClampsAndDragsSelectionBox() {
        let initial = OfflineSelectionBox()
        let shrunk = initial.dragged(handle: .topLeft, dx: 0.9, dy: 0.9)
        XCTAssertGreaterThanOrEqual(shrunk.right - shrunk.left, OfflineSelectionBox.minSpan - 1e-9)
        XCTAssertGreaterThanOrEqual(shrunk.bottom - shrunk.top, OfflineSelectionBox.minSpan - 1e-9)
        let moved = initial.dragged(handle: .move, dx: -1.0, dy: 1.0)
        XCTAssertEqual(OfflineSelectionBox.minMargin, moved.left, accuracy: 1e-9)
        XCTAssertEqual(OfflineSelectionBox.maxMargin, moved.bottom, accuracy: 1e-9)
        XCTAssertEqual(initial.right - initial.left, moved.right - moved.left, accuracy: 1e-9)
    }
}
