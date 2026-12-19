import XCTest
import CoreGraphics
@testable import ClowderComputerCore

final class GeometryTests: XCTestCase {
    let window = CGRect(x: 100, y: 100, width: 800, height: 600)

    func testInside() {
        XCTAssertTrue(isOnScreen(control: CGRect(x: 200, y: 200, width: 80, height: 20), window: window))
    }

    func testPartlyOverlapping() {
        XCTAssertTrue(isOnScreen(control: CGRect(x: 850, y: 680, width: 100, height: 50), window: window))
    }

    func testFullyBelow() {
        XCTAssertFalse(isOnScreen(control: CGRect(x: 200, y: 900, width: 80, height: 20), window: window))
    }

    func testJustTouchingEdge() {
        XCTAssertFalse(isOnScreen(control: CGRect(x: 200, y: 700, width: 80, height: 20), window: window))
    }

    func testZeroSize() {
        XCTAssertFalse(isOnScreen(control: CGRect(x: 200, y: 200, width: 0, height: 0), window: window))
        XCTAssertFalse(isOnScreen(control: CGRect(x: 200, y: 200, width: 80, height: 0), window: window))
    }
}
