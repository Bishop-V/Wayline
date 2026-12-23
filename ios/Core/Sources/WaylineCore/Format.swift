import Foundation

public enum Format {
    /// "45 s" is never shown; short trips read "1 min".
    public static func duration(_ seconds: Double) -> String {
        let minutes = max(1, Int((seconds / 60).rounded()))
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        let rest = minutes % 60
        return rest == 0 ? "\(hours) hr" : "\(hours) hr \(rest) min"
    }

    public static func distance(_ meters: Double) -> String {
        if meters < 950 { return "\(Int((meters / 10).rounded()) * 10) m" }
        if meters < 9_950 { return String(format: "%.1f km", locale: Locale(identifier: "en_US_POSIX"), meters / 1000) }
        return "\(Int((meters / 1000).rounded())) km"
    }

    public static func clock(_ time: String, zone: TimeZone, locale: Locale = .current) -> String {
        guard let date = parseInstant(time) else { return time }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = zone
        formatter.dateFormat = "h:mm a"
        return formatter.string(from: date)
    }

    /// Whether two zones show different times at a moment.
    public static func clocksDiffer(_ first: TimeZone, _ second: TimeZone, at date: Date) -> Bool {
        first.secondsFromGMT(for: date) != second.secondsFromGMT(for: date)
    }

    /// A time on a zone's clock, with the zone named when asked: "12:57 PM GMT+1".
    public static func clock(_ date: Date, zone: TimeZone, named: Bool, locale: Locale = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateFormat = named ? "h:mm a z" : "h:mm a"
        formatter.timeZone = zone
        return formatter.string(from: date)
    }

    /// A trip's start and end, each on its own clock. Both zones are named when the clocks differ: "9:31 AM GMT – 12:57 PM GMT+1".
    public static func tripTimes(start: Date, startZone: TimeZone, end: Date, endZone: TimeZone, locale: Locale = .current) -> String {
        let named = clocksDiffer(startZone, endZone, at: end)
        return clock(start, zone: startZone, named: named, locale: locale) + " – " + clock(end, zone: endZone, named: named, locale: locale)
    }
}

/// Reads an ISO 8601 time with or without fractional seconds, as MOTIS and region.json write them.
public func parseInstant(_ text: String) -> Date? {
    let plain = ISO8601DateFormatter()
    if let date = plain.date(from: text) { return date }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return fractional.date(from: text)
}

/// An instant written as ISO 8601 in UTC, like Java's Instant.toString for whole seconds.
public func formatInstant(_ date: Date) -> String {
    ISO8601DateFormatter().string(from: date)
}
