import SwiftUI
import WaylineCore

struct HomeBottomBar: View {
    let selected: HomeTab
    let onSelect: (HomeTab) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(HomeTab.allCases, id: \.self) { tab in
                let isSelected = tab == selected
                Button {
                    onSelect(tab)
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: iconName(tab, selected: isSelected))
                            .font(.system(size: 20))
                        Text(tab.title)
                            .font(.caption)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .foregroundStyle(isSelected ? WaylineColors.primary : WaylineColors.onSurfaceVariant)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
        .padding(.horizontal, 8)
        .background(
            WaylineColors.surface
                .shadow(color: .black.opacity(0.08), radius: 2, y: -1)
                .ignoresSafeArea(edges: .bottom)
        )
    }

    private func iconName(_ tab: HomeTab, selected: Bool) -> String {
        switch tab {
        case .explore: return selected ? "safari.fill" : "safari"
        case .you: return selected ? "bookmark.fill" : "bookmark"
        case .contribute: return selected ? "plus.circle.fill" : "plus.circle"
        }
    }
}

struct DraggableSheetContainer<Header: View, Content: View>: View {
    let detent: SheetDetent
    let availableHeight: CGFloat
    var minHeight: CGFloat = 96
    var ignoresBottomSafeArea: Bool = false
    let onDetentChange: (SheetDetent) -> Void
    @ViewBuilder let header: () -> Header
    @ViewBuilder let content: () -> Content

    @GestureState private var dragTranslation: CGFloat = 0

    private var targetHeight: CGFloat {
        max(minHeight, availableHeight * CGFloat(detent.fraction))
    }

    private var currentHeight: CGFloat {
        let maxHeight = max(minHeight, availableHeight * CGFloat(SheetDetent.full.fraction))
        return min(max(targetHeight - dragTranslation, minHeight), maxHeight)
    }

    private var handleLabel: String {
        switch detent {
        case .small: return "Expand sheet"
        case .half: return "Expand sheet to full height"
        case .full: return "Collapse sheet"
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                Button {
                    withAnimation(.easeInOut(duration: 0.22)) {
                        onDetentChange(detent.nextAccessibilityStop())
                    }
                } label: {
                    Capsule()
                        .fill(WaylineColors.onSurfaceVariant.opacity(0.35))
                        .frame(width: 36, height: 4)
                        .padding(.top, 10)
                        .padding(.bottom, 8)
                        .frame(maxWidth: .infinity)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(handleLabel)
                header()
            }
            // Before the handle button's own tap. Measured on the screen, since the handle moves along with the finger.
            .highPriorityGesture(
                DragGesture(minimumDistance: 6, coordinateSpace: .global)
                    .updating($dragTranslation) { value, state, _ in
                        state = value.translation.height
                    }
                    .onEnded { value in
                        let height = max(1, availableHeight)
                        let finalFraction = Double((targetHeight - value.translation.height) / height)
                        let upwardVelocity = Double(-(value.predictedEndTranslation.height - value.translation.height) / height) * 2.0
                        let snapped = SheetDetent.snap(current: detent, fraction: finalFraction, velocityFractionPerSec: upwardVelocity)
                        withAnimation(.easeInOut(duration: 0.22)) {
                            onDetentChange(snapped)
                        }
                    }
            )
            content()
        }
        .frame(maxWidth: .infinity)
        .frame(height: currentHeight, alignment: .top)
        .background {
            if ignoresBottomSafeArea {
                UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24)
                    .fill(WaylineColors.surface)
                    .shadow(color: .black.opacity(0.18), radius: 8)
                    .ignoresSafeArea(edges: .bottom)
            } else {
                UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24)
                    .fill(WaylineColors.surface)
                    .shadow(color: .black.opacity(0.18), radius: 8)
            }
        }
        .clipped()
    }
}

struct DraggableHomeSheet: View {
    let tab: HomeTab
    let detent: SheetDetent
    let nearbyPlaces: [Place]
    let nearbyLoading: Bool
    let nearbyError: String?
    let availableHeight: CGFloat
    let onDetentChange: (SheetDetent) -> Void
    let onSelectPlace: (Place) -> Void
    let onRetryNearby: () -> Void
    /// The You tab's lists and recent places.
    var youContent: AnyView? = nil
    /// The Contribute tab's OSM account, actions and quick questions.
    var contributeContent: AnyView? = nil

    var body: some View {
        DraggableSheetContainer(
            detent: detent,
            availableHeight: availableHeight,
            minHeight: 96,
            onDetentChange: onDetentChange,
            header: { EmptyView() },
            content: {
                switch tab {
                case .explore:
                    exploreContent
                case .you:
                    if let youContent {
                        youContent
                    } else {
                        emptyContent(title: "You", body: "Saved lists and recent places will appear here.")
                    }
                case .contribute:
                    if let contributeContent {
                        contributeContent
                    } else {
                        emptyContent(title: "Contribute", body: "Suggest place edits and add missing places to OpenStreetMap here.")
                    }
                }
            }
        )
    }

    private var exploreContent: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Explore")
                .font(.headline)
                .foregroundStyle(WaylineColors.onSurface)
                .padding(.horizontal, 20)
                .padding(.vertical, 4)

            if detent != .small {
                Text("Places nearby")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                    .padding(.horizontal, 20)
                    .padding(.top, 8)
                    .padding(.bottom, 4)

                if nearbyLoading {
                    ProgressView()
                        .progressViewStyle(.linear)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 6)
                }

                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(nearbyPlaces) { place in
                            let icon = place.kind == "station" || place.kind == "stop" ? "tram" : "mappin"
                            Button { onSelectPlace(place) } label: {
                                HStack(spacing: 14) {
                                    Image(systemName: icon)
                                        .font(.system(size: 15))
                                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                                        .frame(width: 34, height: 34)
                                        .background(WaylineColors.surfaceVariant, in: Circle())
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(place.name)
                                            .font(.body)
                                            .foregroundStyle(WaylineColors.onSurface)
                                            .lineLimit(1)
                                        if !place.subtitle.isEmpty {
                                            Text(place.subtitle)
                                                .font(.subheadline)
                                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                                                .lineLimit(1)
                                        }
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 20)
                                .padding(.vertical, 10)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            Divider().padding(.leading, 68)
                        }

                        if let nearbyError, !nearbyLoading {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(nearbyError)
                                    .font(.subheadline)
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                                Button("Try again", action: onRetryNearby)
                                    .font(.subheadline.weight(.medium))
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 12)
                        } else if nearbyPlaces.isEmpty && !nearbyLoading {
                            Text("Pan the map to discover nearby places.")
                                .font(.subheadline)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 20)
                                .padding(.vertical, 12)
                        }
                    }
                    .padding(.bottom, 12)
                }
            }
        }
    }

    private func emptyContent(title: String, body: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.headline)
                .foregroundStyle(WaylineColors.onSurface)
            Text(body)
                .font(.subheadline)
                .foregroundStyle(WaylineColors.onSurfaceVariant)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.vertical, 4)
    }
}

struct AccountInfoSheet: View {
    let serverUrl: String
    let regionName: String
    let offlineAreaCount: Int
    let onOpenOfflineAreas: () -> Void
    let onClose: () -> Void
    /// Signing in to sync saved lists.
    var accountContent: AnyView? = nil

    var body: some View {
        NavigationStack {
            List {
                if let accountContent { accountContent }
                Section("Server") {
                    Text(serverUrl)
                        .font(.body)
                        .textSelection(.enabled)
                }
                Section("Region") {
                    Text(regionName)
                        .font(.body)
                }
                Section {
                    Button(action: onOpenOfflineAreas) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Offline areas")
                                    .foregroundStyle(WaylineColors.onSurface)
                                Text(
                                    offlineAreaCount == 0
                                        ? "Download an area to browse and search offline"
                                        : offlineAreaCount == 1
                                            ? "1 area downloaded"
                                            : "\(offlineAreaCount) areas downloaded"
                                )
                                .font(.caption)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                            }
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                    }
                }
            }
            .navigationTitle("Account and settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", action: onClose)
                }
            }
        }
        .presentationDetents([.medium])
    }
}
