import XCTest
@testable import WaylineCore

// The same cases as MapLayersTest.kt, on the menu that both apps carry.
final class MapLayersTests: XCTestCase {
    private let catalog = try! LayerCatalog.parse(Data(contentsOf: repositoryRoot
        .appendingPathComponent("android/app/src/main/assets/styles/layers.json")))

    func testTheMenuListsWhatTheAppsCanShowInOneOrder() {
        XCTAssertEqual(catalog.types.map(\.label), ["Default", "Satellite", "Terrain"])
        XCTAssertEqual(catalog.details.map(\.label), ["Transit", "Biking", "Street photos", "Wildfires", "Air Quality"])
        XCTAssertEqual(catalog.details.filter { !$0.needsInternet }.map(\.id), ["transit", "biking"])
    }

    func testChoicesAreKeptAndUnknownOnesDropped() {
        let state = MapLayerState().choose("satellite").toggle("wildfires").toggle("biking").toggle("transit").toggle("transit")
        XCTAssertEqual(state.saved, "satellite biking wildfires")
        XCTAssertEqual(catalog.read(state.saved), state)
        XCTAssertEqual(catalog.read("hologram transit traffic"), MapLayerState(details: ["transit"]))
        XCTAssertEqual(catalog.read(nil), MapLayerState())
    }

    func testSatelliteReplacesTheMapsShapesAndEveryDetailShowsItsOwnLayers() {
        let plain = catalog.visibility(MapLayerState())
        XCTAssertTrue(catalog.shapes.allSatisfy { plain[$0] == true })
        XCTAssertTrue(catalog.details.flatMap(\.layers).allSatisfy { plain[$0] == false })
        let satellite = catalog.visibility(MapLayerState(type: "satellite", details: ["transit"]))
        XCTAssertTrue(catalog.shapes.allSatisfy { satellite[$0] == false })
        XCTAssertEqual(satellite["wayline-layer-satellite"], true)
        XCTAssertEqual(satellite["wayline-layer-hillshade"], false)
        XCTAssertEqual(satellite["wayline-layer-transit-metro"], true)
        XCTAssertEqual(satellite["wayline-layer-biking"], false)
        XCTAssertEqual(catalog.shown(MapLayerState(type: "satellite", details: ["transit"])).map(\.label), ["Satellite", "Transit"])
    }

    func testWithoutAConnectionOnlyTheMapsOwnLayersShow() {
        let state = MapLayerState(type: "satellite", details: ["transit", "airQuality"])
        XCTAssertEqual(catalog.usable(state, online: true), state)
        XCTAssertEqual(catalog.usable(state, online: false), MapLayerState(details: ["transit"]))
    }

    func testAirQualityUsesTheScaleOfTheCountry() {
        let paris = LonLat(2.35, 48.86)
        let inEurope = [paris, LonLat(28.98, 41.01), LonLat(-21.9, 64.13), LonLat(131.9, 43.15)]
        let elsewhere = [LonLat(-114.07, 51.05), LonLat(10.18, 36.7), LonLat(139.7, 35.7), LonLat(18.4, -33.9)]
        for point in inEurope { XCTAssertEqual(catalog.aqiScale(point), "european", "\(point)") }
        for point in elsewhere { XCTAssertEqual(catalog.aqiScale(point), "us", "\(point)") }
        XCTAssertEqual(catalog.aqiBand(45, scale: "european")?.label, "Moderate")
        XCTAssertEqual(catalog.aqiBand(480, scale: "us")?.label, "Hazardous")
        XCTAssertEqual(catalog.legend("european").prefix(2).map(\.label), ["Good (0–20)", "Fair (21–40)"])
        XCTAssertEqual(catalog.legend("us").last?.label, "Hazardous (301+)")
        let readings = catalog.readings(
            [paris, elsewhere[0], elsewhere[1]],
            indexes: [AirIndexes(european_aqi: 30, us_aqi: 60), AirIndexes(european_aqi: 30, us_aqi: 60), AirIndexes()]
        )
        XCTAssertEqual(readings, [
            AirReading(point: paris, aqi: 30, color: "#f9c74f"), AirReading(point: elsewhere[0], aqi: 60, color: "#f9c74f"),
        ])
    }

    func testAirQualityReadingsCoverTheView() {
        let wide = LayerCatalog.airGrid(Bounds(west: 170, south: -45, east: 190, north: -35), width: 400, height: 800)
        XCTAssertEqual(wide.points.count, 8)
        XCTAssertEqual(wide.points[0], LonLat(175, -43.75))
        XCTAssertEqual(wide.points[1], LonLat(-175, -43.75))
        XCTAssertEqual(wide.radius, 120)
        let close = LayerCatalog.airGrid(Bounds(west: 2.3, south: 48.8, east: 2.4, north: 48.9), width: 400, height: 800)
        XCTAssertEqual(close.points.count, 1)
    }

    func testAStreetPhotoOpensInItsViewer() {
        XCTAssertEqual(catalog.streetPhotoLink("0b1c2d3e-4f50"), "https://api.panoramax.xyz/#focus=pic&pic=0b1c2d3e-4f50")
        XCTAssertNil(catalog.streetPhotoLink("x\"><script>"))
    }

    func testAirQualityComesFromTheServer() async throws {
        let api = WaylineApi(serverBase: "https://wayline.test/wayline", session: StubServer.session())
        StubServer.enqueue(#"{"readings":[{"lat":48.85,"lon":2.35,"european_aqi":31,"us_aqi":52},{"lat":0,"lon":0}]}"#)
        let found = try await api.airQuality([LonLat(2.3522, 48.8566), LonLat(0, 0)])
        XCTAssertEqual(found, [AirIndexes(european_aqi: 31, us_aqi: 52), AirIndexes()])
        let request = StubServer.takeRequest()
        XCTAssertEqual(request.path, "/wayline/api/wayline/v1/air-quality")
        XCTAssertEqual(request.query("lat"), "48.857,0.000")
        XCTAssertEqual(request.query("lon"), "2.352,0.000")
    }
}
