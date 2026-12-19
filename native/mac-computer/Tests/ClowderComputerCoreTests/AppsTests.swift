import XCTest
@testable import ClowderComputerCore

final class AppsTests: XCTestCase {
    func testLaunchable() {
        XCTAssertTrue(isLaunchableApp(path: "/Applications/Safari.app"))
        XCTAssertTrue(isLaunchableApp(path: "/Applications/Utilities/Terminal.app"))
    }

    func testNestedAppIsNot() {
        XCTAssertFalse(isLaunchableApp(path: "/Applications/Foo.app/Contents/Bar.app"))
    }

    func testHiddenAndNonAppAreNot() {
        XCTAssertFalse(isLaunchableApp(path: "/Applications/.Hidden.app"))
        XCTAssertFalse(isLaunchableApp(path: "/Applications/readme.txt"))
    }

    func testFolders() {
        XCTAssertEqual(appFolders.count, 5)
        XCTAssertEqual(Array(appFolders.prefix(4)), [
            "/Applications", "/Applications/Utilities",
            "/System/Applications", "/System/Applications/Utilities",
        ])
        XCTAssertFalse(appFolders[4].hasPrefix("~"))
        XCTAssertTrue(appFolders[4].hasSuffix("/Applications"))
    }
}
