import CoreGraphics

/// A control is on screen when its frame overlaps the window's frame with some area.
/// Controls scrolled out of view, or with no area, are skipped like Windows' IsOffscreen.
public func isOnScreen(control: CGRect, window: CGRect) -> Bool {
    let i = control.intersection(window)
    return !i.isNull && i.width > 0 && i.height > 0
}
