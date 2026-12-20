// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "clowder-computer",
    platforms: [.macOS(.v12)],
    targets: [
        .target(name: "ClowderComputerCore"),
        .executableTarget(
            name: "clowder-computer",
            dependencies: ["ClowderComputerCore"],
            // ScreenCaptureKit is missing before macOS 12.3: link it weakly so the helper still starts there
            linkerSettings: [.unsafeFlags(["-Xlinker", "-weak_framework", "-Xlinker", "ScreenCaptureKit"])]
        ),
        .testTarget(name: "ClowderComputerCoreTests", dependencies: ["ClowderComputerCore"]),
    ]
)
