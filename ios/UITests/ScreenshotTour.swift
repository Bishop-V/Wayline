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

    /// Answers the location question if the system asks it.
    private func allowLocation() {
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow While Using App"]
        if allow.waitForExistence(timeout: 3) { allow.tap() }
    }

    func testWalkThroughTheMainScreens() {
        for theme in ["light", "dark"] {
            XCUIDevice.shared.appearance = theme == "dark" ? .dark : .light
            let app = XCUIApplication()
            app.launch()

            waitFor(app.textFields.firstMatch, in: app)
            sleep(8) // the map's tiles and labels
            screenshot("ios-\(theme)-1-map")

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
            allowLocation()
            waitFor(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "15 min")).firstMatch, in: app, timeout: 45)
            sleep(3)
            screenshot("ios-\(theme)-4-directions")
            app.terminate()
        }
        XCUIDevice.shared.appearance = .light
    }
}
