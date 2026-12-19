public struct Seen: Equatable {
    public let type: String
    public let name: String
    public init(type: String, name: String) {
        self.type = type
        self.name = name
    }
}

private func shown(_ s: Seen?) -> String {
    guard let s = s else { return "" }
    return s.name.isEmpty ? s.type : "\(s.type) '\(s.name)'"
}

/// Compares what the model saw at read time with what is there now.
/// Returns the error text to hand back (nil = still the same control).
public func recheck(index: Int, was: Seen?, now: Seen?, did: String) -> String? {
    if now == nil {
        return "Control [\(index)] is gone since the last read: the window changed. Nothing was \(did). Read the window again (computer_read) and pick from the new list."
    }
    if was != nil && now != was {
        return "Control [\(index)] changed since the last read: it was \(shown(was)), now it's \(shown(now)). Nothing was \(did). Read the window again (computer_read) and check it's still the one you want."
    }
    return nil
}
