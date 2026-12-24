import XCTest

/// Walks through the main screens in light and dark and keeps a picture of each, for the app screenshots workflow to
/// collect. The Android app's ScreenshotTour walks the same screens in the same order. It expects the stand-in
/// server (tests/apps/stub-server.mjs), whose places are named "<Area> Coffee".
final class ScreenshotTour: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func screenshot(_ name: String) {
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let folder = ProcessInfo.processInfo.environment["SCREENSHOT_DIR"] {
            try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
        }
    }

    /// Waits for an element, and on failure prints what the screen holds, so the log shows why.
    private func waitFor(_ element: XCUIElement, in app: XCUIApplication, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        if element.waitForExistence(timeout: timeout) { return }
        screenshot("ios-stopped")
        print(app.debugDescription)
        XCTFail("Not found: \(element)", file: file, line: line)
    }

    private func button(_ app: XCUIApplication, startingWith text: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func openLayers(_ app: XCUIApplication) {
        app.buttons["Layers"].tap()
        waitFor(app.staticTexts["Map details"], in: app)
    }

    /// A tap on the map above the sheet puts it away.
    private func closeLayers(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        sleep(1)
    }

    func testWalkThroughTheMainScreens() {
        // The system asks about location the first time the app wants it: allow it, as a person would.
        addUIInterruptionMonitor(withDescription: "Location") { alert in
            for label in ["Allow While Using App", "Allow Once"] where alert.buttons[label].exists {
                alert.buttons[label].tap()
                return true
            }
            return false
        }
        // The walk script sets the simulator's appearance and runs the walk once for each.
        let theme = ProcessInfo.processInfo.environment["SCREENSHOT_THEME"] ?? "light"
        let app = XCUIApplication()
        app.launch()

        waitFor(app.textFields.firstMatch, in: app)
        sleep(8) // the map's tiles and labels
        screenshot("ios-\(theme)-1-map")

        openLayers(app)
        app.buttons["Satellite"].tap()
        app.buttons["Biking"].tap()
        sleep(1)
        screenshot("ios-\(theme)-5-layers")
        closeLayers(app)
        sleep(8) // the satellite pictures
        screenshot("ios-\(theme)-6-satellite")
        openLayers(app)
        app.buttons["Default"].tap()
        app.buttons["Biking"].tap()
        closeLayers(app)
        sleep(2)

        app.buttons["Coffee"].tap()
        let result = button(app, startingWith: "Northside Coffee")
        waitFor(result, in: app)
        screenshot("ios-\(theme)-2-search")

        result.tap()
        let directions = app.buttons["Directions"]
        waitFor(directions, in: app)
        sleep(3)
        screenshot("ios-\(theme)-3-place")

        directions.tap()
        sleep(2)
        // Any touch lets the location question above be answered; the status bar leaves the map where it is.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.01)).tap()
        waitFor(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "15 min")).firstMatch, in: app, timeout: 45)
        sleep(3)
        screenshot("ios-\(theme)-4-directions")
        app.terminate()
    }
}
