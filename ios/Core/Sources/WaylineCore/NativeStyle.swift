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

    /// Rewrites a style JSON to read only local files (no network calls offline).
    public static func resolveOffline(_ styleJson: String, localArchivePath: String, localAssetsRootPath: String) -> String {
        let archiveUri = toFileUri(localArchivePath).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let normalizedArchive = toFileUri(localArchivePath)
        let archiveEscaped = normalizedArchive.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        let rawAssets = toFileUri(localAssetsRootPath)
        let assetsUri = rawAssets.hasSuffix("/") ? rawAssets : rawAssets + "/"
        _ = archiveUri

        var text = styleJson
        let archivePattern = "\"pmtiles://" + NSRegularExpression.escapedPattern(for: placeholderBase) + "[^\"]*\""
        if let regex = try? NSRegularExpression(pattern: archivePattern) {
            let range = NSRange(text.startIndex..., in: text)
            let replacement = NSRegularExpression.escapedTemplate(for: "\"pmtiles://" + archiveEscaped + "\"")
            text = regex.stringByReplacingMatches(in: text, range: range, withTemplate: replacement)
        }
        let geoJsonPattern = "\"data\"\\s*:\\s*\"" + NSRegularExpression.escapedPattern(for: placeholderBase) + "maps/[^\"]+\\.geojson\""
        if let regex = try? NSRegularExpression(pattern: geoJsonPattern) {
            let range = NSRange(text.startIndex..., in: text)
            let replacement = NSRegularExpression.escapedTemplate(for: "\"data\":{\"type\":\"FeatureCollection\",\"features\":[]}")
            text = regex.stringByReplacingMatches(in: text, range: range, withTemplate: replacement)
        }
        return text.replacingOccurrences(of: placeholderBase, with: assetsUri)
    }

    private static func toFileUri(_ path: String) -> String {
        let raw = path.hasPrefix("file://") ? String(path.dropFirst("file://".count)) : path
        let rooted = raw.hasPrefix("/") ? raw : "/" + raw
        return "file://" + rooted
    }
}
