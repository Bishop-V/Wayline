// swift-tools-version:5.9
// Map data, search and trip planning shared by the app. Plain Swift without UI, so its tests run on a Mac without a simulator.
import PackageDescription

let package = Package(
    name: "WaylineCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "WaylineCore", targets: ["WaylineCore"]),
    ],
    targets: [
        .target(name: "WaylineCore", linkerSettings: [.linkedLibrary("z")]),
        .testTarget(name: "WaylineCoreTests", dependencies: ["WaylineCore"]),
    ]
)
