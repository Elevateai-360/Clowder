import Foundation

public let appFolders: [String] = [
    "/Applications",
    "/Applications/Utilities",
    "/System/Applications",
    "/System/Applications/Utilities",
    NSString(string: "~/Applications").expandingTildeInPath,
]

/// A top-level .app bundle that is not hidden and not nested inside another app.
public func isLaunchableApp(path: String) -> Bool {
    let parts = path.split(separator: "/").map(String.init)
    guard let last = parts.last, last.hasSuffix(".app"), !last.hasPrefix(".") else { return false }
    return !parts.dropLast().contains { $0.hasSuffix(".app") }
}
