import CoreGraphics

public struct KeyPress: Equatable {
    public let code: UInt16
    public let flags: UInt64
}

public enum KeyError: Error, Equatable {
    case unknown(String)
}

private let namedKeys: [String: UInt16] = [
    "enter": 36, "return": 36, "tab": 48, "esc": 53, "backspace": 51, "delete": 117,
    "up": 126, "down": 125, "left": 123, "right": 124, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "space": 49,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
    "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    // US ANSI kVK_ANSI_* letters
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    // digits
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
    // US ANSI punctuation, for shortcuts like cmd+, cmd+/ cmd+-
    ",": 0x2B, "/": 0x2C, "-": 0x1B, "=": 0x18, ".": 0x2F, "[": 0x21, "]": 0x1E,
    ";": 0x29, "'": 0x27, "\\": 0x2A, "`": 0x32,
]

private func modFlag(_ mod: String) -> CGEventFlags? {
    switch mod.lowercased() {
    case "cmd": return .maskCommand
    case "ctrl": return .maskControl
    case "option": return .maskAlternate
    case "shift": return .maskShift
    default: return nil
    }
}

public func keyPress(mods: [String], key: String) throws -> KeyPress {
    var flags: UInt64 = 0
    for m in mods {
        guard let f = modFlag(m) else { throw KeyError.unknown(m) }
        flags |= f.rawValue
    }
    guard let code = namedKeys[key.lowercased()] else { throw KeyError.unknown(key) }
    return KeyPress(code: code, flags: flags)
}
