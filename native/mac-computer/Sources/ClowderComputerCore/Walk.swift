import Foundation

/// Limits for one walk of an app's Accessibility tree.
public struct WalkBudget {
    private let maxControls: Int
    private let maxNodes: Int
    private let stopAt: TimeInterval
    private let now: () -> TimeInterval
    private var nodes = 0
    private var kept = 0

    public init(maxControls: Int = 220, maxNodes: Int = 5000, deadline: TimeInterval = 20,
                now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.maxControls = maxControls
        self.maxNodes = maxNodes
        self.now = now
        self.stopAt = now() + deadline
    }

    /// Call for every node looked at. False once nodes or time run out.
    public mutating func visit() -> Bool {
        if nodes >= maxNodes || now() >= stopAt { return false }
        nodes += 1
        return true
    }

    /// Call for every control added to the list. False once the list is full.
    public mutating func keep() -> Bool {
        if kept >= maxControls { return false }
        kept += 1
        return true
    }
}

/// Shortens by Character so a grapheme is never split.
public func cut(_ s: String, _ n: Int = 100) -> String {
    s.count <= n ? s : String(s.prefix(n))
}
