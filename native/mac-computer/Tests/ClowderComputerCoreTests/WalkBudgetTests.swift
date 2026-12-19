import XCTest
@testable import ClowderComputerCore

final class WalkBudgetTests: XCTestCase {
    func testKeepStopsAfter220() {
        var b = WalkBudget()
        for _ in 0..<220 { XCTAssertTrue(b.keep()) }
        XCTAssertFalse(b.keep())
    }

    func testVisitStopsAfter5000() {
        var b = WalkBudget()
        for _ in 0..<5000 { XCTAssertTrue(b.visit()) }
        XCTAssertFalse(b.visit())
    }

    func testVisitStopsAtDeadline() {
        var t: TimeInterval = 100
        var b = WalkBudget(now: { t })
        XCTAssertTrue(b.visit())
        t = 119
        XCTAssertTrue(b.visit())
        t = 121
        XCTAssertFalse(b.visit())
    }
}
