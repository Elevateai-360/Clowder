import XCTest
import CoreGraphics
@testable import ClowderComputerCore

/// Vision mode maths on the Mac: points <-> physical pixels, picture size, drag path, scroll sign, crop, screen
/// choice, the window under a point and its root. The size and path cases are twins of src/host/visionGeometry.check.ts.
final class VisionGeometryTests: XCTestCase {
    func testPointsToPixelsDoublesEveryField() {
        let r = CGRect(x: -720, y: 25, width: 640.5, height: 400)
        XCTAssertEqual(pointsToPixels(r, scale: 2), CGRect(x: -1440, y: 50, width: 1281, height: 800))
    }

    func testPixelsToPointsReverses() {
        let r = CGRect(x: -720, y: 25, width: 640.5, height: 400)
        XCTAssertEqual(pixelsToPoints(pointsToPixels(r, scale: 2), scale: 2), r)
        XCTAssertEqual(pixelsToPoints(CGPoint(x: 300, y: 401), scale: 2), CGPoint(x: 150, y: 200.5))
        XCTAssertEqual(pointsToPixels(CGPoint(x: 150, y: 200.5), scale: 2), CGPoint(x: 300, y: 401))
    }

    func testFitSizeHalvesA2560Window() {
        XCTAssertEqual(fitSize(width: 2560, height: 1440), FitSize(width: 1280, height: 720, scale: 0.5))
    }

    func testFitSizeNeverUpscales() {
        XCTAssertEqual(fitSize(width: 800, height: 600), FitSize(width: 800, height: 600, scale: 1))
    }

    func testDragPathEvenSteps() {
        let path = dragPath(from: CGPoint(x: 0, y: 0), to: CGPoint(x: 120, y: 0), steps: 12)
        XCTAssertEqual(path.count, 13)
        XCTAssertEqual(path.first, CGPoint(x: 0, y: 0))
        XCTAssertEqual(path.last, CGPoint(x: 120, y: 0))
        for i in 1..<path.count { XCTAssertEqual(path[i].x - path[i - 1].x, 10) }
    }

    func testDragPathRoundsLikeMathRound() {
        // JS Math.round: halves go up, also below zero (-2.5 -> -2)
        let path = dragPath(from: CGPoint(x: 0, y: 0), to: CGPoint(x: -5, y: 5), steps: 2)
        XCTAssertEqual(path, [CGPoint(x: 0, y: 0), CGPoint(x: -2, y: 3), CGPoint(x: -5, y: 5)])
    }

    func testScrollSign() {
        // dy > 0 scrolls down, dx > 0 right; CGEvent's wheel1 > 0 is up and wheel2 > 0 is left
        XCTAssertEqual(scrollWheels(dx: 0, dy: 3), ScrollWheels(vertical: -3, horizontal: 0))
        XCTAssertEqual(scrollWheels(dx: 2, dy: -1), ScrollWheels(vertical: 1, horizontal: -2))
    }

    func testCropAreaWholeWhenNoRegion() {
        XCTAssertEqual(cropArea(region: nil, width: 800, height: 600), CGRect(x: 0, y: 0, width: 800, height: 600))
        XCTAssertEqual(cropArea(region: CGRect(x: 10, y: 10, width: 0, height: 50), width: 800, height: 600),
                       CGRect(x: 0, y: 0, width: 800, height: 600))
    }

    func testCropAreaClipsToThePicture() {
        XCTAssertEqual(cropArea(region: CGRect(x: 700, y: 500, width: 200, height: 200), width: 800, height: 600),
                       CGRect(x: 700, y: 500, width: 100, height: 100))
    }

    func testCropAreaOutsideIsNil() {
        XCTAssertNil(cropArea(region: CGRect(x: 900, y: 0, width: 50, height: 50), width: 800, height: 600))
    }

    let screens = [
        ScreenInfo(frame: CGRect(x: 0, y: 0, width: 1440, height: 900), scale: 2),
        ScreenInfo(frame: CGRect(x: 1440, y: 0, width: 1920, height: 1080), scale: 1),
    ]

    func testScaleForWindowUsesTheScreenWithMostOfIt() {
        XCTAssertEqual(scaleFor(window: CGRect(x: 100, y: 100, width: 400, height: 300), screens: screens), 2)
        XCTAssertEqual(scaleFor(window: CGRect(x: 1300, y: 100, width: 800, height: 300), screens: screens), 1)
        XCTAssertEqual(scaleFor(window: CGRect(x: 9000, y: 9000, width: 10, height: 10), screens: screens), 2, "off every screen: the main one")
    }

    func testScaleForPixelPoint() {
        XCTAssertEqual(scaleFor(pixel: CGPoint(x: 400, y: 300), screens: screens, near: nil), 2)
        XCTAssertEqual(scaleFor(pixel: CGPoint(x: 3000, y: 300), screens: screens, near: nil), 1)
        // 2000 px is on both: the main screen in pixels (0-2880) and the second one (1440-3360); the working window decides
        XCTAssertEqual(scaleFor(pixel: CGPoint(x: 2000, y: 300), screens: screens, near: CGRect(x: 1500, y: 0, width: 600, height: 400)), 1)
        XCTAssertEqual(scaleFor(pixel: CGPoint(x: 2000, y: 300), screens: screens, near: CGRect(x: 800, y: 0, width: 400, height: 400)), 2)
        XCTAssertEqual(scaleFor(pixel: CGPoint(x: -50, y: -50), screens: [], near: nil), 1, "no screens: 1")
    }

    func testTopmostWindowSkipsSeeThroughAndMissed() {
        let list = [
            WindowInfo(id: 1, pid: 10, bounds: CGRect(x: 0, y: 0, width: 50, height: 50), alpha: 1),
            WindowInfo(id: 2, pid: 20, bounds: CGRect(x: 0, y: 0, width: 500, height: 500), alpha: 0),
            WindowInfo(id: 3, pid: 30, bounds: CGRect(x: 0, y: 0, width: 500, height: 500), alpha: 1),
            WindowInfo(id: 4, pid: 40, bounds: CGRect(x: 0, y: 0, width: 500, height: 500), alpha: 1),
        ]
        XCTAssertEqual(topmostWindow(at: CGPoint(x: 100, y: 100), in: list)?.id, 3)
        XCTAssertEqual(topmostWindow(at: CGPoint(x: 10, y: 10), in: list)?.id, 1)
        XCTAssertNil(topmostWindow(at: CGPoint(x: 600, y: 10), in: list))
    }

    func testHitRoot() {
        let popup = WindowInfo(id: 91, pid: 500, bounds: .zero, alpha: 1)
        let other = WindowInfo(id: 92, pid: 600, bounds: .zero, alpha: 1)
        XCTAssertEqual(hitRoot(under: popup, target: 7, targetPid: 500), 7, "the target app's sheet or menu: the target")
        XCTAssertEqual(hitRoot(under: other, target: 7, targetPid: 500), 92, "another app: that window")
        XCTAssertEqual(hitRoot(under: popup, target: 0, targetPid: 0), 91, "no target: that window")
    }
}
