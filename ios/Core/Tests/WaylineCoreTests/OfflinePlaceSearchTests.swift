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

    func testFormatsBytesHumanReadably() {
        XCTAssertEqual("512 B", FormatBytes.format(512))
        XCTAssertEqual("10 KB", FormatBytes.format(10_240))
        XCTAssertEqual("2.5 MB", FormatBytes.format(2_621_440))
    }
}
