import AppKit
import ApplicationServices
import ClowderComputerCore
import Foundation

/// `serve <clowder-pid>`: one JSON command per line on stdin, one JSON answer per line on stdout.
/// Same protocol and texts as the Windows PowerShell helper in src/host/computer.ts.

let permissionText =
    "Clowder doesn't have Accessibility permission yet; the user has been asked to allow it in System Settings. Nothing was done."

/// An error whose text goes back to the agent as is.
struct OpError: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

func debug(_ s: String) {
    FileHandle.standardError.write(Data("clowder-computer: \(s)\n".utf8))
}

/// One compact JSON object per line. FileHandle writes straight to the fd, so every line is flushed.
func send(_ obj: [String: Any]) {
    var data: Data
    do {
        data = try JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes])
    } catch {
        debug("could not encode an answer: \(error)")
        let id = (obj["id"] as? NSNumber)?.int64Value ?? 0
        data = Data("{\"id\":\(id),\"ok\":false,\"error\":\"The helper couldn't encode its answer.\"}".utf8)
    }
    data.append(0x0A)
    FileHandle.standardOutput.write(data)
}

func intArg(_ v: Any?) -> Int? {
    guard let n = v as? NSNumber else { return nil }
    return n.intValue
}

/// Lets NSWorkspace and NSRunningApplication take in pending changes (launched/quit apps, front app):
/// they only update when the main run loop runs, and this loop is otherwise blocked reading stdin.
func spinRunLoop() {
    _ = CFRunLoopRunInMode(CFRunLoopMode.defaultMode, 0, false)
}

func pause(ms: Int) {
    spinRunLoop()
    Thread.sleep(forTimeInterval: Double(ms) / 1000)
}

let knownOps: Set<String> = [
    "trust", "windows", "alive", "read", "focus", "click", "type", "forget", "apps", "launch",
    "capture", "rect", "hit", "pointer",
]

final class Server {
    let clowderPid: pid_t
    let clowderBundle: String?
    /// numbered controls from the last read, and what each was then
    var cache: [Int: AXUIElement] = [:]
    var seen: [Int: Seen] = [:]
    /// the window the numbered controls belong to, and its app
    var cacheWin = 0
    var cachePid: pid_t = 0
    /// the window the agent last focused or read: keys only ever go to it
    var target = 0

    init(clowderPid: pid_t) {
        self.clowderPid = clowderPid
        self.clowderBundle = NSRunningApplication(processIdentifier: clowderPid)?.bundleIdentifier
        // a hung app must not freeze the helper: every Accessibility call gives up after 3 s
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 3)
    }

    func handle(_ req: [String: Any]) throws -> [String: Any] {
        let op = req["op"] as? String ?? ""
        guard knownOps.contains(op) else { throw OpError("unknown op") }
        spinRunLoop()
        if op == "trust" { return trust(req) }
        // checked on every op, so granting or revoking mid-run applies on the next call
        guard AXIsProcessTrusted() else { throw OpError(permissionText) }
        switch op {
        case "windows": return ["windows": listWindows()]
        case "alive": return alive(req)
        case "read": return try read(req)
        case "focus": return try focus(req)
        case "click": return try click(req)
        case "type": return try typeInto(req)
        case "forget":
            // the user used the computer: old control numbers may point at the wrong thing
            cache = [:]
            seen = [:]
            return [:]
        case "apps": return ["apps": listApps().map { ["name": $0.name, "id": $0.id] }]
        case "launch": return try launch(req)
        case "capture": return try capture(req)
        case "rect": return windowRect(req)
        case "hit": return try hit(req)
        case "pointer": return try pointer(req)
        default: throw OpError("unknown op")
        }
    }

    func trust(_ req: [String: Any]) -> [String: Any] {
        let prompt = req["prompt"] as? Bool ?? false
        let input = req["input"] as? Bool ?? false
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        let accessibility = AXIsProcessTrustedWithOptions([key: prompt] as CFDictionary)
        // Input Monitoring is only asked for when Clowder says the watcher needs it
        if prompt && input { _ = CGRequestListenEventAccess() }
        return [
            "accessibility": accessibility, "inputMonitoring": CGPreflightListenEventAccess(),
            "screenRecording": CGPreflightScreenCaptureAccess(),
        ]
    }

    /// Clowder itself (the pid passed in or any process with its bundle id) and this helper.
    func isOwn(pid: pid_t) -> Bool {
        if pid == clowderPid || pid == getpid() { return true }
        guard let bundle = clowderBundle else { return false }
        return NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == bundle
    }

    func isOwn(_ app: NSRunningApplication) -> Bool {
        if app.processIdentifier == clowderPid || app.processIdentifier == getpid() { return true }
        return clowderBundle != nil && app.bundleIdentifier == clowderBundle
    }

    func guardOwn(pid: pid_t) throws {
        if isOwn(pid: pid) { throw OpError("That's Clowder's own window; agents can't use it.") }
    }

    func guardForeground() throws {
        if let pid = frontPid(), isOwn(pid: pid) {
            throw OpError("Clowder is in front. Focus the window you want first (computer_focus).")
        }
    }
}

func runServe(clowderPid: pid_t) -> Never {
    let server = Server(clowderPid: clowderPid)
    while let line = readLine(strippingNewline: true) {
        if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
        var id: Any = 0
        do {
            guard let obj = try? JSONSerialization.jsonObject(with: Data(line.utf8)),
                  let req = obj as? [String: Any]
            else { throw OpError("The request wasn't valid JSON.") }
            id = req["id"] ?? 0
            var out = try server.handle(req)
            out["id"] = id
            out["ok"] = true
            send(out)
        } catch let e as OpError {
            send(["id": id, "ok": false, "error": e.message])
        } catch {
            send(["id": id, "ok": false, "error": "\(error)"])
        }
    }
    exit(0)
}
