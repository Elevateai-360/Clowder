import XCTest
@testable import ClowderComputerCore

final class VersionTests: XCTestCase {
    func testProtocolVersionIsOne() {
        XCTAssertEqual(helperProtocolVersion, 1)
    }
}
