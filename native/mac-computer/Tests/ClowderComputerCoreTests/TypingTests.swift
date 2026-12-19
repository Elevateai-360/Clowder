import XCTest
@testable import ClowderComputerCore

final class TypingTests: XCTestCase {
    func testCRLFBecomesReturnKey() {
        XCTAssertEqual(typingEvents("a\r\nb"), [.text("a"), .returnKey, .text("b")])
    }

    func testLoneNewlines() {
        XCTAssertEqual(typingEvents("\n\n"), [.returnKey, .returnKey])
        XCTAssertEqual(typingEvents(""), [])
    }

    func testLongEmojiTextIsChunkedWithoutSplittingGraphemes() {
        let input = String(repeating: "👍🏽", count: 50)
        let pieces = typingEvents(input)
        var joined = ""
        for p in pieces {
            guard case .text(let s) = p else { return XCTFail("unexpected return key") }
            XCTAssertLessThanOrEqual(s.utf16.count, 20)
            XCTAssertFalse(s.isEmpty)
            joined += s
        }
        XCTAssertEqual(joined, input)
    }

    func testOversizedGraphemeHasNoEmptyChunkBeforeIt() {
        // one grapheme of 26 UTF-16 units: "e" with 25 combining acute accents
        let big = "e" + String(repeating: "\u{0301}", count: 25)
        XCTAssertEqual(big.count, 1)
        XCTAssertEqual(typingEvents(big), [.text(big)])
        XCTAssertEqual(typingEvents("ab" + big + "c"), [.text("ab"), .text(big), .text("c")])
    }

    func testCutByCharacter() {
        let s = String(repeating: "é", count: 120)
        XCTAssertEqual(cut(s).count, 100)
        XCTAssertEqual(cut("abc", 5), "abc")
        XCTAssertEqual(cut("abc", 2), "ab")
    }
}
