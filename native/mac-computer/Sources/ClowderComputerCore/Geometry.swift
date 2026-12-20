import CoreGraphics
import Foundation

/// A control is on screen when its frame overlaps the window's frame with some area.
/// Controls scrolled out of view, or with no area, are skipped like Windows' IsOffscreen.
public func isOnScreen(control: CGRect, window: CGRect) -> Bool {
    let i = control.intersection(window)
    return !i.isNull && i.width > 0 && i.height > 0
}

// MARK: - Vision mode (twins of src/host/visionGeometry.ts where they share a name)

/// Accessibility and CGWindow points -> physical pixels (what the JSON carries on both platforms).
public func pointsToPixels(_ r: CGRect, scale: CGFloat) -> CGRect {
    CGRect(x: r.origin.x * scale, y: r.origin.y * scale, width: r.width * scale, height: r.height * scale)
}

public func pointsToPixels(_ p: CGPoint, scale: CGFloat) -> CGPoint {
    CGPoint(x: p.x * scale, y: p.y * scale)
}

public func pixelsToPoints(_ r: CGRect, scale: CGFloat) -> CGRect {
    pointsToPixels(r, scale: 1 / scale)
}

public func pixelsToPoints(_ p: CGPoint, scale: CGFloat) -> CGPoint {
    CGPoint(x: p.x / scale, y: p.y / scale)
}

/// JavaScript's Math.round: halves go up, also below zero.
public func jsRound(_ v: Double) -> Double {
    (v + 0.5).rounded(.down)
}

public struct FitSize: Equatable {
    public let width: Int
    public let height: Int
    public let scale: Double
    public init(width: Int, height: Int, scale: Double) {
        self.width = width
        self.height = height
        self.scale = scale
    }
}

/// Picture size for a w×h area, longest side at most `max`; never upscales.
public func fitSize(width w: Int, height h: Int, max: Int = 1280) -> FitSize {
    let scale = Swift.min(1, Double(max) / Double(Swift.max(w, h, 1)))
    if scale >= 1 { return FitSize(width: w, height: h, scale: 1) }
    return FitSize(width: Swift.max(1, Int(jsRound(Double(w) * scale))), height: Swift.max(1, Int(jsRound(Double(h) * scale))), scale: scale)
}

/// steps + 1 integer points from `from` to `to`, both included, evenly spaced.
public func dragPath(from: CGPoint, to: CGPoint, steps: Int = 12) -> [CGPoint] {
    let n = Swift.max(1, steps)
    return (0...n).map { i in
        CGPoint(x: jsRound(Double(from.x) + Double(to.x - from.x) * Double(i) / Double(n)),
                y: jsRound(Double(from.y) + Double(to.y - from.y) * Double(i) / Double(n)))
    }
}

public struct ScrollWheels: Equatable {
    public let vertical: Int32
    public let horizontal: Int32
    public init(vertical: Int32, horizontal: Int32) {
        self.vertical = vertical
        self.horizontal = horizontal
    }
}

/// Notches as the agent gives them (dy > 0 down, dx > 0 right) -> CGEvent's wheel1 (> 0 up) and wheel2 (> 0 left).
public func scrollWheels(dx: Int, dy: Int) -> ScrollWheels {
    let clamp = { (v: Int) -> Int32 in Int32(Swift.max(-100, Swift.min(100, v))) }
    return ScrollWheels(vertical: -clamp(dy), horizontal: -clamp(dx))
}

/// The part of a width×height picture a region asks for (window-relative px); no region or an empty one = all of it,
/// nil when it lies outside.
public func cropArea(region: CGRect?, width: Int, height: Int) -> CGRect? {
    let all = CGRect(x: 0, y: 0, width: width, height: height)
    guard let r = region, r.width > 0, r.height > 0 else { return all }
    let i = r.integral.intersection(all)
    if i.isNull || i.width <= 0 || i.height <= 0 { return nil }
    return i
}

/// A display: its frame in global top-left points and its backing scale.
public struct ScreenInfo: Equatable {
    public let frame: CGRect
    public let scale: CGFloat
    public init(frame: CGRect, scale: CGFloat) {
        self.frame = frame
        self.scale = scale
    }
}

private func overlap(_ a: CGRect, _ b: CGRect) -> CGFloat {
    let i = a.intersection(b)
    return i.isNull ? 0 : i.width * i.height
}

/// The scale of the screen holding most of a window (points); the main (first) screen when it's on none.
/// One scale per window: a window spanning two displays of different scales is mapped with its main display's.
public func scaleFor(window: CGRect, screens: [ScreenInfo]) -> CGFloat {
    guard let main = screens.first else { return 1 }
    var best = main
    var most: CGFloat = 0
    for s in screens {
        let a = overlap(s.frame, window)
        if a > most {
            most = a
            best = s
        }
    }
    return best.scale
}

/// The scale for a point given in physical pixels: the screen whose pixel frame holds it. Screens of different
/// scales can claim the same pixel; then the one holding most of `near` (the working window, in points) wins.
public func scaleFor(pixel p: CGPoint, screens: [ScreenInfo], near: CGRect?) -> CGFloat {
    let holding = screens.filter { pointsToPixels($0.frame, scale: $0.scale).contains(p) }
    if holding.count > 1, let w = near {
        return scaleFor(window: w, screens: holding)
    }
    if let s = holding.first { return s.scale }
    return screens.first?.scale ?? 1
}

/// An on-screen window as the window server lists it, front to back.
public struct WindowInfo: Equatable {
    public let id: Int
    public let pid: Int32
    public let bounds: CGRect
    public let alpha: Double
    public init(id: Int, pid: Int32, bounds: CGRect, alpha: Double) {
        self.id = id
        self.pid = pid
        self.bounds = bounds
        self.alpha = alpha
    }
}

/// The frontmost window containing a point (points), skipping fully see-through ones.
public func topmostWindow(at p: CGPoint, in list: [WindowInfo]) -> WindowInfo? {
    list.first { $0.alpha > 0 && $0.bounds.contains(p) }
}

/// The window a point counts as: the working window when the one under it is its app's (a sheet, menu or popup),
/// else the window under it.
public func hitRoot(under: WindowInfo, target: Int, targetPid: Int32) -> Int {
    target > 0 && targetPid > 0 && under.pid == targetPid ? target : under.id
}
