import AppKit
import ApplicationServices
import ClowderComputerCore
import Foundation

/// The window number (CGWindowID) behind an Accessibility window. Private, but the standard way
/// window managers (AltTab, Rectangle, Hammerspoon) match the two.
@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ identifier: UnsafeMutablePointer<CGWindowID>) -> AXError

// MARK: - Accessibility helpers

/// nil for missing attributes, errors, NSNull and AXValue error placeholders
func clean(_ v: AnyObject?) -> AnyObject? {
    guard let v = v, !(v is NSNull) else { return nil }
    if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { return nil }
    return v
}

func axAttr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success else { return nil }
    return clean(v)
}

func axString(_ el: AXUIElement, _ name: String) -> String? {
    axAttr(el, name) as? String
}

func axBool(_ v: AnyObject?) -> Bool {
    (v as? NSNumber)?.boolValue ?? false
}

func axElement(_ v: AnyObject?) -> AXUIElement? {
    guard let v = v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
}

func axSize(_ v: AnyObject?) -> CGSize? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    guard AXValueGetType(v as! AXValue) == .cgSize, AXValueGetValue(v as! AXValue, .cgSize, &s) else { return nil }
    return s
}

func axPoint(_ v: AnyObject?) -> CGPoint? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    guard AXValueGetType(v as! AXValue) == .cgPoint, AXValueGetValue(v as! AXValue, .cgPoint, &p) else { return nil }
    return p
}

func axSet(_ el: AXUIElement, _ name: String, _ value: Bool) -> Bool {
    let v: CFBoolean = value ? kCFBooleanTrue : kCFBooleanFalse
    return AXUIElementSetAttributeValue(el, name as CFString, v) == .success
}

func windowNumber(_ win: AXUIElement) -> Int {
    var wid: CGWindowID = 0
    guard _AXUIElementGetWindow(win, &wid) == .success else { return 0 }
    return Int(wid)
}

func appElement(_ pid: pid_t) -> AXUIElement {
    let el = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(el, 3)
    return el
}

func axWindows(_ pid: pid_t) -> [AXUIElement] {
    (axAttr(appElement(pid), kAXWindowsAttribute) as? [AXUIElement]) ?? []
}

// MARK: - Windows

/// An app's window found by its number.
struct Found {
    let pid: pid_t
    let element: AXUIElement
    let handle: Int
    var title: String { axString(element, kAXTitleAttribute) ?? "" }
}

func regularApps() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isTerminated }
}

/// The owner of a window number from the window server (pid and number need no Screen Recording permission).
func ownerPid(of handle: Int) -> pid_t? {
    // handles come from the agent: anything that isn't a window number is no window (never trap)
    guard handle > 0, handle <= Int(UInt32.max) else { return nil }
    guard let list = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(handle)) as? [[String: Any]],
          let info = list.first,
          (info[kCGWindowNumber as String] as? NSNumber)?.intValue == handle,
          let pid = info[kCGWindowOwnerPID as String] as? NSNumber
    else { return nil }
    return pid_t(pid.int32Value)
}

func find(_ handle: Int, in pid: pid_t) -> Found? {
    for w in axWindows(pid) where windowNumber(w) == handle {
        return Found(pid: pid, element: w, handle: handle)
    }
    return nil
}

/// The window with this number among the regular apps' AXWindows; nil when it's gone.
func lookup(_ handle: Int) -> Found? {
    guard handle > 0, handle <= Int(UInt32.max) else { return nil }
    let apps = regularApps()
    if let pid = ownerPid(of: handle), apps.contains(where: { $0.processIdentifier == pid }) {
        if let f = find(handle, in: pid) { return f }
    }
    for app in apps {
        if let f = find(handle, in: app.processIdentifier) { return f }
    }
    return nil
}

let closedText = "That window is closed. List the windows again (computer_windows)."

func titleOf(_ handle: Int) -> String {
    let t = lookup(handle)?.title ?? ""
    return t.isEmpty ? "that window" : t
}

/// The app in front, live from Accessibility (NSWorkspace's copy only updates with the run loop).
func frontPid() -> pid_t? {
    if let app = axElement(axAttr(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute)) {
        var pid: pid_t = 0
        if AXUIElementGetPid(app, &pid) == .success, pid > 0 { return pid }
    }
    spinRunLoop()
    return NSWorkspace.shared.frontmostApplication?.processIdentifier
}

/// That window is the focused window of the frontmost app.
func isFront(_ f: Found) -> Bool {
    guard frontPid() == f.pid else { return false }
    guard let win = axElement(axAttr(appElement(f.pid), kAXFocusedWindowAttribute)) else { return false }
    return windowNumber(win) == f.handle
}

/// Unminimise, activate the app, raise the window and make it main, then check it really is in front.
func bringFront(_ f: Found) -> Bool {
    if axBool(axAttr(f.element, kAXMinimizedAttribute)) {
        _ = axSet(f.element, kAXMinimizedAttribute, false)
    }
    if isFront(f) { return true }
    _ = axSet(appElement(f.pid), kAXFrontmostAttribute, true)
    if let app = NSRunningApplication(processIdentifier: f.pid) {
        _ = app.activate(options: [.activateIgnoringOtherApps])
    }
    _ = AXUIElementPerformAction(f.element, kAXRaiseAction as CFString)
    _ = axSet(f.element, kAXMainAttribute, true)
    for _ in 0..<8 {
        if isFront(f) { return true }
        pause(ms: 50)
    }
    return isFront(f)
}

// MARK: - What a control is

/// The attributes one control needs, fetched in one round trip.
struct Node {
    var role = ""
    var title: String?
    var desc: String?
    var value: AnyObject?
    var hidden = false
    var size: CGSize?
    var position: CGPoint?
    var children: [AXUIElement] = []
    /// the app stopped answering (messaging timeout)
    var stalled = false
}

private let nodeAttributes = [
    kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
    "AXHidden", kAXSizeAttribute, kAXChildrenAttribute, kAXPositionAttribute,
] as CFArray

func fetchNode(_ el: AXUIElement) -> Node {
    var n = Node()
    var values: CFArray?
    let err = AXUIElementCopyMultipleAttributeValues(el, nodeAttributes, AXCopyMultipleAttributeOptions(rawValue: 0), &values)
    if err == .cannotComplete { n.stalled = true }
    guard err == .success, let list = values as? [AnyObject], list.count == 8 else { return n }
    n.role = clean(list[0]) as? String ?? ""
    n.title = clean(list[1]) as? String
    n.desc = clean(list[2]) as? String
    n.value = clean(list[3])
    n.hidden = axBool(clean(list[4]))
    n.size = axSize(clean(list[5]))
    n.children = (clean(list[6]) as? [AXUIElement]) ?? []
    n.position = axPoint(clean(list[7]))
    return n
}

/// Screen frame from position and size; nil when either is missing.
func frameOf(_ n: Node) -> CGRect? {
    guard let p = n.position, let s = n.size else { return nil }
    return CGRect(origin: p, size: s)
}

/// The name the agent sees: a text's own text, else the title, else the description.
func nameOf(_ n: Node) -> String {
    if n.role == "AXStaticText", let s = n.value as? String, !s.isEmpty { return s }
    if let t = n.title, !t.isEmpty { return t }
    if let d = n.desc, !d.isEmpty { return d }
    return ""
}

/// The value the agent sees: text in fields and combo boxes, the number on a slider.
func valueOf(_ n: Node) -> String {
    if n.role == "AXStaticText" { return "" }
    if let s = n.value as? String { return s }
    if n.role == "AXSlider", let num = n.value as? NSNumber { return num.stringValue }
    return ""
}

func isZero(_ s: CGSize?) -> Bool {
    guard let s = s else { return true }
    return s.width <= 0 || s.height <= 0
}

/// What the control is now, for the re-check: nil when it's gone (no answer, no parent, no area).
func seenNow(_ el: AXUIElement) -> Seen? {
    let n = fetchNode(el)
    guard !n.role.isEmpty, !n.hidden, !isZero(n.size) else { return nil }
    guard let parent = axElement(axAttr(el, kAXParentAttribute)) else { return nil }
    let parentRole = axString(parent, kAXRoleAttribute)
    let type = controlType(role: n.role, parentRole: parentRole) ?? n.role
    return Seen(type: type, name: nameOf(n))
}

/// One numbered control from a walk; `frame` in global points, nil when it has no position.
struct Walked {
    let i: Int
    let type: String
    let name: String
    let value: String
    let frame: CGRect?
}

// MARK: - Ops

extension Server {
    func listWindows() -> [[String: Any]] {
        var out: [[String: Any]] = []
        for app in regularApps() where !isOwn(app) {
            let name = app.localizedName ?? app.bundleIdentifier ?? ""
            for w in axWindows(app.processIdentifier) {
                guard let title = axString(w, kAXTitleAttribute), !title.isEmpty else { continue }
                let handle = windowNumber(w)
                guard handle > 0 else { continue }
                let shown = axBool(axAttr(w, kAXMinimizedAttribute)) ? "\(title) (minimised)" : title
                out.append(["handle": handle, "title": shown, "app": name])
            }
        }
        return out
    }

    func alive(_ req: [String: Any]) -> [String: Any] {
        let handle = intArg(req["handle"]) ?? 0
        let f = lookup(handle)
        let t = f?.title ?? ""
        return ["open": f != nil, "title": t.isEmpty ? "that window" : t, "screenRecording": CGPreflightScreenCaptureAccess()]
    }

    /// The window by handle, refused when it's Clowder's own.
    func ownedWindow(_ handle: Int) throws -> Found {
        if let pid = ownerPid(of: handle) { try guardOwn(pid: pid) }
        guard let f = lookup(handle) else { throw OpError(closedText) }
        try guardOwn(pid: f.pid)
        return f
    }

    func read(_ req: [String: Any]) throws -> [String: Any] {
        let handle = intArg(req["handle"]) ?? 0
        let f = try ownedWindow(handle)
        let items = walkControls(f).map { ["i": $0.i, "type": $0.type, "name": $0.name, "value": $0.value] as [String: Any] }
        return ["title": f.title, "items": items]
    }

    /// The window's controls, numbered: computer_read lists them and a capture with boxes draws them, from the same
    /// walk, so control [N] and box N are the same control. Refills the cache computer_click and computer_type use.
    func walkControls(_ f: Found) -> [Walked] {
        cache = [:]
        seen = [:]
        cacheWin = f.handle
        cachePid = f.pid
        target = f.handle
        var items: [Walked] = []
        var budget = WalkBudget()
        var i = 0
        // depth first, in document order, like UI Automation's Descendants
        let win = fetchNode(f.element)
        // controls outside the window's frame (scrolled away) are skipped, like Windows' IsOffscreen
        let winFrame = frameOf(win).flatMap { isZero($0.size) ? nil : $0 }
        var stack: [(AXUIElement, String)] = win.children.reversed().map { ($0, "AXWindow") }
        walk: while let next = stack.popLast() {
            let (el, parentRole) = next
            guard budget.visit() else { break }
            let n = fetchNode(el)
            if n.stalled {
                debug("read: the app stopped answering; the list is cut short")
                break
            }
            if n.hidden { continue }
            // a control with an area that lies outside the window: skip it and everything in it
            if let w = winFrame, !isZero(n.size), let r = frameOf(n), !isOnScreen(control: r, window: w) { continue }
            if !isZero(n.size), let type = controlType(role: n.role, parentRole: parentRole) {
                let name = nameOf(n)
                if !(type == "Text" && name.isEmpty) {
                    guard budget.keep() else { break walk }
                    i += 1
                    cache[i] = el
                    seen[i] = Seen(type: type, name: name)
                    items.append(Walked(i: i, type: type, name: cut(name), value: cut(valueOf(n)), frame: frameOf(n)))
                }
            }
            for c in n.children.reversed() { stack.append((c, n.role)) }
        }
        return items
    }

    func focus(_ req: [String: Any]) throws -> [String: Any] {
        let handle = intArg(req["handle"]) ?? 0
        let f = try ownedWindow(handle)
        target = handle
        if !bringFront(f) {
            throw OpError("macOS didn't let Clowder bring '\(titleOf(handle))' to the front. Ask the user to click on that window once, then try again. Clicking controls still works without it.")
        }
        return ["title": titleOf(handle)]
    }
}

// MARK: - Apps

/// Filled in by openApplication's completion handler, read after the semaphore.
final class LaunchOutcome: @unchecked Sendable {
    var error: Error?
}

struct App {
    let name: String
    let id: String
    let url: URL
}

/// .app bundles one level deep in the Applications folders, by display name, one per bundle id.
func listApps() -> [App] {
    var out: [App] = []
    var ids = Set<String>()
    let fm = FileManager.default
    for folder in appFolders {
        guard let entries = try? fm.contentsOfDirectory(atPath: folder) else { continue }
        for entry in entries.sorted() {
            let path = (folder as NSString).appendingPathComponent(entry)
            guard isLaunchableApp(path: path), let id = Bundle(path: path)?.bundleIdentifier, !ids.contains(id) else { continue }
            ids.insert(id)
            var name = fm.displayName(atPath: path)
            if name.hasSuffix(".app") { name = String(name.dropLast(4)) }
            out.append(App(name: name, id: id, url: URL(fileURLWithPath: path)))
        }
    }
    return out.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
}

extension Server {
    func launch(_ req: [String: Any]) throws -> [String: Any] {
        let id = req["app"] as? String ?? ""
        // an id from 'apps' only, opened with no documents and no arguments
        guard let app = listApps().first(where: { $0.id == id }) else {
            throw OpError("That app isn't in the Applications folder. Nothing was opened.")
        }
        let config = NSWorkspace.OpenConfiguration()
        config.arguments = []
        let done = DispatchSemaphore(value: 0)
        let outcome = LaunchOutcome()
        NSWorkspace.shared.openApplication(at: app.url, configuration: config) { _, error in
            outcome.error = error
            done.signal()
        }
        if done.wait(timeout: .now() + 10) == .timedOut {
            debug("launch: no answer from macOS after 10 s for \(id)")
        } else if let e = outcome.error {
            throw OpError("macOS didn't open \(app.name): \(e.localizedDescription)")
        }
        return [:]
    }
}
