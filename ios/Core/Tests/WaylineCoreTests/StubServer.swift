import Foundation

/// Answers the core package's requests from a queue, as MockWebServer does in the Android tests, and keeps the
/// requests so tests can check them. Nothing reaches the network.
final class StubServer: URLProtocol {
    struct Reply {
        var status = 200
        var contentType: String? = "application/json"
        var body = ""
    }

    private static let lock = NSLock()
    private static var replies: [Reply] = []
    private static var seen: [URLRequest] = []

    static func session() -> URLSession {
        lock.lock()
        replies = []
        seen = []
        lock.unlock()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubServer.self]
        return URLSession(configuration: configuration)
    }

    static func enqueue(_ body: String, status: Int = 200, contentType: String? = "application/json") {
        lock.lock()
        replies.append(Reply(status: status, contentType: contentType, body: body))
        lock.unlock()
    }

    /// The oldest request not yet taken.
    static func takeRequest() -> URLRequest {
        lock.lock()
        defer { lock.unlock() }
        return seen.removeFirst()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        StubServer.lock.lock()
        StubServer.seen.append(request)
        let reply = StubServer.replies.isEmpty ? Reply(status: 500, contentType: nil, body: "") : StubServer.replies.removeFirst()
        StubServer.lock.unlock()
        var headers: [String: String] = [:]
        if let type = reply.contentType { headers["Content-Type"] = type }
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

extension URLRequest {
    func query(_ name: String) -> String? {
        guard let url, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        return items.first { $0.name == name }?.value
    }

    var path: String { url?.path ?? "" }

    /// What the request sent. URLSession hands a protocol the body as a stream.
    var sentBody: Data {
        guard let stream = httpBodyStream else { return httpBody ?? Data() }
        stream.open()
        defer { stream.close() }
        var body = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { return body }
            body.append(contentsOf: buffer[..<count])
        }
    }
}

/// The repository's root, for tests that read the files both apps share.
let repositoryRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent() // WaylineCoreTests
    .deletingLastPathComponent() // Tests
    .deletingLastPathComponent() // Core
    .deletingLastPathComponent() // ios
    .deletingLastPathComponent()
