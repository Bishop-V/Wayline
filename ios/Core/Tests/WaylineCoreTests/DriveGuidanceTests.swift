import XCTest
@testable import WaylineCore

// The same routes and checks as tests/drive-guidance.test.ts and DriveGuidanceTest.kt, recorded from Valhalla on a
// made-up town.
final class DriveGuidanceTests: XCTestCase {
    private static let routes: [OsrmRoute] = {
        let file = repositoryRoot.appendingPathComponent("server/crates/wayline-routing/tests/fixtures/navigation-lanes.json")
        return try! JSONDecoder().decode(OsrmRoutesResponse.self, from: Data(contentsOf: file)).routes!
    }()
    private let town = NavigationCore.createTrip(routes[0])
    private let exit = NavigationCore.createTrip(routes[1])
    private let motorway = NavigationCore.createTrip(routes[2])

    private func lanes(_ usable: String) -> [Lane] { usable.map { Lane(directions: ["straight"], usable: $0 == "x") } }

    private func limit(_ trip: NavTrip, _ step: Int, _ metres: Double) -> SpeedLimit? {
        DriveGuidance.speedLimitAt(trip: trip, stepIndex: step, along: trip.steps[step].start + metres)
    }

    func testLanesComeUpCloseToTheTurnWithTheArrowToFollow() {
        let steps = town.steps.map(\.step)
        XCTAssertEqual(DriveGuidance.lanesAhead(step: steps[0], distanceToManeuver: 850), [])
        XCTAssertEqual(DriveGuidance.lanesAhead(step: steps[0], distanceToManeuver: 400), [
            Lane(directions: ["left"], usable: false),
            Lane(directions: ["straight"], usable: false),
            Lane(directions: ["straight"], usable: false),
            Lane(directions: ["straight", "right"], usable: true, follow: "right"),
        ])
        XCTAssertEqual(DriveGuidance.lanesAhead(step: steps[1], distanceToManeuver: 100).map(\.usable), [true, true, false])
        XCTAssertEqual(DriveGuidance.lanesAhead(step: steps[2], distanceToManeuver: 100), [])
    }

    func testLaneAdviceIsShortAndLeftOutWhereItWouldNotHelp() {
        let expected = [
            "---x": "Use the right lane",
            "xx-": "Use the left two lanes",
            "-xxx": "Use the right three lanes",
            "-x-": "Use the middle lane",
            "-xx-": "Use the middle two lanes",
            "-x---": "Use the second lane from the left",
            "--x-": "Use the second lane from the right",
        ]
        for (usable, words) in expected { XCTAssertEqual(DriveGuidance.laneAdvice(lanes(usable)), words, usable) }
        for usable in ["", "x", "xxx", "---", "x-x", "-xx---"] { XCTAssertNil(DriveGuidance.laneAdvice(lanes(usable)), usable) }
        XCTAssertEqual(DriveGuidance.laneDescription(lanes("xx")), "Any lane")
        XCTAssertEqual(DriveGuidance.laneDescription(lanes("x-x")), "Lanes to use, from the left: 1, 3")
    }

    func testTheLaneIsSaidOnceBeforeATurnAndNotWithTheWordsThatOpenAStep() {
        let voice = VoiceQueue()
        let laneVoice = LaneVoice()
        func said(_ step: Int, _ distance: Double) -> String? {
            voice.due(trip: town, stepIndex: step, distanceToManeuver: distance)
                .map { laneVoice.words(trip: town, stepIndex: step, due: $0) }
        }
        XCTAssertEqual(said(0, 900), "Drive east on Main Street.")
        XCTAssertEqual(said(0, 480), "In 500 meters, Turn right onto Mill Lane. Use the right lane.")
        XCTAssertEqual(said(0, 130), "Turn right onto Mill Lane.")
        XCTAssertEqual(said(1, 260), "In 300 meters, Turn left onto Harbour Road. Use the left two lanes.")
        XCTAssertEqual(said(2, 120), "You have arrived at your destination.")
    }

    func testTheSpeedLimitFollowsTheRoadAndIsHiddenWhereThereIsNone() {
        XCTAssertEqual(limit(town, 0, 10), SpeedLimit(value: 50, unit: .kilometres, square: false))
        XCTAssertEqual(limit(town, 1, 10)?.value, 30)
        XCTAssertEqual(limit(town, 2, 10)?.value, 48)
        XCTAssertNil(limit(town, 2, 900), "nobody has mapped a limit here")
        XCTAssertNil(limit(town, 3, 0))
        XCTAssertEqual(limit(motorway, 0, 100)?.value, 60)
        XCTAssertEqual(limit(motorway, 0, 600)?.value, 100)
        XCTAssertNil(limit(motorway, 0, 1500), "a motorway without a limit")
    }

    func testLimitsAndSpeedsUseTheUnitsOfTheCountryTheRoadIsIn() {
        XCTAssertEqual(limit(exit, 0, 600), SpeedLimit(value: 62, unit: .miles, square: true))
        XCTAssertEqual(DriveGuidance.shownSpeed(13.9, unit: .kilometres), 50)
        XCTAssertEqual(DriveGuidance.shownSpeed(13.4112, unit: .miles), 30)
        XCTAssertEqual(DriveGuidance.shownSpeed(-1, unit: .kilometres), 0)
    }

    func testLimitsThatDoNotMatchTheRoadAreLeftOut() {
        var route = Self.routes[0]
        route.legs[0].annotation?.maxspeed?.removeFirst()
        XCTAssertNil(limit(NavigationCore.createTrip(route), 0, 10))
        route.legs[0].annotation = nil
        XCTAssertNil(limit(NavigationCore.createTrip(route), 0, 10))
    }

    func testArrowsMirrorAndTheOneToFollowIsDrawnLast() {
        XCTAssertEqual(DriveGuidance.laneArrow("left").line.last, ArrowPoint(3, 15))
        XCTAssertEqual(DriveGuidance.laneArrow("sharp left").line.last, ArrowPoint(4, 18))
        XCTAssertEqual(DriveGuidance.laneArrow("none").head, [])
        let both = DriveGuidance.laneDrawing(Lane(directions: ["right", "straight"], usable: true, follow: "right"))
        XCTAssertEqual(both.arrows.map(\.dim), [true, false])
        XCTAssertEqual(both.arrows[1].line, DriveGuidance.laneArrow("right").line)
        XCTAssertEqual(both.shift, -2.5)
        XCTAssertEqual(DriveGuidance.laneDrawing(Lane(directions: [], usable: false)).shift, 0)
        XCTAssertEqual(DriveGuidance.laneDrawing(Lane(directions: ["left"], usable: false)).shift, 4.5)
    }

    func testADriveShowsLanesLimitAndSpeedAndOnlyWarnsAboveTheLimit() {
        let session = GuidanceSession()
        let harbour = Place(id: "test:harbour", name: "Harbour", point: town.points.last!, kind: "town")
        let start = session.start(route: Self.routes[0], destination: harbour, mode: .car)
        XCTAssertEqual(start.drive?.limit?.value, 50)
        XCTAssertNil(start.drive?.speed)
        let road = town.points[0]
        func drive(_ east: Double, _ speed: Double, north: Double = 0) -> DriveStatus? {
            session.onLocation(LocationFix(point: LonLat(road.lon + east, road.lat + north), accuracy: 5, speed: speed))?.state.drive
        }
        let steady = drive(0.0036, 13.9)
        XCTAssertEqual(steady?.speed, 50)
        XCTAssertEqual(steady?.over, false)
        XCTAssertEqual(steady?.lanes, [])
        let fast = drive(0.0060, 14.2)
        XCTAssertEqual(fast?.over, true)
        XCTAssertEqual(fast?.lanes.count, 4)
        XCTAssertEqual(drive(0.0062, 14.2, north: 0.002), DriveStatus(speed: 51))
    }
}
