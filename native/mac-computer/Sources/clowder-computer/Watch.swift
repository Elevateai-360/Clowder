import AppKit
import ApplicationServices
import ClowderComputerCore
import Foundation

/// `watch <clowder-pid> raw|poll`: the takeover watcher. Prints the same lines as the Windows watcher in
/// src/host/takeover.ts (`ready raw` / `ready poll`, `fallback`, `k` `c` `m` `e` `u` `p` `i`), one per line.
/// Lines go to stdout only; anything else goes to stderr.

/// One line, written straight to the fd so it's flushed. A failed write means Clowder went away.
func emitLine(_ s: String) {
    let bytes = Array((s + "\n").utf8)
    let n = bytes.withUnsafeBufferPointer { write(1, $0.baseAddress, $0.count) }
    if n != bytes.count { exit(0) }
}

final class Watcher {
    let clowderPid: pid_t
    let clowderBundle: String?
    var lines = WatchLines(now: { ProcessInfo.processInfo.systemUptime })
    var raw = false
    /// raw input was asked for but Accessibility wasn't granted: once it is, exit so Clowder starts a raw watcher
    var waitingForTrust = false
    var monitor: Any?
    /// when the last input happened (system uptime), and where the pointer was at the last check
    var lastInputAt: TimeInterval = 0
    var lastPos = CGPoint(x: CGFloat.nan, y: CGFloat.nan)
    /// pointer-over-Clowder is asked on every mouse event: keep the answer for a moment
    var overAt: TimeInterval = -1
    var overCached = false

    init(clowderPid: pid_t) {
        self.clowderPid = clowderPid
        self.clowderBundle = NSRunningApplication(processIdentifier: clowderPid)?.bundleIdentifier
    }

    func isClowder(_ pid: pid_t) -> Bool {
        if pid == clowderPid { return true }
        guard let b = clowderBundle else { return false }
        return NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == b
    }

    /// keys go to the app in front
    func frontIsOurs() -> Bool {
        guard let app = NSWorkspace.shared.frontmostApplication else { return false }
        return isClowder(app.processIdentifier)
    }

    /// the pointer, in global display coordinates (top-left origin, like window bounds)
    func pointer() -> CGPoint {
        CGEvent(source: nil)?.location ?? .zero
    }

    /// mouse input goes to the window under the pointer: the topmost normal window there.
    /// Owner pid and bounds need no Screen Recording permission.
    func pointerIsOurs(at p: CGPoint) -> Bool {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return false
        }
        for w in list {
            guard (w[kCGWindowLayer as String] as? Int) == 0,
                  let bd = w[kCGWindowBounds as String] as? NSDictionary,
                  let r = CGRect(dictionaryRepresentation: bd as CFDictionary),
                  r.contains(p) else { continue }
            guard let owner = w[kCGWindowOwnerPID as String] as? Int else { return false }
            return isClowder(pid_t(owner))
        }
        return false
    }

    func pointerIsOursCached() -> Bool {
        let t = ProcessInfo.processInfo.systemUptime
        if t - overAt < 0.05 { return overCached }
        overCached = pointerIsOurs(at: pointer())
        overAt = t
        return overCached
    }

    /// when the last input of any kind happened, as system uptime
    func inputAt() -> TimeInterval {
        let any = CGEventType(rawValue: ~0)! // kCGAnyInputEventType
        let secs = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
        return ProcessInfo.processInfo.systemUptime - secs
    }

    func start(wantRaw: Bool) {
        if wantRaw {
            waitingForTrust = !AXIsProcessTrusted()
            raw = startMonitor()
            if !raw { emitLine("fallback") }
        }
        lastInputAt = inputAt()
        lastPos = pointer()
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.poll() }
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.checkParent() }
        emitLine(raw ? "ready raw" : "ready poll")
    }

    /// Without Accessibility a global key monitor silently gets nothing, so that's a fallback too.
    func startMonitor() -> Bool {
        guard AXIsProcessTrusted() else {
            debug("watch: no Accessibility permission, watching with the poll")
            return false
        }
        let mask: NSEvent.EventTypeMask = [
            .keyDown, .keyUp, .flagsChanged,
            .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .scrollWheel,
            .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
        ]
        monitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] e in self?.handle(e) }
        if monitor == nil { debug("watch: couldn't start the event monitor") }
        return monitor != nil
    }

    func handle(_ e: NSEvent) {
        let kind: InputKind
        switch e.type {
        case .keyDown: kind = .keyDown(isEsc: e.keyCode == 53, isRepeat: e.isARepeat)
        case .keyUp: kind = .keyUp(isEsc: e.keyCode == 53)
        // a modifier going down or up: a key press as far as "the user is typing" goes (Windows counts it too)
        case .flagsChanged: kind = .keyDown(isEsc: false, isRepeat: false)
        case .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .scrollWheel:
            kind = .click
        default: kind = .move
        }
        let marked = e.cgEvent?.getIntegerValueField(.eventSourceUserData) == eventMarker
        let isKey: Bool
        switch kind {
        case .keyDown, .keyUp: isKey = true
        default: isKey = false
        }
        let front = isKey ? frontIsOurs() : false
        let over = isKey ? false : pointerIsOursCached()
        for l in lines.rawLines(kind, marked: marked, clowderFront: front, pointerOverClowder: over) { emitLine(l) }
    }

    /// Every 100 ms, as on Windows: only when the idle time was reset since the last check.
    func poll() {
        let at = inputAt()
        guard at > lastInputAt + 0.01 else { return }
        lastInputAt = at
        let p = pointer()
        let moved = p != lastPos
        lastPos = p
        let over = moved ? pointerIsOurs(at: p) : false
        let front = moved ? false : frontIsOurs()
        let line = raw
            ? lines.rawPoll(pointerMoved: moved, idleReset: !moved, pointerOverClowder: over, clowderFront: front)
            : lines.poll(pointerMoved: moved, idleReset: !moved, pointerOverClowder: over, clowderFront: front)
        if let l = line { emitLine(l) }
    }

    func checkParent() {
        if kill(clowderPid, 0) != 0 && errno == ESRCH { exit(0) }
        // Accessibility was just granted: a clean exit after `fallback` makes Clowder start a raw watcher
        if waitingForTrust && AXIsProcessTrusted() {
            debug("watch: Accessibility granted, ending so Clowder restarts the watcher in raw mode")
            exit(0)
        }
    }
}

func runWatch(clowderPid: pid_t, wantRaw: Bool) -> Never {
    signal(SIGPIPE, SIG_IGN)
    // stdin closing means Clowder is done with us
    Thread.detachNewThread {
        while !FileHandle.standardInput.availableData.isEmpty {}
        exit(0)
    }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory) // no Dock icon
    let w = Watcher(clowderPid: clowderPid)
    w.start(wantRaw: wantRaw)
    // the timers and the monitor only hold it weakly
    withExtendedLifetime(w) { app.run() }
    exit(0)
}
