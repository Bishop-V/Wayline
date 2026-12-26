import SwiftUI
import WaylineCore

/// The app's shared pieces: the region from config/region.json and the clients for the server and OpenStreetMap.
@MainActor
final class WaylineServices {
    let region: Region
    let layerCatalog: LayerCatalog
    let contributionsConfig: ContributionsConfig
    let api: WaylineApi
    let osmApi: OsmApi
    let osmContribute: OsmContributeClient
    let offlineManager: OfflineManager
    let serverBase: String

    init() {
        let info = Bundle.main.infoDictionary ?? [:]
        let server = (info["WaylineServer"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "https://phobos-station.uk/wayline/"
        let version = info["CFBundleShortVersionString"] as? String ?? "0"
        guard let url = Bundle.main.url(forResource: "region", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let region = try? Region.parse(data)
        else { fatalError("The app is missing config/region.json") }
        guard let menu = Bundle.main.url(forResource: "layers", withExtension: "json", subdirectory: "styles"),
              let menuData = try? Data(contentsOf: menu),
              let layerCatalog = try? LayerCatalog.parse(menuData)
        else { fatalError("The app is missing styles/layers.json") }
        self.layerCatalog = layerCatalog
        if let contribUrl = Bundle.main.url(forResource: "contributions", withExtension: "json"),
           let contribData = try? Data(contentsOf: contribUrl) {
            contributionsConfig = ContributionsConfig.parse(contribData)
        } else {
            contributionsConfig = ContributionsConfig()
        }
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 30
        let session = URLSession(configuration: configuration)
        let userAgent = "Wayline-iOS/\(version) (+https://github.com/Bishop-V/Wayline)"
        self.region = region
        serverBase = server
        api = WaylineApi(serverBase: server, session: session, userAgent: userAgent)
        osmApi = OsmApi(session: session, userAgent: userAgent)
        osmContribute = OsmContributeClient(session: session, userAgent: userAgent)
        offlineManager = OfflineManager(serverBaseURL: server, session: session, userAgent: userAgent)
    }
}

@main
struct WaylineApp: App {
    @State private var vm = MapViewModel(services: WaylineServices())

    var body: some Scene {
        WindowGroup {
            WaylineScreen(vm: vm)
                .tint(WaylineColors.primary)
                .onOpenURL { url in
                    if url.scheme?.lowercased() == "wayline" && url.host?.lowercased() == "osm-login" {
                        vm.completeOsmSignIn(url.absoluteString)
                    }
                }
        }
    }
}
