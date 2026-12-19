import Foundation

/// One input event the raw watcher saw in another app.
public enum InputKind: Equatable {
    case keyDown(isEsc: Bool, isRepeat: Bool)
    case keyUp(isEsc: Bool)
    case click
    case move
}

/// Which line the watcher prints for an input, with the Windows watcher's rules (src/host/takeover.ts,
/// `ClowderWatch.Read` and `Poll`): `u` input carrying our marker, `k` a real key outside Clowder, `e` Esc went
/// down (once per press), `c` / `m` a real click / move outside Clowder; poll: `m` pointer moved, `i` other input;
/// raw mode's poll: `p` / `i` for input no real event explained.
public struct WatchLines {
    /// one line per kind per this many seconds (the Windows watcher's RATE_MS = 100); `e` isn't limited
    public static let rate: TimeInterval = 0.1

    private let now: () -> TimeInterval
    private var last: [Character: TimeInterval] = [:]
    private var escDown = false
    /// a real (unmarked) event arrived since raw mode's last poll
    private var sawReal = false

    public init(now: @escaping () -> TimeInterval) {
        self.now = now
    }

    private mutating func due(_ kind: Character) -> Bool {
        let t = now()
        if let l = last[kind], t - l < WatchLines.rate { return false }
        last[kind] = t
        return true
    }

    /// The first line for a raw event (see `rawLines`; only a real Esc down outside Clowder has two).
    public mutating func raw(_ k: InputKind, marked: Bool, clowderFront: Bool, pointerOverClowder: Bool) -> String? {
        rawLines(k, marked: marked, clowderFront: clowderFront, pointerOverClowder: pointerOverClowder).first
    }

    /// Every line for a raw event, in order. Like Windows, a real Esc down outside Clowder is both `e` and `k`.
    public mutating func rawLines(_ k: InputKind, marked: Bool, clowderFront: Bool, pointerOverClowder: Bool) -> [String] {
        if marked {
            // the helper's own input: only presses and clicks aimed outside Clowder, never Esc
            switch k {
            case .keyDown: return !clowderFront && due("u") ? ["u"] : []
            case .click: return !pointerOverClowder && due("u") ? ["u"] : []
            case .keyUp, .move: return []
            }
        }
        sawReal = true
        switch k {
        case let .keyDown(isEsc, _):
            // repeats still count as keys, as on Windows; only Esc ignores them
            var out: [String] = []
            if isEsc && !escDown {
                escDown = true
                out.append("e")
            }
            if !clowderFront && due("k") { out.append("k") }
            return out
        case let .keyUp(isEsc):
            if isEsc { escDown = false }
            return []
        case .click:
            return !pointerOverClowder && due("c") ? ["c"] : []
        case .move:
            return !pointerOverClowder && due("m") ? ["m"] : []
        }
    }

    /// Poll mode, called when the idle time was reset since the last check: `pointerMoved` it was the pointer,
    /// `idleReset` it was other input. Like Windows, a move wins, and input aimed at Clowder says nothing.
    public mutating func poll(pointerMoved: Bool, idleReset: Bool, pointerOverClowder: Bool = false, clowderFront: Bool = false) -> String? {
        sawReal = false
        if pointerMoved { return pointerOverClowder ? nil : "m" }
        if idleReset { return clowderFront ? nil : "i" }
        return nil
    }

    /// Raw mode's own poll: input no real event explained (the helper's own, or anything the monitor missed)
    /// is `p` for the pointer and `i` for the rest.
    public mutating func rawPoll(pointerMoved: Bool, idleReset: Bool, pointerOverClowder: Bool = false, clowderFront: Bool = false) -> String? {
        let seen = sawReal
        sawReal = false
        if seen { return nil }
        if pointerMoved { return pointerOverClowder ? nil : "p" }
        if idleReset { return clowderFront ? nil : "i" }
        return nil
    }
}
