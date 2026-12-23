import Foundation
import Network
import WaylineCore

final class OfflineManager: @unchecked Sendable {
    private let defaults: UserDefaults
    private let baseURL: URL
    private let session: URLSession
    private let userAgent: String
    private let api: WaylineApi
    private let pmClient: PmTilesClient

    private let rootDir: URL
    private let areasDir: URL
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
    private static let defaultMaxZoom = 14
    private static let estimatedSharedAssetBytes: Int64 = 350_000

    private static let defaultSharedAssets = [
        "maps/sprites/light.json",
        "maps/sprites/light.png",
        "maps/sprites/light@2x.json",
        "maps/sprites/light@2x.png",
        "maps/sprites/dark.json",
        "maps/sprites/dark.png",
        "maps/sprites/dark@2x.json",
        "maps/sprites/dark@2x.png",
        "maps/fonts/Noto Sans Regular/0-255.pbf",
        "maps/fonts/Noto Sans Regular/256-511.pbf",
        "maps/fonts/Noto Sans Regular/512-767.pbf",
        "maps/fonts/Noto Sans Regular/768-1023.pbf",
        "maps/fonts/Noto Sans Regular/1024-1279.pbf",
        "maps/fonts/Noto Sans Regular/8192-8447.pbf",
        "maps/fonts/Noto Sans Regular/8448-8703.pbf",
    ]

    init(
        serverBaseURL: String,
        session: URLSession,
        userAgent: String,
        api: WaylineApi,
        defaults: UserDefaults = .standard
    ) {
        self.defaults = defaults
        let normalized = serverBaseURL.hasSuffix("/") ? serverBaseURL : serverBaseURL + "/"
        self.baseURL = URL(string: normalized)!
        self.session = session
        self.userAgent = userAgent
        self.api = api
        self.pmClient = PmTilesClient(session: session, userAgent: userAgent)

        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        self.rootDir = appSupport.appendingPathComponent("offline", isDirectory: true)
        self.areasDir = rootDir.appendingPathComponent("areas", isDirectory: true)
        self.assetsRootDir = rootDir.appendingPathComponent("assets", isDirectory: true)
        self.areasIndexURL = rootDir.appendingPathComponent("areas.json")

        try? FileManager.default.createDirectory(at: rootDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: areasDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: assetsRootDir, withIntermediateDirectories: true)

        startMonitor()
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
        let raw = try await pmClient.estimate(archiveURL: archiveURL, bounds: bounds, maxZoom: Self.defaultMaxZoom)
        let extra = sharedAssetsCached() ? Int64(0) : Self.estimatedSharedAssetBytes
        return PmTilesEstimate(
            tileCount: raw.tileCount,
            tileBytes: raw.tileBytes + extra,
            minZoom: raw.minZoom,
            maxZoom: raw.maxZoom
        )
    }

    func downloadArea(
        archiveURL: URL,
        name: String,
        bounds: Bounds,
        onProgress: @escaping @Sendable (Int64, Int64) -> Void = { _, _ in }
    ) async throws -> OfflineArea {
        guard isOnline() else { throw WaylineError("No internet connection.") }
        guard allowMobileData || isUnmeteredWifi() else {
            throw WaylineError("Downloads use Wi-Fi only by default. Turn on \"Download over mobile data\" to continue.")
        }

        try await ensureSharedAssets()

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
                maxZoom: Self.defaultMaxZoom,
                onProgress: onProgress
            )
            let places = MvtPlaceExtractor.extractFromArchive(fileURL: outArchive, bounds: bounds)
            let placesJson = OfflineAreaStore.encodePlaces(places)
            try placesJson.write(to: outPlaces, atomically: true, encoding: .utf8)
            let placesAttrs = try? FileManager.default.attributesOfItem(atPath: outPlaces.path)
            let placesSize = (placesAttrs?[.size] as? NSNumber)?.int64Value ?? 0

            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            let cleanName = trimmed.isEmpty ? "Offline area" : trimmed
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

            lock.lock()
            var updated = listAreasUnlocked()
            updated.insert(area, at: 0)
            saveAreasUnlocked(updated)
            placesCache[area.id] = places
            lock.unlock()
            return area
        } catch {
            try? FileManager.default.removeItem(at: outArchive)
            try? FileManager.default.removeItem(at: outPlaces)
            throw error
        }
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

    func searchOffline(query: String, near: LonLat? = nil, limit: Int = 30) -> [Place] {
        let combined = combinedPlaces(in: listAreas())
        guard !combined.isEmpty else { return [] }
        return OfflinePlaceSearch.search(query, places: combined, near: near, limit: limit)
    }

    func nearbyOffline(center: LonLat, limit: Int = 10) -> [Place] {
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
            for place in loadPlaces(for: area) {
                let key = "\(place.name.lowercased()):\(place.point.toLatLonParam())"
                if seen.insert(key).inserted {
                    combined.append(place)
                }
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

    private func sharedAssetsCached() -> Bool {
        let light = assetsRootDir.appendingPathComponent("maps/sprites/light.json").path
        let dark = assetsRootDir.appendingPathComponent("maps/sprites/dark.json").path
        let font = assetsRootDir.appendingPathComponent("maps/fonts/Noto Sans Regular/0-255.pbf").path
        let fm = FileManager.default
        return fm.fileExists(atPath: light) && fm.fileExists(atPath: dark) && fm.fileExists(atPath: font)
    }

    private func ensureSharedAssets() async throws {
        if sharedAssetsCached() { return }
        let listed = await api.offlineAssetPaths()
            .filter { $0.hasPrefix("maps/sprites/") || $0.hasPrefix("maps/fonts/") }
        let targets = listed.isEmpty ? Self.defaultSharedAssets : listed
        let fm = FileManager.default

        for relPath in targets {
            let dest = assetsRootDir.appendingPathComponent(relPath)
            if fm.fileExists(atPath: dest.path) { continue }
            try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            let url = relPath.split(separator: "/").reduce(baseURL) { partial, seg in
                partial.appendingPathComponent(String(seg))
            }
            var req = URLRequest(url: url)
            req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
            do {
                let (data, response) = try await session.data(for: req)
                if let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode), !data.isEmpty {
                    try data.write(to: dest, options: .atomic)
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                if !isOnline() {
                    throw WaylineError("Connection lost while downloading map styles.")
                }
            }
        }
    }
}
