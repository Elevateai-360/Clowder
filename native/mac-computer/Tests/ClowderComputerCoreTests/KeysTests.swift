import XCTest
import CoreGraphics
@testable import ClowderComputerCore

final class KeysTests: XCTestCase {
    func testCmdS() throws {
        let k = try keyPress(mods: ["cmd"], key: "s")
        XCTAssertEqual(k.code, 1)
        XCTAssertEqual(k.flags, CGEventFlags.maskCommand.rawValue)
    }

    func testCtrlStaysControl() throws {
        let k = try keyPress(mods: ["ctrl"], key: "a")
        XCTAssertEqual(k.code, 0)
        XCTAssertEqual(k.flags, CGEventFlags.maskControl.rawValue)
    }

    func testOptionShiftCombine() throws {
        let k = try keyPress(mods: ["option", "shift"], key: "tab")
        XCTAssertEqual(k.code, 48)
        XCTAssertEqual(k.flags, CGEventFlags.maskAlternate.rawValue | CGEventFlags.maskShift.rawValue)
    }

    func testNamedKeysAndFunctionKeys() throws {
        XCTAssertEqual(try keyPress(mods: [], key: "f5").code, 96)
        XCTAssertEqual(try keyPress(mods: [], key: "enter").code, 36)
        XCTAssertEqual(try keyPress(mods: [], key: "return").code, 36)
        XCTAssertEqual(try keyPress(mods: [], key: "pagedown").code, 121)
        XCTAssertEqual(try keyPress(mods: [], key: "5").code, 23)
        XCTAssertEqual(try keyPress(mods: [], key: "f12").code, 111)
        XCTAssertEqual(try keyPress(mods: [], key: "Esc").code, 53)
        XCTAssertEqual(try keyPress(mods: [], key: "f5").flags, 0)
    }

    func testPunctuationShortcuts() throws {
        let comma = try keyPress(mods: ["cmd"], key: ",")
        XCTAssertEqual(comma.code, 0x2B)
        XCTAssertEqual(comma.flags, CGEventFlags.maskCommand.rawValue)
        XCTAssertEqual(try keyPress(mods: ["cmd"], key: "/").code, 0x2C)
        XCTAssertEqual(try keyPress(mods: ["cmd"], key: "-").code, 0x1B)
        XCTAssertEqual(try keyPress(mods: ["cmd"], key: "=").code, 0x18)
        XCTAssertEqual(try keyPress(mods: ["cmd", "shift"], key: "[").code, 0x21)
        XCTAssertEqual(try keyPress(mods: [], key: "\\").code, 0x2A)
        XCTAssertEqual(try keyPress(mods: [], key: "`").code, 0x32)
    }

    func testUnknownModThrows() {
        XCTAssertThrowsError(try keyPress(mods: ["hyper"], key: "s")) {
            XCTAssertEqual($0 as? KeyError, .unknown("hyper"))
        }
    }

    func testUnknownKeyThrows() {
        XCTAssertThrowsError(try keyPress(mods: [], key: "banana")) {
            XCTAssertEqual($0 as? KeyError, .unknown("banana"))
        }
    }
}
