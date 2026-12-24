import Foundation
import XCTest
@testable import WaylineCore

final class NavigationTests: XCTestCase {
    private let destination = Place(
        id: "test:dest",
        name: "Central Station",
        point: LonLat(10.0025, 45.0040),
        kind: "station"
    )

    // Recorded test drive fixture mirrored identically in android/core/src/test/.../NavigationTest.kt.
    // Route goes north on River Rd (300 m), turns right onto Oak Ave (200 m), turns left onto Station Way (150 m), arrives.
    private func recordedRoute() -> OsrmRoute {
        let p0 = LonLat(10.0000, 45.0000)
        let p1 = LonLat(10.0000, 45.0027)
        let p2 = LonLat(10.0025, 45.0027)
        let p3 = LonLat(10.0025, 45.0040)

        let step0 = OsrmStep(
            geometry: Polyline.encode([p0, p1]),
            maneuver: OsrmManeuver(type: "depart", modifier: "straight", location: [p0.lon, p0.lat], instruction: "Head north on River Rd."),
            name: "River Rd",
            distance: 300,
            duration: 30,
            voiceInstructions: [
                OsrmVoiceInstruction(distanceAlongGeometry: 290, announcement: "Head north on River Rd, then turn right onto Oak Ave"),
                OsrmVoiceInstruction(distanceAlongGeometry: 100, announcement: "In 100 metres, turn right onto Oak Ave"),
            ],
            bannerInstructions: [
                OsrmBannerInstruction(
                    distanceAlongGeometry: 300,
                    primary: OsrmBannerText(text: "Turn right onto Oak Ave", type: "turn", modifier: "right")
                ),
            ]
        )
        let step1 = OsrmStep(
            geometry: Polyline.encode([p1, p2]),
            maneuver: OsrmManeuver(type: "turn", modifier: "right", location: [p1.lon, p1.lat], instruction: "Turn right onto Oak Ave."),
            name: "Oak Ave",
            distance: 200,
            duration: 20,
            voiceInstructions: [
                OsrmVoiceInstruction(distanceAlongGeometry: 120, announcement: "In 120 metres, turn left onto Station Way"),
            ],
            bannerInstructions: [
                OsrmBannerInstruction(
                    distanceAlongGeometry: 200,
                    primary: OsrmBannerText(text: "Turn left onto Station Way", type: "turn", modifier: "left")
                ),
            ]
        )
        let step2 = OsrmStep(
            geometry: Polyline.encode([p2, p3]),
            maneuver: OsrmManeuver(type: "turn", modifier: "left", location: [p2.lon, p2.lat], instruction: "Turn left onto Station Way."),
            name: "Station Way",
            distance: 145,
            duration: 15,
            voiceInstructions: [
                OsrmVoiceInstruction(distanceAlongGeometry: 60, announcement: "Your destination is ahead"),
            ],
            bannerInstructions: [
                OsrmBannerInstruction(
                    distanceAlongGeometry: 145,
                    primary: OsrmBannerText(text: "Arrive at Central Station", type: "arrive")
                ),
            ]
        )
        let step3 = OsrmStep(
            geometry: Polyline.encode([p3, p3]),
            maneuver: OsrmManeuver(type: "arrive", location: [p3.lon, p3.lat], instruction: "Arrive at your destination."),
            distance: 0,
            duration: 0
        )
        return OsrmRoute(
            distance: 645,
            duration: 65,
            legs: [OsrmLeg(steps: [step0, step1, step2, step3], distance: 645, duration: 65)]
        )
    }

    private func reroutedRoute() -> OsrmRoute {
        let r0 = LonLat(9.9985, 45.0010)
        let r1 = LonLat(10.0025, 45.0010)
        let r2 = LonLat(10.0025, 45.0040)
        return OsrmRoute(
            distance: 650,
            duration: 60,
            legs: [
                OsrmLeg(
                    steps: [
                        OsrmStep(
                            geometry: Polyline.encode([r0, r1]),
                            maneuver: OsrmManeuver(type: "depart", modifier: "straight", location: [r0.lon, r0.lat]),
                            name: "Elm St",
                            distance: 315,
                            duration: 30,
                            voiceInstructions: [
                                OsrmVoiceInstruction(distanceAlongGeometry: 200, announcement: "Continue on Elm St, then turn left onto Station Way"),
                            ],
                            bannerInstructions: [
                                OsrmBannerInstruction(
                                    distanceAlongGeometry: 315,
                                    primary: OsrmBannerText(text: "Turn left onto Station Way", type: "turn", modifier: "left")
                                ),
                            ]
                        ),
                        OsrmStep(
                            geometry: Polyline.encode([r1, r2]),
                            maneuver: OsrmManeuver(type: "turn", modifier: "left", location: [r1.lon, r1.lat]),
                            name: "Station Way",
                            distance: 335,
                            duration: 30,
                            voiceInstructions: [
                                OsrmVoiceInstruction(distanceAlongGeometry: 60, announcement: "You have arrived near Central Station"),
                            ],
                            bannerInstructions: [
                                OsrmBannerInstruction(
                                    distanceAlongGeometry: 335,
                                    primary: OsrmBannerText(text: "Arrive at Central Station", type: "arrive")
                                ),
                            ]
                        ),
                    ],
                    distance: 650,
                    duration: 60
                ),
            ]
        )
    }

    func testRecordedTestDriveProducesExactInstructionsAndReroutesOnWrongTurn() {
        let session = GuidanceSession()
        let initial = session.start(route: recordedRoute(), destination: destination, mode: .car)
        XCTAssertEqual("Turn right onto Oak Ave", initial.progress.instruction.text)
        XCTAssertEqual("turn", initial.progress.instruction.type)
        XCTAssertEqual("right", initial.progress.instruction.modifier)
        XCTAssertFalse(initial.arrived)

        // Start driving north along River Rd.
        let fix1 = session.onLocation(LocationFix(point: LonLat(10.0000, 45.0002), accuracy: 5))!
        XCTAssertEqual("Turn right onto Oak Ave", fix1.state.progress.instruction.text)
        XCTAssertEqual("Head north on River Rd, then turn right onto Oak Ave", fix1.spokenAnnouncement)

        // Same step before next announcement threshold: voice should not repeat.
        let fix2 = session.onLocation(LocationFix(point: LonLat(10.0000, 45.0010), accuracy: 5))!
        XCTAssertNil(fix2.spokenAnnouncement)

        // Wrong turn west onto a side street (3 fixes ~120 m off route > 45 m + 5 m threshold).
        let off1 = session.onLocation(LocationFix(point: LonLat(9.9985, 45.0010), accuracy: 5))!
        XCTAssertEqual(1, off1.state.offRouteStrikes)
        XCTAssertFalse(off1.state.rerouting)

        let off2 = session.onLocation(LocationFix(point: LonLat(9.9985, 45.0010), accuracy: 5))!
        XCTAssertEqual(2, off2.state.offRouteStrikes)
        XCTAssertFalse(off2.state.rerouting)

        let off3 = session.onLocation(LocationFix(point: LonLat(9.9985, 45.0010), accuracy: 5))!
        XCTAssertEqual(3, off3.state.offRouteStrikes)
        XCTAssertTrue(off3.state.rerouting)
        XCTAssertNil(off3.spokenAnnouncement)

        // Apply rerouted route.
        let rerouted = session.onRerouted(reroutedRoute())!
        XCTAssertFalse(rerouted.rerouting)
        XCTAssertEqual(0, rerouted.offRouteStrikes)
        XCTAssertEqual("Turn left onto Station Way", rerouted.progress.instruction.text)

        // Proceed east on Elm St.
        let backOnTrack = session.onLocation(LocationFix(point: LonLat(10.0005, 45.0010), accuracy: 5))!
        XCTAssertEqual("Continue on Elm St, then turn left onto Station Way", backOnTrack.spokenAnnouncement)
        XCTAssertEqual("left", backOnTrack.state.progress.instruction.modifier)

        // Turn north onto Station Way and approach destination.
        let finalLeg = session.onLocation(LocationFix(point: LonLat(10.0025, 45.0036), accuracy: 5))!
        XCTAssertEqual("Arrive at Central Station", finalLeg.state.progress.instruction.text)
        XCTAssertEqual("You have arrived near Central Station", finalLeg.spokenAnnouncement)
        XCTAssertFalse(finalLeg.state.arrived)

        // Arrive within 25 m.
        let arrived = session.onLocation(LocationFix(point: LonLat(10.0025, 45.0039), accuracy: 5))!
        XCTAssertTrue(arrived.state.arrived)
    }

    /// Straight north through one stop, about 111 m to the stop and as far again to the end.
    private func routeWithAStop() -> OsrmRoute {
        func leg(_ from: LonLat, _ to: LonLat) -> OsrmLeg {
            OsrmLeg(
                steps: [
                    OsrmStep(
                        geometry: Polyline.encode([from, to]),
                        maneuver: OsrmManeuver(type: "depart", modifier: "straight", location: [from.lon, from.lat]),
                        name: "Mill Ln",
                        distance: 111,
                        duration: 12,
                        voiceInstructions: [OsrmVoiceInstruction(distanceAlongGeometry: 111, announcement: "Continue on Mill Ln")]
                    ),
                ],
                distance: 111,
                duration: 12
            )
        }
        let stop = LonLat(10.0, 45.001)
        return OsrmRoute(distance: 222, duration: 24, legs: [leg(LonLat(10.0, 45.0), stop), leg(stop, LonLat(10.0, 45.002))])
    }

    func testTriesAnotherRouteAfterAWaitAndOnlyCountsStopsReallyPassed() {
        let session = GuidanceSession()
        session.start(route: routeWithAStop(), destination: destination, mode: .car)

        // A street beside the second leg: nothing is said, and the stop still lies ahead.
        let beside = session.onLocation(LocationFix(point: LonLat(9.995, 45.0015), accuracy: 5, timestampMs: 1_000))!
        XCTAssertNil(beside.spokenAnnouncement)
        XCTAssertEqual(0, beside.state.legsDone)

        let passed = session.onLocation(LocationFix(point: LonLat(10.0, 45.0013), accuracy: 5, timestampMs: 2_000))!
        XCTAssertEqual("Continue on Mill Ln", passed.spokenAnnouncement)
        XCTAssertEqual(1, passed.state.legsDone)

        func wrongTurn(_ timestampMs: Int64) -> GuidanceState {
            session.onLocation(LocationFix(point: LonLat(9.995, 45.0015), accuracy: 5, timestampMs: timestampMs))!.state
        }
        XCTAssertFalse(wrongTurn(3_000).rerouting)
        XCTAssertFalse(wrongTurn(4_000).rerouting)
        XCTAssertTrue(wrongTurn(5_000).rerouting)
        session.onRerouteFailed()
        XCTAssertFalse(wrongTurn(6_000).rerouting, "Asked again straight after a failure")
        XCTAssertFalse(wrongTurn(12_000).rerouting)
        let again = wrongTurn(13_000)
        XCTAssertTrue(again.rerouting)
        XCTAssertEqual(1, again.legsDone)
        XCTAssertEqual(0, session.onRerouted(reroutedRoute())!.legsDone)
    }

    func testArrivesOnlyOnTheRouteAndStaysArrived() {
        let session = GuidanceSession()
        session.start(route: routeWithAStop(), destination: destination, mode: .car)
        XCTAssertFalse(session.onLocation(LocationFix(point: LonLat(9.995, 45.002), accuracy: 5))!.state.arrived)
        XCTAssertTrue(session.onLocation(LocationFix(point: LonLat(10.0, 45.002), accuracy: 5))!.state.arrived)
        // Walking on from the car doesn't bring the trip back.
        for _ in 0..<4 {
            let away = session.onLocation(LocationFix(point: LonLat(9.995, 45.001), accuracy: 5))!
            XCTAssertTrue(away.state.arrived)
            XCTAssertFalse(away.state.rerouting)
        }
    }

    func testSoundAndOverviewButtonsBehaveProperly() {
        let session = GuidanceSession()
        let start = session.start(route: recordedRoute(), destination: destination, mode: .walk)
        XCTAssertEqual(start.sound, .all)
        XCTAssertFalse(start.overview)

        XCTAssertEqual(session.nextSound()?.sound, .alerts)

        let update = session.onLocation(LocationFix(point: LonLat(10.0000, 45.0002), accuracy: 5))!
        XCTAssertNil(update.spokenAnnouncement)
        XCTAssertNotNil(update.state.lastAnnouncement)
        XCTAssertNil(update.state.drive, "lanes and limits are for driving")
        XCTAssertEqual(session.nextSound()?.sound, .muted)
        XCTAssertEqual(session.nextSound()?.sound, .all)

        let overview = session.toggleOverview()!
        XCTAssertTrue(overview.overview)

        session.stop()
        XCTAssertNil(session.state)
    }

    func testFormatsSpokenDistancesThresholdsAndEta() {
        XCTAssertEqual("1.2 km", NavigationCore.formatSpokenDistance(1240))
        XCTAssertEqual("2 km", NavigationCore.formatSpokenDistance(2010))
        XCTAssertEqual("250 m", NavigationCore.formatSpokenDistance(240))
        XCTAssertEqual("40 m", NavigationCore.formatSpokenDistance(38))
        XCTAssertEqual("5 m", NavigationCore.formatSpokenDistance(2))

        XCTAssertEqual(45, NavigationCore.offRouteThresholdFor(mode: .car))
        XCTAssertEqual(30, NavigationCore.offRouteThresholdFor(mode: .bike))
        XCTAssertEqual(25, NavigationCore.offRouteThresholdFor(mode: .walk))

        let eta = NavigationCore.formatEta(now: Date(timeIntervalSince1970: 0), remainingDurationSeconds: 600, zone: TimeZone(secondsFromGMT: 0)!)
        XCTAssertTrue(eta.contains("12:10"))
    }

    func testDecodesOsrmRouteJsonWithSnakeCaseBearings() throws {
        let encoded = Polyline.encode([LonLat(10.0, 45.0), LonLat(10.0, 45.001)])
        let json = """
        {"distance":120,"duration":15,"legs":[{"distance":120,"duration":15,"steps":[
          {"geometry":"\(encoded)",
           "maneuver":{"type":"depart","modifier":"straight","location":[10.0,45.0],"bearing_before":0,"bearing_after":90},
           "name":"Main St","distance":120,"duration":15,
           "bannerInstructions":[{"distanceAlongGeometry":120,"primary":{"text":"Continue on Main St","type":"depart","modifier":"straight"}}],
           "voiceInstructions":[{"distanceAlongGeometry":100,"announcement":"Continue on Main St"}]}
        ]}]}
        """
        let route = try JSONDecoder().decode(OsrmRoute.self, from: Data(json.utf8))
        let maneuver = route.legs[0].steps[0].maneuver
        XCTAssertEqual(0, maneuver.bearingBefore)
        XCTAssertEqual(90, maneuver.bearingAfter)
        XCTAssertEqual(LonLat(10.0, 45.0), maneuver.lonLat)
    }
}
