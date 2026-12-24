import Foundation
import Network
import UIKit
import WaylineCore

struct PendingDownloadMeta: Codable, Sendable {
    let name: String
    let archiveUrl: String
    let west: Double
    let south: Double
    let east: Double
    let north: Double

    var bounds: Bounds { Bounds(west: west, south: south, east: east, north: north) }
}

final class OfflineManager: @unchecked Sendable {
    private let defaults: UserDefaults
    private let baseURL: URL
    private let session: URLSession
    private let userAgent: String
    private let pmClient: PmTilesClient

    private let rootDir: URL
    private let areasDir: URL
    private let pendingDir: URL
    private let pendingPartURL: URL
    private let pendingResumeURL: URL
    private let pendingMetaURL: URL
    let assetsRootDir: URL
    private let areasIndexURL: URL

    private let lock = NSLock()
    private var placesCache: [String: [Place]] = [:]

    private let networkLock = NSLock()
    private var currentOnline = true
    private var currentUnmeteredWifi = true
    private var monitor: NWPathMonitor?
    private var onOnlineChange: (@Sendable (Bool) -> Void)?

    private static let keyAllowMobileData = "wayline_offline_allow_mobile_data"
    private static let keyLastArchiveURL = "wayline_offline_last_archive_url"
    /// The basemap's closest zoom. Most shops, cafes and buildings are only in its tiles.
    private static let maxZoom = 15
    private static let estimatedSharedAssetBytes: Int64 = 350_000

    init(
        serverBaseURL: String,
        session: URLSession,
        userAgent: String,
        defaults: UserDefaults = .standard
    ) {
        self.defaults = defaults
        let normalized = serverBaseURL.hasSuffix("/") ? serverBaseURL : serverBaseURL + "/"
        self.baseURL = URL(string: normalized)!
        self.session = session
        self.userAgent = userAgent
        self.pmClient = PmTilesClient(session: session, userAgent: userAgent)

        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        self.rootDir = appSupport.appendingPathComponent("offline", isDirectory: true)
        self.areasDir = rootDir.appendingPathComponent("areas", isDirectory: true)
        self.pendingDir = rootDir.appendingPathComponent("pending", isDirectory: true)
        self.pendingPartURL = pendingDir.appendingPathComponent("pending.tiles.part")
        self.pendingResumeURL = pendingDir.appendingPathComponent("pending.resume.json")
        self.pendingMetaURL = pendingDir.appendingPathComponent("pending.meta.json")
        self.assetsRootDir = rootDir.appendingPathComponent("assets", isDirectory: true)
        self.areasIndexURL = rootDir.appendingPathComponent("areas.json")

        try? FileManager.default.createDirectory(at: rootDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: areasDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: pendingDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: assetsRootDir, withIntermediateDirectories: true)

        // Maps can be downloaded again, so they don't belong in the phone's backup.
        var folder = rootDir
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        removeLeftovers()

        startMonitor()
    }

    /// Nothing is downloading yet, so whatever no area uses is left from a download that was cut short.
    private func removeLeftovers() {
        let fm = FileManager.default
        let index = fm.fileExists(atPath: areasIndexURL.path) ? (try? String(contentsOf: areasIndexURL, encoding: .utf8)) : "[]"
        guard let index else { return }
        let areas = OfflineAreaStore.decodeAreas(index)
        // A list that can't be read says nothing about which areas there are, so leave the files alone.
        guard !areas.isEmpty || index.trimmingCharacters(in: .whitespacesAndNewlines) == "[]" else { return }
        let files = (try? fm.contentsOfDirectory(atPath: areasDir.path)) ?? []
        for name in OfflineAreaStore.leftovers(files: files, areas: areas) {
            try? fm.removeItem(at: areasDir.appendingPathComponent(name))
        }
    }

    deinit {
        monitor?.cancel()
    }

    func setOnlineChangeHandler(_ handler: @escaping @Sendable (Bool) -> Void) {
        networkLock.lock()
        onOnlineChange = handler
        let onlineNow = currentOnline
        networkLock.unlock()
        handler(onlineNow)
    }

    private func startMonitor() {
        let pathMonitor = NWPathMonitor()
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let onlineNow = path.status == .satisfied
            let wifiNow = onlineNow && !path.isExpensive && !path.isConstrained
                && (path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) || !path.usesInterfaceType(.cellular))
            self.networkLock.lock()
            self.currentOnline = onlineNow
            self.currentUnmeteredWifi = wifiNow
            let handler = self.onOnlineChange
            self.networkLock.unlock()
            handler?(onlineNow)
        }
        pathMonitor.start(queue: DispatchQueue(label: "io.github.bishop-v.wayline.network"))
        monitor = pathMonitor
    }

    var allowMobileData: Bool {
        get { defaults.bool(forKey: Self.keyAllowMobileData) }
        set { defaults.set(newValue, forKey: Self.keyAllowMobileData) }
    }

    /// Where the online map was last read from, so a start without a connection still shows what the phone kept of it.
    var lastArchiveURL: String? {
        get { defaults.string(forKey: Self.keyLastArchiveURL) }
        set { defaults.set(newValue, forKey: Self.keyLastArchiveURL) }
    }

    func isOnline() -> Bool {
        networkLock.lock()
        defer { networkLock.unlock() }
        return currentOnline
    }

    func isUnmeteredWifi() -> Bool {
        networkLock.lock()
        defer { networkLock.unlock() }
        return currentUnmeteredWifi
    }

    func listAreas() -> [OfflineArea] {
        lock.lock()
        defer { lock.unlock() }
        guard let raw = try? String(contentsOf: areasIndexURL, encoding: .utf8) else { return [] }
        return OfflineAreaStore.decodeAreas(raw).filter {
            FileManager.default.fileExists(atPath: areasDir.appendingPathComponent($0.archiveFile).path)
        }
    }

    func archiveFile(for area: OfflineArea) -> URL {
        areasDir.appendingPathComponent(area.archiveFile)
    }

    func areaCovering(_ point: LonLat, preferredId: String? = nil) -> OfflineArea? {
        let all = listAreas()
        if let preferredId, let match = all.first(where: { $0.id == preferredId && $0.bounds.contains(point) }) {
            return match
        }
        return all.first(where: { $0.bounds.contains(point) })
    }

    func estimateArea(archiveURL: URL, bounds: Bounds) async throws -> PmTilesEstimate {
        guard isOnline() else {
            throw WaylineError("Turn off airplane mode or connect to the internet to estimate download size.")
        }
        let raw = try await pmClient.estimate(archiveURL: archiveURL, bounds: bounds, maxZoom: Self.maxZoom)
        let extra = sharedAssetsCached() ? Int64(0) : Self.estimatedSharedAssetBytes
        return PmTilesEstimate(
            tileCount: raw.tileCount,
            tileBytes: raw.tileBytes + extra,
            minZoom: raw.minZoom,
            maxZoom: raw.maxZoom
        )
    }

    private func availableStorageBytes() -> Int64 {
        let keys: Set<URLResourceKey> = [.volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey]
        guard let values = try? rootDir.resourceValues(forKeys: keys) else { return Int64.max }
        if let important = values.volumeAvailableCapacityForImportantUsage { return important }
        if let capacity = values.volumeAvailableCapacity { return Int64(capacity) }
        return Int64.max
    }

    func pendingDownloadMeta() -> PendingDownloadMeta? {
        let fm = FileManager.default
        guard fm.fileExists(atPath: pendingMetaURL.path),
              fm.fileExists(atPath: pendingResumeURL.path),
              fm.fileExists(atPath: pendingPartURL.path),
              let data = try? Data(contentsOf: pendingMetaURL)
        else { return nil }
        return try? JSONDecoder().decode(PendingDownloadMeta.self, from: data)
    }

    func pendingResumeName() -> String? {
        pendingDownloadMeta()?.name
    }

    func discardPendingDownload() {
        let fm = FileManager.default
        try? fm.removeItem(at: pendingPartURL)
        try? fm.removeItem(at: pendingResumeURL)
        try? fm.removeItem(at: pendingMetaURL)
    }

    func downloadArea(
        archiveURL: URL,
        name: String,
        bounds: Bounds,
        estimatedBytes: Int64 = 0,
        onProgress: @escaping @Sendable (Int64, Int64) -> Void = { _, _ in }
    ) async throws -> OfflineArea {
        guard isOnline() else { throw WaylineError("No internet connection.") }
        guard allowMobileData || isUnmeteredWifi() else {
            throw WaylineError("Downloads use Wi-Fi only by default. Turn on \"Download over mobile data\" to continue.")
        }

        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanName = trimmed.isEmpty ? "Offline area" : trimmed
        let neededEstimate: Int64
        if estimatedBytes > 0 {
            neededEstimate = estimatedBytes
        } else {
            let raw = try await pmClient.estimate(archiveURL: archiveURL, bounds: bounds, maxZoom: Self.maxZoom)
            neededEstimate = raw.tileBytes + (sharedAssetsCached() ? Int64(0) : Self.estimatedSharedAssetBytes)
        }
        if let message = OfflineStorageCheck.insufficientSpaceMessage(
            estimatedBytes: neededEstimate,
            availableBytes: availableStorageBytes()
        ) {
            throw WaylineError(message)
        }

        let meta = PendingDownloadMeta(
            name: cleanName,
            archiveUrl: archiveURL.absoluteString,
            west: bounds.west,
            south: bounds.south,
            east: bounds.east,
            north: bounds.north
        )
        if let metaData = try? JSONEncoder().encode(meta) {
            try? metaData.write(to: pendingMetaURL, options: .atomic)
        }

        let bgIdBox = BackgroundTaskBox()
        let startedId = await MainActor.run { () -> UIBackgroundTaskIdentifier in
            UIApplication.shared.beginBackgroundTask(withName: "wayline-offline-download") {
                bgIdBox.end()
            }
        }
        bgIdBox.set(startedId)
        defer { bgIdBox.end() }

        let wifiOnly = !allowMobileData
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let id = "area_\(nowMs)"
        let archiveName = "\(id).pmtiles"
        let placesName = "\(id).places.json"
        let outArchive = areasDir.appendingPathComponent(archiveName)
        let outPlaces = areasDir.appendingPathComponent(placesName)

        do {
            let extract = try await pmClient.downloadExtract(
                archiveURL: archiveURL,
                bounds: bounds,
                outURL: outArchive,
                maxZoom: Self.maxZoom,
                wifiOnly: wifiOnly,
                partURL: pendingPartURL,
                resumeStateURL: pendingResumeURL,
                onProgress: onProgress
            )
            let found = try MvtPlaceExtractor.readArchive(fileURL: outArchive, bounds: bounds)
            let places = found.places
            let assets = OfflineMapAssets.paths(glyphRanges: found.glyphRanges, devanagari: found.devanagari)
            try await ensureSharedAssets(assets, wifiOnly: wifiOnly)
            let placesJson = OfflineAreaStore.encodePlaces(places)
            try placesJson.write(to: outPlaces, atomically: true, encoding: .utf8)
            let placesAttrs = try? FileManager.default.attributesOfItem(atPath: outPlaces.path)
            let placesSize = (placesAttrs?[.size] as? NSNumber)?.int64Value ?? 0

            let area = OfflineArea(
                id: id,
                name: cleanName,
                west: bounds.west,
                south: bounds.south,
                east: bounds.east,
                north: bounds.north,
                archiveFile: archiveName,
                placesFile: placesName,
                sizeBytes: extract.sizeBytes + placesSize,
                tileCount: extract.tileCount,
                placeCount: places.count,
                createdAtEpochMs: nowMs,
                maxZoom: extract.maxZoom
            )

            // Cancelled while the places were read: leave no area behind that nobody is told about.
            try Task.checkCancellation()
            add(area, places: places)
            discardPendingDownload()
            return area
        } catch {
            try? FileManager.default.removeItem(at: outArchive)
            try? FileManager.default.removeItem(at: outPlaces)
            if error is CancellationError { throw error }
            if wifiOnly && isOnline() && !isUnmeteredWifi() {
                throw WaylineError("The download stopped because Wi-Fi was lost.")
            }
            if error is WaylineError { throw error }
            throw WaylineError("Couldn't save the area. Check that there's enough free space on this phone.")
        }
    }

    private func add(_ area: OfflineArea, places: [Place]) {
        lock.lock()
        defer { lock.unlock() }
        var updated = listAreasUnlocked()
        updated.insert(area, at: 0)
        saveAreasUnlocked(updated)
        placesCache[area.id] = places
    }

    func renameArea(id: String, newName: String) -> [OfflineArea] {
        let clean = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return listAreas() }
        lock.lock()
        defer { lock.unlock() }
        let updated = listAreasUnlocked().map { area -> OfflineArea in
            guard area.id == id else { return area }
            var copy = area
            copy.name = clean
            return copy
        }
        saveAreasUnlocked(updated)
        return updated
    }

    func deleteArea(id: String) -> [OfflineArea] {
        lock.lock()
        defer { lock.unlock() }
        let current = listAreasUnlocked()
        if let victim = current.first(where: { $0.id == id }) {
            try? FileManager.default.removeItem(at: areasDir.appendingPathComponent(victim.archiveFile))
            try? FileManager.default.removeItem(at: areasDir.appendingPathComponent(victim.placesFile))
            placesCache.removeValue(forKey: id)
        }
        let remaining = current.filter { $0.id != id }
        saveAreasUnlocked(remaining)
        return remaining
    }

    // These are async so that a large area is read and searched away from the main thread.

    func searchOffline(query: String, near: LonLat? = nil, limit: Int = 30) async -> [Place] {
        let combined = combinedPlaces(in: listAreas())
        guard !combined.isEmpty else { return [] }
        return OfflinePlaceSearch.search(query, places: combined, near: near, limit: limit)
    }

    func nearbyOffline(center: LonLat, limit: Int = 10) async -> [Place] {
        let areas = listAreas()
        guard !areas.isEmpty else { return [] }
        let covering = areas.filter { $0.bounds.contains(center) }
        let combined = combinedPlaces(in: covering.isEmpty ? areas : covering)
        return Array(
            combined.sorted { approximateMeters(center, $0.point) < approximateMeters(center, $1.point) }
                .prefix(max(0, limit))
        )
    }

    private func listAreasUnlocked() -> [OfflineArea] {
        guard let raw = try? String(contentsOf: areasIndexURL, encoding: .utf8) else { return [] }
        return OfflineAreaStore.decodeAreas(raw).filter {
            FileManager.default.fileExists(atPath: areasDir.appendingPathComponent($0.archiveFile).path)
        }
    }

    private func saveAreasUnlocked(_ areas: [OfflineArea]) {
        let encoded = OfflineAreaStore.encodeAreas(areas)
        try? encoded.write(to: areasIndexURL, atomically: true, encoding: .utf8)
    }

    private func combinedPlaces(in areas: [OfflineArea]) -> [Place] {
        guard !areas.isEmpty else { return [] }
        var combined: [Place] = []
        var seen = Set<String>()
        for area in areas {
            for place in loadPlaces(for: area) where seen.insert(place.id).inserted {
                combined.append(place)
            }
        }
        return combined
    }

    private func loadPlaces(for area: OfflineArea) -> [Place] {
        lock.lock()
        if let cached = placesCache[area.id] {
            lock.unlock()
            return cached
        }
        lock.unlock()

        let url = areasDir.appendingPathComponent(area.placesFile)
        let loaded = (try? String(contentsOf: url, encoding: .utf8)).map(OfflineAreaStore.decodePlaces) ?? []
        lock.lock()
        placesCache[area.id] = loaded
        lock.unlock()
        return loaded
    }

    private func isCached(_ path: String) -> Bool {
        FileManager.default.fileExists(atPath: assetsRootDir.appendingPathComponent(path).path)
    }

    private func sharedAssetsCached() -> Bool {
        OfflineMapAssets.paths(glyphRanges: [], devanagari: false).allSatisfy(isCached)
    }

    /// Downloads the fonts and icons that aren't here yet. An area without them would lose its icons or part of its names.
    private func ensureSharedAssets(_ paths: [String], wifiOnly: Bool) async throws {
        var missing = paths.filter { !isCached($0) }[...]
        while !missing.isEmpty {
            let batch = missing.prefix(6)
            missing = missing.dropFirst(6)
            try await withThrowingTaskGroup(of: Void.self) { group in
                for path in batch {
                    group.addTask { try await self.downloadAsset(path, wifiOnly: wifiOnly) }
                }
                try await group.waitForAll()
            }
        }
    }

    private func downloadAsset(_ path: String, wifiOnly: Bool) async throws {
        let dest = assetsRootDir.appendingPathComponent(path)
        let url = path.split(separator: "/").reduce(baseURL) { $0.appendingPathComponent(String($1)) }
        var request = URLRequest(url: url)
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.allowsExpensiveNetworkAccess = !wifiOnly
        request.allowsConstrainedNetworkAccess = !wifiOnly
        let answer: (Data, URLResponse)
        do {
            answer = try await session.data(for: request)
        } catch {
            try Task.checkCancellation()
            throw WaylineError("The connection was lost while downloading the map's fonts and icons.")
        }
        let status = (answer.1 as? HTTPURLResponse)?.statusCode ?? 0
        let bytes: Data
        if (200..<300).contains(status) {
            bytes = answer.0
        } else if status == 404 && path.hasSuffix(".pbf") {
            // A font has no file for letters it can't draw. An empty one says so, and isn't asked for again.
            bytes = Data()
        } else {
            throw WaylineError("Couldn't download the map's fonts and icons (\(status)).")
        }
        try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try bytes.write(to: dest, options: .atomic)
    }
}

private final class BackgroundTaskBox: @unchecked Sendable {
    private let lock = NSLock()
    private var id: UIBackgroundTaskIdentifier = .invalid

    func set(_ newId: UIBackgroundTaskIdentifier) {
        lock.lock()
        id = newId
        lock.unlock()
    }

    func end() {
        lock.lock()
        let current = id
        id = .invalid
        lock.unlock()
        guard current != .invalid else { return }
        DispatchQueue.main.async {
            UIApplication.shared.endBackgroundTask(current)
        }
    }
}
