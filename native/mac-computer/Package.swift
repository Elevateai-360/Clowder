// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "clowder-computer",
    platforms: [.macOS(.v12)],
    targets: [
        .target(name: "ClowderComputerCore"),
        .executableTarget(name: "clowder-computer", dependencies: ["ClowderComputerCore"]),
        .testTarget(name: "ClowderComputerCoreTests", dependencies: ["ClowderComputerCore"]),
    ]
)
