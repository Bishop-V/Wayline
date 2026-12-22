import Foundation

/// The app carries the web map style as JSON (npm run android:style; both apps read the same files). Its URLs point at
/// a placeholder host, and this swaps in the server's address and the current map archive.
public enum NativeStyle {
    public static let placeholderBase = "https://wayline.invalid/"

    public static func resolve(_ styleJson: String, serverBase: String, archive: String) -> String {
        let base = serverBase.hasSuffix("/") ? serverBase : serverBase + "/"
        let escapedArchive = archive.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        let pattern = "\"pmtiles://" + NSRegularExpression.escapedPattern(for: placeholderBase) + "[^\"]*\""
        var text = styleJson
        if let regex = try? NSRegularExpression(pattern: pattern) {
            let range = NSRange(text.startIndex..., in: text)
            let replacement = NSRegularExpression.escapedTemplate(for: "\"pmtiles://" + escapedArchive + "\"")
            text = regex.stringByReplacingMatches(in: text, range: range, withTemplate: replacement)
        }
        return text.replacingOccurrences(of: placeholderBase, with: base)
    }
}
