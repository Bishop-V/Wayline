import SwiftUI
import UIKit

extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }

    /// One colour in light mode and another in dark mode.
    convenience init(light: UInt32, dark: UInt32) {
        self.init { traits in
            traits.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light)
        }
    }

    /// A route colour from GTFS, such as "0055AA" or "#0055AA".
    static func fromHex(_ raw: String?) -> UIColor? {
        guard var text = raw?.trimmingCharacters(in: .whitespaces) else { return nil }
        if text.hasPrefix("#") { text.removeFirst() }
        guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
        return UIColor(hex: value)
    }
}

/// The web app's colours (src/ui.css), the same as the Android app's, so Wayline looks like itself on every platform.
enum WaylineColors {
    static let primary = Color(UIColor(light: 0x007687, dark: 0x77D0DC))
    static let primaryContainer = Color(UIColor(light: 0xD5EEF1, dark: 0x0F4C55))
    static let onPrimaryContainer = Color(UIColor(light: 0x00363E, dark: 0xD5EEF1))
    static let secondaryContainer = Color(UIColor(light: 0xF0F0F0, dark: 0x323232))
    static let onSecondaryContainer = Color(UIColor(light: 0x202020, dark: 0xF2F2F2))
    static let surface = Color(UIColor(light: 0xFFFFFF, dark: 0x232323))
    static let onSurface = Color(UIColor(light: 0x202020, dark: 0xF2F2F2))
    static let surfaceVariant = Color(UIColor(light: 0xF0F0F0, dark: 0x323232))
    static let onSurfaceVariant = Color(UIColor(light: 0x595959, dark: 0xB8B8B8))
    static let outline = Color(UIColor(light: 0xDEDEDE, dark: 0x414141))
    static let outlineVariant = Color(UIColor(light: 0xE8E8E8, dark: 0x333333))
    static let error = Color(UIColor(light: 0xA72A25, dark: 0xFFA49C))

    // Colours that mean the same in both themes.
    static let walk = UIColor(hex: 0x77539C)
    static let bike = UIColor(hex: 0x17765D)
    static let car = UIColor(hex: 0x3269AA)
    static let transit = UIColor(hex: 0xAD4C35)
}
