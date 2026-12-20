import AppKit
import ApplicationServices
import ClowderComputerCore
import Foundation

/// Put in the source user-data field of every event this helper posts ("CLOW"), so the watcher
/// can tell the agent's input apart from the user's.
let eventMarker: Int64 = 0x434C4F57

private let eventSource = CGEventSource(stateID: .hidSystemState)

private func post(_ e: CGEvent) {
    e.setIntegerValueField(.eventSourceUserData, value: eventMarker)
    e.post(tap: .cghidEventTap)
}

private let noEvents = "macOS didn't let Clowder create input events, so nothing was sent."

/// A key code with modifier flags, down then up.
func sendKey(code: UInt16, flags: UInt64) throws {
    guard let down = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: false)
    else { throw OpError(noEvents) }
    down.flags = CGEventFlags(rawValue: flags)
    up.flags = CGEventFlags(rawValue: flags)
    post(down)
    post(up)
}

/// Keyboard events carrying Unicode text (at most 20 UTF-16 units, see typingEvents), so any character types as itself.
func sendText(_ s: String) throws {
    let units = Array(s.utf16)
    guard let down = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: true),
          let up = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: false)
    else { throw OpError(noEvents) }
    for e in [down, up] {
        e.flags = []
        units.withUnsafeBufferPointer { e.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
    }
    post(down)
    post(up)
}

private func mouseEvent(_ kind: CGEventType, at p: CGPoint, button: CGMouseButton) throws -> CGEvent {
    guard let e = CGEvent(mouseEventSource: eventSource, mouseType: kind, mouseCursorPosition: p, mouseButton: button)
    else { throw OpError(noEvents) }
    return e
}

/// Moves the pointer there (global top-left points), marked.
func moveTo(_ p: CGPoint) throws {
    try post(mouseEvent(.mouseMoved, at: p, button: .left))
}

/// `count` clicks (1-3) of a button at a point in global top-left screen coordinates (the ones AXPosition uses); each press carries its click number so apps see a double or triple click.
func clickAt(_ p: CGPoint, button: String, count: Int) throws {
    let kinds: (CGEventType, CGEventType, CGMouseButton)
    switch button {
    case "left": kinds = (.leftMouseDown, .leftMouseUp, .left)
    case "right": kinds = (.rightMouseDown, .rightMouseUp, .right)
    case "middle": kinds = (.otherMouseDown, .otherMouseUp, .center)
    default: throw OpError("Unknown mouse button '\(button)'.")
    }
    let n = max(1, min(3, count))
    var events: [CGEvent] = []
    for k in 1...n {
        for kind in [kinds.0, kinds.1] {
            let e = try mouseEvent(kind, at: p, button: kinds.2)
            e.setIntegerValueField(.mouseEventClickState, value: Int64(k))
            events.append(e)
        }
    }
    try moveTo(p)
    for (i, e) in events.enumerated() {
        if i > 0 && i % 2 == 0 { Thread.sleep(forTimeInterval: 0.04) }
        post(e)
    }
}

/// Left button down at the first point, dragged through the rest 8 ms apart, up at the last (also when a step fails).
func dragAlong(_ path: [CGPoint]) throws {
    guard let first = path.first, let last = path.last else { return }
    let up = try mouseEvent(.leftMouseUp, at: last, button: .left)
    try moveTo(first)
    try post(mouseEvent(.leftMouseDown, at: first, button: .left))
    defer { post(up) }
    for p in path.dropFirst() {
        Thread.sleep(forTimeInterval: 0.008)
        try post(mouseEvent(.leftMouseDragged, at: p, button: .left))
    }
}

/// Scroll at a point in notches (lines): dy > 0 down, dx > 0 right.
func scrollAt(_ p: CGPoint, dx: Int, dy: Int) throws {
    try moveTo(p)
    let w = scrollWheels(dx: dx, dy: dy)
    if w.vertical == 0 && w.horizontal == 0 { return }
    guard let e = CGEvent(scrollWheelEvent2Source: eventSource, units: .line, wheelCount: 2, wheel1: w.vertical, wheel2: w.horizontal, wheel3: 0)
    else { throw OpError(noEvents) }
    e.location = p
    post(e)
}

func hasAction(_ el: AXUIElement, _ action: String) -> Bool {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String] else { return false }
    return list.contains(action)
}

func isSettable(_ el: AXUIElement, _ name: String) -> Bool {
    var settable: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(el, name as CFString, &settable) == .success && settable.boolValue
}

func shownIndex(_ v: Any?) -> String {
    guard let v = v else { return "" }
    if let n = v as? NSNumber { return n.stringValue }
    return "\(v)"
}

extension Server {
    /// Mouse input at points the agent gives in physical px, every event marked as the agent's.
    func pointer(_ req: [String: Any]) throws -> [String: Any] {
        switch req["kind"] as? String ?? "" {
        case "click":
            let p = try agentPoint(req["at"])
            try aim(p)
            try clickAt(p, button: req["button"] as? String ?? "left", count: intArg(req["count"]) ?? 1)
        case "move":
            try moveTo(agentPoint(req["at"]))
        case "drag":
            let raw = req["path"] as? [Any] ?? []
            if raw.count < 2 { throw OpError("A drag needs at least two points. Nothing was done.") }
            let path = try raw.map { try agentPoint($0) }
            for p in path { try aim(p) }
            try dragAlong(path)
        case "scroll":
            let p = try agentPoint(req["at"])
            try aim(p)
            try scrollAt(p, dx: intArg(req["dx"]) ?? 0, dy: intArg(req["dy"]) ?? 0)
        default:
            throw OpError("unknown pointer action")
        }
        return [:]
    }

    func click(_ req: [String: Any]) throws -> [String: Any] {
        let index = intArg(req["index"]) ?? 0
        guard let el = cache[index] else {
            throw OpError("There's no control [\(shownIndex(req["index"]))]. Read the window again to get fresh numbers.")
        }
        try guardOwn(pid: cachePid)
        let now = seenNow(el)
        if let err = recheck(index: index, was: seen[index], now: now, did: "clicked") { throw OpError(err) }
        let what = now.map { "\($0.type) \"\($0.name)\"" } ?? ""

        var done = false
        if hasAction(el, kAXPressAction) {
            let r = AXUIElementPerformAction(el, kAXPressAction as CFString)
            // a press that opens a modal dialog can time out although it happened: never press twice
            done = r == .success || r == .cannotComplete
        }
        if !done && isSettable(el, kAXSelectedAttribute) {
            done = axSet(el, kAXSelectedAttribute, true)
        }
        if !done {
            try mouseClick(el, index: index)
        }
        pause(ms: 250)
        return ["what": what]
    }

    /// Last resort: a marked mouse click at the control's centre, only when that point is in the control's app.
    private func mouseClick(_ el: AXUIElement, index: Int) throws {
        guard let f = lookup(cacheWin) else { throw OpError(closedText) }
        try guardOwn(pid: f.pid)
        _ = bringFront(f)
        guard let pos = axPoint(axAttr(el, kAXPositionAttribute)), let size = axSize(axAttr(el, kAXSizeAttribute)),
              size.width > 0, size.height > 0
        else {
            throw OpError("Control [\(index)] is gone since the last read: the window changed. Nothing was clicked. Read the window again (computer_read) and pick from the new list.")
        }
        let centre = CGPoint(x: pos.x + size.width / 2, y: pos.y + size.height / 2)
        try guardForeground()
        var hit: AXUIElement?
        var hitPid: pid_t = 0
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(centre.x), Float(centre.y), &hit) == .success,
              let h = hit, AXUIElementGetPid(h, &hitPid) == .success, hitPid == f.pid
        else {
            throw OpError("Another window is covering that control, so nothing was clicked. Bring its window to the front (computer_focus) and try again.")
        }
        try clickAt(centre, button: "left", count: 1)
    }

    func typeInto(_ req: [String: Any]) throws -> [String: Any] {
        let text = req["text"] as? String ?? ""
        var press: KeyPress?
        if let key = req["key"] as? [String: Any] {
            let mods = key["mods"] as? [String] ?? []
            let name = key["key"] as? String ?? ""
            do {
                press = try keyPress(mods: mods, key: name)
            } catch KeyError.unknown(let bad) {
                throw OpError("Unknown key \"\(bad)\". Nothing was typed.")
            }
        }
        if text.isEmpty && press == nil { throw OpError("Nothing to type.") }

        var control: AXUIElement?
        if let index = intArg(req["index"]), index != 0 {
            guard let el = cache[index] else {
                throw OpError("There's no control [\(shownIndex(req["index"]))]. Read the window again.")
            }
            if let err = recheck(index: index, was: seen[index], now: seenNow(el), did: "typed") { throw OpError(err) }
            control = el
            target = cacheWin
        }
        if target == 0 {
            throw OpError("Pick the window first: read it (computer_read) or focus it (computer_focus). Nothing was typed.")
        }
        let f = try ownedWindow(target)
        // keys go to whatever window is in front, so make sure that's the agent's window
        if !bringFront(f) {
            throw OpError("'\(titleOf(target))' isn't in front and macOS didn't let Clowder bring it forward, so nothing was typed. Ask the user to click on that window once, or use computer_click instead.")
        }
        if let el = control {
            _ = axSet(el, kAXFocusedAttribute, true)
            pause(ms: 120)
        }
        try guardForeground()
        if !isFront(f) { throw OpError("Another window came to the front, so nothing was typed. Try again.") }

        var first = true
        for piece in typingEvents(text) {
            if !first {
                pause(ms: 8)
                // check again between pieces: the user may have switched windows mid-way
                if !isFront(f) {
                    throw OpError("Another window came to the front, so typing stopped partway. Read the window (computer_read) to see what was typed.")
                }
            }
            first = false
            switch piece {
            case .text(let s): try sendText(s)
            case .returnKey: try sendKey(code: 36, flags: 0)
            }
        }
        if let p = press {
            if !first {
                pause(ms: 8)
                if !isFront(f) { throw OpError("Another window came to the front, so typing stopped partway. Read the window (computer_read) to see what was typed.") }
            }
            try sendKey(code: p.code, flags: p.flags)
        }
        return ["into": titleOf(target)]
    }
}
