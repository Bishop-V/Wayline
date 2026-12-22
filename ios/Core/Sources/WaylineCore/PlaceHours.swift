import Foundation

public struct TimePeriod: Equatable, Sendable {
    public var start: Int
    public var end: Int
}

public struct DaySchedule: Equatable, Sendable {
    public var day: String
    public var current: Bool
    public var hours: String
}

public struct EvaluatedHours: Equatable, Sendable {
    public var open: Bool
    public var transition: String
    public var schedule: [DaySchedule]
}

/// Mirrors src/place-hours.ts: parses weekly OSM opening_hours and determines open/closed status from today.
public enum PlaceHours {
    private static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    private static let dayCodes = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]
    private static let dayMinutes = 24 * 60

    private static let rulePattern = try! NSRegularExpression(pattern: "^(?:([A-Za-z,-]+)\\s+)?(off|closed|\\d{1,2}:\\d{2}.*)$")
    private static let dayRangePattern = try! NSRegularExpression(pattern: "^([A-Z][a-z])(?:-([A-Z][a-z]))?$")
    private static let timeRangePattern = try! NSRegularExpression(pattern: "^(\\d{1,2}):([0-5]\\d)\\s*-\\s*(\\d{1,2}):([0-5]\\d)$")
    private static let ruleSeparator = try! NSRegularExpression(pattern: "\\s*;\\s*")

    /// The groups of a whole-string match, with "" for a group that took no part.
    private static func groups(_ regex: NSRegularExpression, _ text: String) -> [String]? {
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, range: range), match.range == range else { return nil }
        return (0..<match.numberOfRanges).map { index in
            Range(match.range(at: index), in: text).map { String(text[$0]) } ?? ""
        }
    }

    private static func split(_ text: String, by regex: NSRegularExpression) -> [String] {
        var parts: [String] = []
        var start = text.startIndex
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text) else { continue }
            parts.append(String(text[start..<range.lowerBound]))
            start = range.upperBound
        }
        parts.append(String(text[start...]))
        return parts
    }

    public static func parseWeeklyHours(_ value: String) -> [[TimePeriod]]? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed == "24/7" {
            return Array(repeating: [TimePeriod(start: 0, end: dayMinutes)], count: 7)
        }
        var week = Array(repeating: [TimePeriod](), count: 7)
        for rule in split(trimmed, by: ruleSeparator) {
            let rule = rule.trimmingCharacters(in: .whitespacesAndNewlines)
            if rule.isEmpty { continue }
            guard let match = groups(rulePattern, rule) else { return nil }
            let selector = match[1].isEmpty ? "Su-Sa" : match[1]
            let times = match[2]
            var days: [Int] = []
            for part in selector.split(separator: ",", omittingEmptySubsequences: false).map(String.init) {
                guard let range = groups(dayRangePattern, part),
                      let first = dayCodes.firstIndex(of: range[1]),
                      let last = dayCodes.firstIndex(of: range[2].isEmpty ? range[1] : range[2])
                else { return nil }
                let span = (last - first + 7) % 7
                for offset in 0...span { days.append((first + offset) % 7) }
            }
            var periods: [TimePeriod] = []
            if times != "off" && times != "closed" {
                for time in times.split(separator: ",", omittingEmptySubsequences: false) {
                    let text = time.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard let range = groups(timeRangePattern, text),
                          let startHour = Int(range[1]), let startMinute = Int(range[2]),
                          let endHour = Int(range[3]), let endMinute = Int(range[4])
                    else { return nil }
                    let start = startHour * 60 + startMinute
                    let rawEnd = endHour * 60 + endMinute
                    if start >= dayMinutes || rawEnd >= 2 * dayMinutes || start == rawEnd { return nil }
                    periods.append(TimePeriod(start: start, end: rawEnd < start ? rawEnd + dayMinutes : rawEnd))
                }
            }
            for day in days { week[day] = periods }
        }
        return week
    }

    private static func mergePeriods(_ periods: [TimePeriod]) -> [TimePeriod] {
        var merged: [TimePeriod] = []
        for period in periods.sorted(by: { $0.start < $1.start }) {
            if let last = merged.last, period.start <= last.end {
                merged[merged.count - 1].end = max(last.end, period.end)
            } else {
                merged.append(period)
            }
        }
        return merged
    }

    public static func formatTime(_ minutes: Int, clock24h: Bool) -> String {
        let hour = (minutes / 60) % 24
        let minute = minutes % 60
        if clock24h { return String(format: "%02d:%02d", hour, minute) }
        let twelveHour = hour % 12 == 0 ? 12 : hour % 12
        let clock = minute > 0 ? "\(twelveHour):" + String(format: "%02d", minute) : String(twelveHour)
        return clock + (hour < 12 ? " a.m." : " p.m.")
    }

    /// Returns today's status and the weekly schedule starting from today in `zone`.
    /// When `zone` is nil, returns nil so the UI shows raw hours without guessing local time.
    public static func evaluate(
        _ value: String,
        now: Date = Date(),
        clock24h: Bool = false,
        zone: TimeZone? = nil
    ) -> EvaluatedHours? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let week = parseWeeklyHours(trimmed), let zone else { return nil }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let parts = calendar.dateComponents([.weekday, .hour, .minute], from: now)
        // Sunday = 0 .. Saturday = 6, matching the web app's weekdays array.
        let today = (parts.weekday ?? 1) - 1
        let minute = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)

        var periods: [TimePeriod] = []
        for offset in -1...7 {
            for period in week[(today + offset + 7) % 7] {
                periods.append(TimePeriod(start: period.start + offset * dayMinutes, end: period.end + offset * dayMinutes))
            }
        }
        let merged = mergePeriods(periods)
        let next = merged.first { minute < $0.end }
        let open = next.map { $0.start <= minute } ?? false
        let alwaysOpen = trimmed == "24/7" || merged.contains { $0.start <= minute && $0.end >= 7 * dayMinutes }
        var transition = ""
        if !alwaysOpen, let next {
            let change = open ? next.end : next.start
            if change <= 7 * dayMinutes + minute {
                let days = change / dayMinutes
                let day: String
                switch days {
                case 0: day = ""
                case 1: day = " tomorrow"
                default: day = " " + weekdays[(today + days) % 7]
                }
                transition = "\(open ? "Closes" : "Opens") \(formatTime(change, clock24h: clock24h))\(day)"
            }
        }

        let schedule = (0..<7).map { offset -> DaySchedule in
            let day = (today + offset) % 7
            let hours = mergePeriods(week[day]).map { period in
                period.start == 0 && period.end == dayMinutes
                    ? "Open 24 hours"
                    : "\(formatTime(period.start, clock24h: clock24h))–\(formatTime(period.end, clock24h: clock24h))"
            }.joined(separator: ", ")
            return DaySchedule(day: weekdays[day], current: offset == 0, hours: hours.isEmpty ? "Closed" : hours)
        }
        return EvaluatedHours(open: open, transition: transition, schedule: schedule)
    }
}
