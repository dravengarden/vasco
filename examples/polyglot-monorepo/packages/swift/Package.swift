// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Count",
    targets: [
        .target(name: "Count"),
        .testTarget(name: "CountTests", dependencies: ["Count"])
    ]
)
