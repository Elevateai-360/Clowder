import Foundation

public enum TypingPiece: Equatable {
    case text(String)
    case returnKey
}

/// Splits text into Return presses and text chunks of at most 20 UTF-16 units
/// (the Unicode keyboard-event limit), never splitting a grapheme.
public func typingEvents(_ text: String) -> [TypingPiece] {
    let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
    var out: [TypingPiece] = []
    let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false)
    for (i, line) in lines.enumerated() {
        if i > 0 { out.append(.returnKey) }
        var chunk = ""
        for ch in line {
            // a grapheme longer than the limit goes on its own; never emit an empty chunk before it
            if !chunk.isEmpty && chunk.utf16.count + String(ch).utf16.count > 20 {
                out.append(.text(chunk))
                chunk = ""
            }
            chunk.append(ch)
        }
        if !chunk.isEmpty { out.append(.text(chunk)) }
    }
    return out
}
