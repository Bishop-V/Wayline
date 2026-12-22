import Foundation

/// Query values encoded the way OkHttp encodes them on Android, so "+" and "&" in search text reach the server as typed.
private let queryValueAllowed: CharacterSet = {
    var allowed = CharacterSet.urlQueryAllowed
    allowed.remove(charactersIn: "+&=?/")
    return allowed
}()

/// The address of `path` under `base`, with query parameters in the order given.
func resolve(_ base: URL, _ path: String, _ params: [(String, String)] = []) -> URL {
    let url = URL(string: path, relativeTo: base)!.absoluteURL
    guard !params.isEmpty, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
    components.percentEncodedQuery = params.map { key, value in
        let name = key.addingPercentEncoding(withAllowedCharacters: queryValueAllowed) ?? key
        let text = value.addingPercentEncoding(withAllowedCharacters: queryValueAllowed) ?? value
        return "\(name)=\(text)"
    }.joined(separator: "&")
    return components.url!
}

/// A site address that always ends in "/", so relative paths resolve under it.
func directoryURL(_ address: String) -> URL? {
    URL(string: address.hasSuffix("/") ? address : address + "/")
}
