import SwiftUI
import WaylineCore

private struct HeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private extension View {
    /// Reports this view's height, so the map can keep clear of it when it frames a place or a route.
    func reportHeight(_ height: Binding<CGFloat>) -> some View {
        background(GeometryReader { proxy in Color.clear.preference(key: HeightKey.self, value: proxy.size.height) })
            .onPreferenceChange(HeightKey.self) { height.wrappedValue = $0 }
    }
}

/// The app's one screen, laid out as in the Android app's WaylineScreen: the map, the search bar or trip planner on
/// top, and the place or routes at the bottom with the location button just above.
struct WaylineScreen: View {
    var vm: MapViewModel
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL
    @State private var locationGranted = false
    @State private var controller: MapController?
    @State private var topHeight: CGFloat = 0
    @State private var sheetHeight: CGFloat = 0
    @State private var followAfterGrant = false
    @State private var location: LocationUpdates?
    @State private var shownMessage: String?

    var body: some View {
        let directions = vm.directions
        let selected = vm.selected
        ZStack {
            WaylineMap(
                region: vm.region,
                styleURL: vm.style(dark: colorScheme == .dark),
                selected: directions?.destination ?? selected,
                journeys: directions?.journeys ?? [],
                selectedJourney: directions?.selected ?? 0,
                locationGranted: locationGranted,
                myLocation: vm.myLocation,
                insets: MapInsets(top: topHeight + 24, bottom: sheetHeight + 24, side: 24),
                onReady: { map in
                    controller = map
                    vm.cameraCenter = { [weak map] in map?.center ?? vm.region.center }
                },
                onLongPress: { point in if vm.directions == nil { vm.dropPin(point) } },
                onLabelTap: { place in if vm.directions == nil { vm.selectMapPlace(place) } }
            )
            .ignoresSafeArea()

            if vm.searchOpen {
                WaylineColors.surface
                    .ignoresSafeArea()
                SearchResults(
                    results: vm.results,
                    searching: vm.searching,
                    error: vm.searchError,
                    offerMyLocation: vm.searchTarget == .origin,
                    onChoose: { vm.choose($0) },
                    onChooseMyLocation: {
                        vm.chooseMyLocationAsOrigin()
                        if !locationGranted { requestLocation(follow: false) }
                    }
                )
                .padding(.top, 68)
            }

            VStack(spacing: 0) {
                top(directions)
                    .reportHeight($topHeight)
                Spacer(minLength: 0)
                if !vm.searchOpen {
                    bottom(directions: directions, selected: selected)
                }
            }

            if let shownMessage {
                VStack {
                    Spacer()
                    Text(shownMessage)
                        .font(.subheadline)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(Color.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 8))
                        .padding(.bottom, 72)
                }
                .transition(.opacity)
            }
        }
        .onAppear(perform: startLocation)
        .onChange(of: vm.message) { _, message in
            guard let message else { return }
            withAnimation { shownMessage = message }
            vm.messageShown()
            Task {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                withAnimation { if shownMessage == message { shownMessage = nil } }
            }
        }
        .onChange(of: vm.myLocation != nil) { _, hasLocation in
            if followAfterGrant && locationGranted && hasLocation {
                controller?.followLocation()
                followAfterGrant = false
            }
        }
    }

    @ViewBuilder
    private func top(_ directions: Directions?) -> some View {
        if let directions, !vm.searchOpen {
            DirectionsPanel(
                directions: directions,
                onBack: { vm.closeDirections() },
                onChooseOrigin: { vm.openSearch(.origin) },
                onMode: { vm.setMode($0) }
            )
        } else {
            VStack(spacing: 6) {
                SearchBar(
                    query: vm.query,
                    open: vm.searchOpen,
                    placeholder: vm.searchTarget == .origin ? "Choose a starting point" : "Search Wayline",
                    onQueryChange: { vm.updateQuery($0) },
                    onOpen: { vm.openSearch() },
                    onBack: { vm.closeSearch() },
                    onClear: { vm.clearSearch() },
                    onSubmit: { if let first = vm.results.first { vm.choose(first) } }
                )
                .padding(.horizontal, 12)
                if !vm.searchOpen {
                    CategoryChips(activeCategoryId: vm.activeCategoryId, onSelect: { vm.selectCategory($0) })
                }
            }
            .padding(.top, 8)
        }
    }

    @ViewBuilder
    private func bottom(directions: Directions?, selected: Place?) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .bottom) {
                Button("© OpenStreetMap") {
                    if let url = URL(string: "https://www.openstreetmap.org/copyright") { openURL(url) }
                }
                .font(.caption2)
                .underline()
                .foregroundStyle(WaylineColors.onSurfaceVariant)
                .padding(.bottom, 4)
                Spacer()
                Button {
                    if locationGranted { controller?.followLocation() } else { requestLocation(follow: true) }
                } label: {
                    Image(systemName: vm.myLocation != nil ? "location.fill" : "location")
                        .font(.system(size: 18))
                        .foregroundStyle(WaylineColors.primary)
                        .frame(width: 44, height: 44)
                        .background(WaylineColors.surface, in: RoundedRectangle(cornerRadius: 12))
                        .shadow(color: .black.opacity(0.2), radius: 3, y: 1)
                }
                .accessibilityLabel("Show my location")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)

            Group {
                if let directions {
                    RouteList(
                        directions: directions,
                        region: vm.region,
                        onSelect: { vm.selectJourney($0) },
                        onRetry: { vm.retryDirections() },
                        onUseMyLocation: locationGranted ? nil : { requestLocation(follow: false) }
                    )
                    .sheetBackground()
                    .reportHeight($sheetHeight)
                } else if let selected {
                    PlaceSheet(
                        place: selected,
                        detailsLoading: vm.detailsLoading,
                        departures: vm.departures,
                        departuresLoading: vm.departuresLoading,
                        departuresError: vm.departuresError,
                        hourZone: vm.hourZone(for: selected.point),
                        use24Hour: uses24HourClock(),
                        onDirections: {
                            if !locationGranted { requestLocation(follow: false) }
                            vm.startDirections(selected)
                        },
                        onClose: { vm.dismissPlace() }
                    )
                    .sheetBackground()
                    .reportHeight($sheetHeight)
                } else {
                    Color.clear.frame(height: 0).onAppear { sheetHeight = 0 }
                }
            }
        }
    }

    private func startLocation() {
        guard location == nil else { return }
        let updates = LocationUpdates(
            onLocation: { vm.onLocation($0) },
            onAuthorization: { granted in
                locationGranted = granted
                if !granted { followAfterGrant = false }
            }
        )
        location = updates
        locationGranted = updates.granted
        updates.start()
    }

    private func requestLocation(follow: Bool) {
        followAfterGrant = follow
        location?.request()
    }
}

private extension View {
    /// The rounded sheet the place and the routes sit on.
    func sheetBackground() -> some View {
        frame(maxWidth: .infinity)
            .background(
                UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24)
                    .fill(WaylineColors.surface)
                    .shadow(color: .black.opacity(0.18), radius: 8)
                    .ignoresSafeArea(edges: .bottom)
            )
    }
}

/// Whether the person's clock shows 24-hour times.
private func uses24HourClock() -> Bool {
    let format = DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current) ?? ""
    return !format.contains("a")
}
