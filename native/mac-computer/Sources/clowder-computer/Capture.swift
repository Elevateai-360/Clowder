import AppKit
import ApplicationServices
import ClowderComputerCore
import Foundation
import ImageIO
import ScreenCaptureKit

/// Vision mode on the Mac: a picture of one window, where it is, what is under a point. Same JSON as the Windows
/// helper's `capture`, `rect` and `hit` (src/host/computer.ts). Every rect and point in the JSON is physical pixels:
/// AX and CGWindow points times the screen's backingScaleFactor going out, divided coming in.

/// src/host/macHelper.ts MAC_NO_SCREEN_RECORDING
let noScreenRecordingText = "Clowder needs Screen Recording permission to see this window."

/// macOS' Screen Recording prompt is shown at most once per helper run.
private var screenRecordingAsked = false

// MARK: - Screens and windows

/// Every display: frame in global top-left points (the space AX and CGWindow use) and its backing scale.
func screenInfos() -> [ScreenInfo] {
    NSScreen.screens.compactMap { s in
        guard let n = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
        return ScreenInfo(frame: CGDisplayBounds(CGDirectDisplayID(n.uint32Value)), scale: s.backingScaleFactor)
    }
}

private func boundsOf(_ info: [String: Any]) -> CGRect? {
    guard let d = info[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: d as CFDictionary)
}

/// Where a window is in global points and whether it's on screen (not minimised, not on another Space).
func windowBounds(_ handle: Int) -> (bounds: CGRect, onScreen: Bool)? {
    guard handle > 0, handle <= Int(UInt32.max) else { return nil }
    guard let list = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(handle)) as? [[String: Any]],
          let info = list.first,
          (info[kCGWindowNumber as String] as? NSNumber)?.intValue == handle,
          let b = boundsOf(info)
    else { return nil }
    return (b, (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false)
}

/// The on-screen windows, front to back (needs no Screen Recording: only numbers, owners and bounds are read).
func onScreenWindows() -> [WindowInfo] {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else { return [] }
    return list.compactMap { info in
        guard let num = info[kCGWindowNumber as String] as? NSNumber,
              let pid = info[kCGWindowOwnerPID as String] as? NSNumber,
              let b = boundsOf(info)
        else { return nil }
        let alpha = (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1
        return WindowInfo(id: num.intValue, pid: pid.int32Value, bounds: b, alpha: alpha)
    }
}

private func num(_ v: Any?) -> Double? {
    guard let n = v as? NSNumber, n.doubleValue.isFinite else { return nil }
    return n.doubleValue
}

/// A `{x, y}` from the agent, physical px.
func pixelPoint(_ v: Any?) throws -> CGPoint {
    guard let d = v as? [String: Any], let x = num(d["x"]), let y = num(d["y"]) else {
        throw OpError("That point needs an x and a y. Nothing was done.")
    }
    return CGPoint(x: x, y: y)
}

/// A `{x, y, w, h}` from the agent, physical px; nil when missing or broken.
func pixelRect(_ v: Any?) -> CGRect? {
    guard let d = v as? [String: Any], let x = num(d["x"]), let y = num(d["y"]), let w = num(d["w"]), let h = num(d["h"])
    else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}

/// A rect for the JSON: whole pixels.
func rectJSON(_ r: CGRect) -> [String: Any] {
    ["x": Int(jsRound(Double(r.minX))), "y": Int(jsRound(Double(r.minY))), "w": Int(jsRound(Double(r.width))), "h": Int(jsRound(Double(r.height)))]
}

/// Waits for a completion handler while letting the main run loop (and main queue) run, so a handler that comes
/// back on the main queue can't deadlock.
private final class Outcome<T>: @unchecked Sendable {
    var value: T?
    var error: Error?
    var done = false
}

private func waitFor<T>(_ what: String, seconds: Double = 10, _ start: (@escaping (T?, Error?) -> Void) -> Void) throws -> T {
    let out = Outcome<T>()
    let lock = NSLock()
    start { v, e in
        lock.lock()
        out.value = v
        out.error = e
        out.done = true
        lock.unlock()
    }
    let stop = Date().addingTimeInterval(seconds)
    while true {
        lock.lock()
        let finished = out.done
        lock.unlock()
        if finished { break }
        if Date() >= stop { throw OpError("macOS took too long to \(what). Try again.") }
        _ = CFRunLoopRunInMode(CFRunLoopMode.defaultMode, 0.01, false)
    }
    if let e = out.error { throw OpError("macOS didn't \(what): \(e.localizedDescription)") }
    guard let v = out.value else { throw OpError("macOS didn't \(what).") }
    return v
}

// MARK: - The picture

@available(macOS 14.0, *)
private func grab(handle: Int, pid: pid_t, sheets: Set<Int>, bounds: CGRect, scale: CGFloat) throws -> CGImage {
    let content: SCShareableContent = try waitFor("list the windows") { done in
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { c, e in done(c, e) }
    }
    guard let win = content.windows.first(where: { Int($0.windowID) == handle }) else { throw OpError(closedText) }
    let config = SCStreamConfiguration()
    config.width = max(1, Int(jsRound(Double(bounds.width * scale))))
    config.height = max(1, Int(jsRound(Double(bounds.height * scale))))
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    // the window's own sheets, menus and popups over it belong in the picture; other apps' windows never do
    let kin = !win.isOnScreen ? [] : content.windows.filter { w in
        w.windowID != win.windowID && w.isOnScreen && w.owningApplication?.processID == pid
            && (w.windowLayer > win.windowLayer || sheets.contains(Int(w.windowID)))
            && w.frame.intersects(bounds)
    }
    let filter: SCContentFilter
    if !kin.isEmpty, let display = content.displays.max(by: {
        $0.frame.intersection(bounds).width * $0.frame.intersection(bounds).height
            < $1.frame.intersection(bounds).width * $1.frame.intersection(bounds).height
    }), display.frame.intersects(bounds) {
        // only the listed windows are drawn: the window and its own, cut to the window's frame
        filter = SCContentFilter(display: display, including: [win] + kin)
        config.sourceRect = CGRect(x: bounds.minX - display.frame.minX, y: bounds.minY - display.frame.minY,
                                   width: bounds.width, height: bounds.height)
    } else {
        filter = SCContentFilter(desktopIndependentWindow: win)
    }
    return try waitFor("take the picture") { done in
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { img, e in done(img, e) }
    }
}

/// Fit to width×height on an opaque background, JPEG quality 0.75, base64.
private func jpegBase64(_ img: CGImage, width: Int, height: Int) throws -> String {
    let fail = OpError("macOS couldn't make the picture. Try again.")
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                              bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw fail }
    ctx.interpolationQuality = .high
    ctx.setFillColor(CGColor(gray: 0, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let fitted = ctx.makeImage() else { throw fail }
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data as CFMutableData, "public.jpeg" as CFString, 1, nil) else { throw fail }
    CGImageDestinationAddImage(dest, fitted, [kCGImageDestinationLossyCompressionQuality as String: 0.75] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { throw fail }
    return (data as Data).base64EncodedString()
}

/// The AX sheets attached to a window, by window number.
private func sheetNumbers(_ win: AXUIElement) -> Set<Int> {
    let children = (axAttr(win, kAXChildrenAttribute) as? [AXUIElement]) ?? []
    return Set(children.filter { axString($0, kAXRoleAttribute) == "AXSheet" }.map(windowNumber).filter { $0 > 0 })
}

// MARK: - Ops

extension Server {
    func capture(_ req: [String: Any]) throws -> [String: Any] {
        let handle = intArg(req["handle"]) ?? 0
        let f = try ownedWindow(handle)
        // the window being looked at is the working one: its screen decides how the agent's pixels map back
        target = handle
        guard CGPreflightScreenCaptureAccess() else {
            if !screenRecordingAsked {
                screenRecordingAsked = true
                _ = CGRequestScreenCaptureAccess()
            }
            throw OpError(noScreenRecordingText)
        }
        guard #available(macOS 14.0, *) else { throw OpError("Seeing a window needs macOS 14 (Sonoma) or later.") }
        if axBool(axAttr(f.element, kAXMinimizedAttribute)) {
            _ = bringFront(f)
            pause(ms: 300)
        }
        guard let bounds = windowBounds(handle)?.bounds, bounds.width > 0, bounds.height > 0 else {
            throw OpError("That window has no size on screen.")
        }
        let scale = scaleFor(window: bounds, screens: screenInfos())
        let image = try grab(handle: handle, pid: f.pid, sheets: sheetNumbers(f.element), bounds: bounds, scale: scale)
        let maxSide = max(1, intArg(req["max"]) ?? 1280)
        guard let area = cropArea(region: pixelRect(req["region"]), width: image.width, height: image.height),
              let part = image.cropping(to: area)
        else { throw OpError("That area is outside the window.") }
        let fit = fitSize(width: part.width, height: part.height, max: maxSide)
        let data = try jpegBase64(part, width: fit.width, height: fit.height)
        let px = pointsToPixels(bounds, scale: scale)
        var marks: [[String: Any]] = []
        if req["marks"] as? Bool == true {
            // every numbered control comes back, so each number stays usable; rect null: nothing on screen to box
            for c in walkControls(f) {
                var m: [String: Any] = ["i": c.i, "name": c.name, "type": c.type, "rect": NSNull()]
                if let fr = c.frame, fr.width > 0, fr.height > 0 {
                    m["rect"] = rectJSON(pointsToPixels(fr.offsetBy(dx: -bounds.minX, dy: -bounds.minY), scale: scale))
                }
                marks.append(m)
            }
        }
        return ["data": data, "width": fit.width, "height": fit.height, "rect": rectJSON(px), "marks": marks]
    }

    /// Where the window is (physical px); null when it's closed, minimised or on another Space.
    func windowRect(_ req: [String: Any]) -> [String: Any] {
        let handle = intArg(req["handle"]) ?? 0
        guard let wb = windowBounds(handle), wb.onScreen, wb.bounds.width > 0, wb.bounds.height > 0 else { return ["rect": NSNull()] }
        return ["rect": rectJSON(pointsToPixels(wb.bounds, scale: scaleFor(window: wb.bounds, screens: screenInfos())))]
    }

    /// A point from the agent (physical px) in global points, using the screen it's on.
    func agentPoint(_ v: Any?) throws -> CGPoint {
        let px = try pixelPoint(v)
        let near = target > 0 ? windowBounds(target)?.bounds : nil
        return pixelsToPoints(px, scale: scaleFor(pixel: px, screens: screenInfos(), near: near))
    }

    /// What is at a point: its window (`handle` and `top` are both that window's id), the window it counts as (the working window for its own sheets and menus),
    /// that window's process, whether it's Clowder's, and the control there.
    func hit(_ req: [String: Any]) throws -> [String: Any] {
        let p = try agentPoint(req["at"])
        var out: [String: Any] = ["handle": 0, "top": 0, "root": 0, "pid": 0, "own": false, "name": "", "type": ""]
        var own = false
        if let w = topmostWindow(at: p, in: onScreenWindows()) {
            let targetPid = target > 0 ? (ownerPid(of: target) ?? 0) : 0
            out["handle"] = w.id
            out["top"] = w.id
            out["root"] = hitRoot(under: w, target: target, targetPid: targetPid)
            out["pid"] = Int(w.pid)
            own = isOwn(pid: w.pid)
        }
        var found: AXUIElement?
        if AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &found) == .success,
           let el = found {
            var elPid: pid_t = 0
            if AXUIElementGetPid(el, &elPid) == .success, isOwn(pid: elPid) { own = true }
            let n = fetchNode(el)
            let parentRole = axElement(axAttr(el, kAXParentAttribute)).flatMap { axString($0, kAXRoleAttribute) }
            out["name"] = cut(nameOf(n))
            out["type"] = controlType(role: n.role, parentRole: parentRole)
                ?? (n.role.hasPrefix("AX") ? String(n.role.dropFirst(2)) : n.role)
        }
        out["own"] = own
        return out
    }

    /// The pointer must not act on one of Clowder's windows.
    func aim(_ p: CGPoint) throws {
        if let w = topmostWindow(at: p, in: onScreenWindows()), isOwn(pid: w.pid) {
            throw OpError("That point is on Clowder's own window; agents can't use it. Nothing was done.")
        }
    }
}
