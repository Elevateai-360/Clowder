import XCTest
@testable import ClowderComputerCore

final class WatchLinesTests: XCTestCase {
    var t: TimeInterval = 1000
    func lines() -> WatchLines { WatchLines(now: { [unowned self] in self.t }) }

    func testMarkedKeyDownIsU() {
        var w = lines()
        XCTAssertEqual(w.raw(.keyDown(isEsc: false, isRepeat: false), marked: true, clowderFront: false, pointerOverClowder: false), "u")
    }

    func testMarkedClickIsU() {
        var w = lines()
        XCTAssertEqual(w.raw(.click, marked: true, clowderFront: false, pointerOverClowder: false), "u")
    }

    func testMarkedInputAimedAtClowderOrMovesSaysNothing() {
        var w = lines()
        XCTAssertNil(w.raw(.keyDown(isEsc: false, isRepeat: false), marked: true, clowderFront: true, pointerOverClowder: false))
        XCTAssertNil(w.raw(.click, marked: true, clowderFront: false, pointerOverClowder: true))
        XCTAssertNil(w.raw(.move, marked: true, clowderFront: false, pointerOverClowder: false))
        XCTAssertNil(w.raw(.keyUp(isEsc: false), marked: true, clowderFront: false, pointerOverClowder: false))
    }

    func testMarkedEscIsNotE() {
        var w = lines()
        XCTAssertEqual(w.raw(.keyDown(isEsc: true, isRepeat: false), marked: true, clowderFront: false, pointerOverClowder: false), "u")
    }

    func testRealKeyDownWithClowderInFrontIsNil() {
        var w = lines()
        XCTAssertNil(w.raw(.keyDown(isEsc: false, isRepeat: false), marked: false, clowderFront: true, pointerOverClowder: false))
    }

    func testRealKeyDownOutsideClowderIsK() {
        var w = lines()
        XCTAssertEqual(w.raw(.keyDown(isEsc: false, isRepeat: false), marked: false, clowderFront: false, pointerOverClowder: false), "k")
    }

    func testEscOncePerPress() {
        var w = lines()
        XCTAssertEqual(w.raw(.keyDown(isEsc: true, isRepeat: false), marked: false, clowderFront: true, pointerOverClowder: false), "e")
        t += 1
        XCTAssertNil(w.raw(.keyDown(isEsc: true, isRepeat: true), marked: false, clowderFront: true, pointerOverClowder: false))
        XCTAssertNil(w.raw(.keyUp(isEsc: true), marked: false, clowderFront: true, pointerOverClowder: false))
        XCTAssertEqual(w.raw(.keyDown(isEsc: true, isRepeat: false), marked: false, clowderFront: true, pointerOverClowder: false), "e")
    }

    func testRealEscOutsideClowderIsAlsoAKey() {
        var w = lines()
        XCTAssertEqual(w.rawLines(.keyDown(isEsc: true, isRepeat: false), marked: false, clowderFront: false, pointerOverClowder: false), ["e", "k"])
        XCTAssertEqual(w.rawLines(.keyDown(isEsc: true, isRepeat: true), marked: false, clowderFront: false, pointerOverClowder: false), [])
    }

    func testEscIsNotRateLimited() {
        var w = lines()
        XCTAssertEqual(w.raw(.keyDown(isEsc: true, isRepeat: false), marked: false, clowderFront: true, pointerOverClowder: false), "e")
        XCTAssertNil(w.raw(.keyUp(isEsc: true), marked: false, clowderFront: true, pointerOverClowder: false))
        XCTAssertEqual(w.raw(.keyDown(isEsc: true, isRepeat: false), marked: false, clowderFront: true, pointerOverClowder: false), "e")
    }

    func testMovesAreRateLimited() {
        var w = lines()
        XCTAssertEqual(w.raw(.move, marked: false, clowderFront: false, pointerOverClowder: false), "m")
        t = 1000.05
        XCTAssertNil(w.raw(.move, marked: false, clowderFront: false, pointerOverClowder: false))
        t = 1000.1
        XCTAssertEqual(w.raw(.move, marked: false, clowderFront: false, pointerOverClowder: false), "m")
    }

    func testKindsAreLimitedSeparately() {
        var w = lines()
        XCTAssertEqual(w.raw(.move, marked: false, clowderFront: false, pointerOverClowder: false), "m")
        XCTAssertEqual(w.raw(.click, marked: false, clowderFront: false, pointerOverClowder: false), "c")
        XCTAssertEqual(w.raw(.keyDown(isEsc: false, isRepeat: false), marked: false, clowderFront: false, pointerOverClowder: false), "k")
        XCTAssertEqual(w.raw(.click, marked: true, clowderFront: false, pointerOverClowder: false), "u")
        XCTAssertNil(w.raw(.click, marked: false, clowderFront: false, pointerOverClowder: false))
    }

    func testRealMouseOverClowderIsNil() {
        var w = lines()
        XCTAssertNil(w.raw(.move, marked: false, clowderFront: false, pointerOverClowder: true))
        XCTAssertNil(w.raw(.click, marked: false, clowderFront: false, pointerOverClowder: true))
    }

    func testPollMovedIsM() {
        var w = lines()
        XCTAssertEqual(w.poll(pointerMoved: true, idleReset: false), "m")
    }

    func testPollIdleResetIsI() {
        var w = lines()
        XCTAssertEqual(w.poll(pointerMoved: false, idleReset: true), "i")
    }

    func testPollAimedAtClowderOrNothingNewIsNil() {
        var w = lines()
        XCTAssertNil(w.poll(pointerMoved: false, idleReset: false))
        XCTAssertNil(w.poll(pointerMoved: true, idleReset: false, pointerOverClowder: true))
        XCTAssertNil(w.poll(pointerMoved: false, idleReset: true, clowderFront: true))
    }

    func testRawPollSaysPOnlyWithoutRealEvents() {
        var w = lines()
        XCTAssertEqual(w.rawPoll(pointerMoved: true, idleReset: false), "p")
        XCTAssertEqual(w.rawPoll(pointerMoved: false, idleReset: true), "i")
        _ = w.raw(.move, marked: false, clowderFront: false, pointerOverClowder: false)
        XCTAssertNil(w.rawPoll(pointerMoved: true, idleReset: false))
        XCTAssertEqual(w.rawPoll(pointerMoved: true, idleReset: false), "p")
    }
}
