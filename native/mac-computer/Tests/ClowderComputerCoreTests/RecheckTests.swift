import XCTest
@testable import ClowderComputerCore

final class RecheckTests: XCTestCase {
    func testSameIsFine() {
        let s = Seen(type: "Button", name: "Save")
        XCTAssertNil(recheck(index: 3, was: s, now: s, did: "clicked"))
    }

    func testGone() {
        let s = Seen(type: "Button", name: "Save")
        XCTAssertEqual(
            recheck(index: 3, was: s, now: nil, did: "clicked"),
            "Control [3] is gone since the last read: the window changed. Nothing was clicked. Read the window again (computer_read) and pick from the new list.")
    }

    func testChanged() {
        XCTAssertEqual(
            recheck(index: 7, was: Seen(type: "Button", name: "Save"), now: Seen(type: "Button", name: "Delete all"), did: "clicked"),
            "Control [7] changed since the last read: it was Button 'Save', now it's Button 'Delete all'. Nothing was clicked. Read the window again (computer_read) and check it's still the one you want.")
    }

    func testEmptyNameShownAsTypeOnly() {
        XCTAssertEqual(
            recheck(index: 1, was: Seen(type: "Edit", name: ""), now: Seen(type: "Button", name: ""), did: "typed into"),
            "Control [1] changed since the last read: it was Edit, now it's Button. Nothing was typed into. Read the window again (computer_read) and check it's still the one you want.")
    }
}
