import SwiftUI
import WaylineCore

/// On-device storage for recent searches. Recent searches never leave the device.
final class RecentSearchStore {
    private let defaults: UserDefaults
    private let key = "wayline_recent_searches"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func load() -> [RecentSearch] {
        RecentSearches.decode(defaults.string(forKey: key))
    }

    func save(_ items: [RecentSearch]) {
        defaults.set(RecentSearches.encode(items), forKey: key)
    }
}

struct SearchBar: View {
    let query: String
    let open: Bool
    let placeholder: String
    let onQueryChange: (String) -> Void
    let onOpen: () -> Void
    let onBack: () -> Void
    let onClear: () -> Void
    let onSubmit: () -> Void
    var onAccount: (() -> Void)? = nil
    var showBack: Bool? = nil
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 0) {
            if showBack ?? open {
                Button(action: onBack) {
                    Image(systemName: "chevron.backward").frame(width: 48, height: 48)
                }
                .accessibilityLabel("Back")
                .foregroundStyle(WaylineColors.onSurface)
            } else {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                    .padding(.leading, 16)
                    .padding(.trailing, 12)
                    .accessibilityHidden(true)
            }
            TextField(placeholder, text: Binding(get: { query }, set: { if $0 != query { onQueryChange($0) } }))
                .focused($focused)
                .submitLabel(.search)
                .onSubmit(onSubmit)
                .autocorrectionDisabled()
                .foregroundStyle(WaylineColors.onSurface)
            if !query.isEmpty {
                Button(action: onClear) {
                    Image(systemName: "xmark").frame(width: 48, height: 48)
                }
                .accessibilityLabel("Clear search")
                .foregroundStyle(WaylineColors.onSurfaceVariant)
            } else if !open, let onAccount {
                Button(action: onAccount) {
                    Image(systemName: "person.circle")
                        .font(.system(size: 22))
                        .frame(width: 48, height: 48)
                }
                .accessibilityLabel("Account and settings")
                .foregroundStyle(WaylineColors.onSurfaceVariant)
            } else {
                Spacer().frame(width: 12)
            }
        }
        .frame(minHeight: 52)
        .background(WaylineColors.surface, in: Capsule())
        .shadow(color: .black.opacity(open ? 0 : 0.18), radius: 4, y: 2)
        .onChange(of: focused) { _, isFocused in
            if isFocused && !open { onOpen() }
        }
        .onChange(of: open) { _, isOpen in
            focused = isOpen
        }
    }
}

private func categoryIcon(_ id: String) -> String {
    switch id {
    case "food": return "fork.knife"
    case "coffee": return "cup.and.saucer"
    case "parks": return "tree"
    case "transit": return "tram"
    default: return "mappin"
    }
}

struct CategoryChips: View {
    let activeCategoryId: String?
    let onSelect: (QuickCategory) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(QuickCategories.all, id: \.id) { category in
                    let selected = category.id == activeCategoryId
                    Button { onSelect(category) } label: {
                        Label(category.title, systemImage: categoryIcon(category.id))
                            .font(.subheadline)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .foregroundStyle(selected ? WaylineColors.onPrimaryContainer : WaylineColors.onSurface)
                            .background(selected ? WaylineColors.primaryContainer : WaylineColors.surface, in: Capsule())
                            .shadow(color: .black.opacity(0.15), radius: 2, y: 1)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
        }
    }
}

/// Full-screen search page with on-device recent searches and live suggestions while typing.
struct SearchResults: View {
    let query: String
    let results: [Place]
    let recentSearches: [RecentSearch]
    let searching: Bool
    let error: String?
    let offerMyLocation: Bool
    let onChoose: (Place) -> Void
    let onChooseRecent: (RecentSearch) -> Void
    let onRemoveRecent: (String) -> Void
    let onClearRecents: () -> Void
    let onChooseMyLocation: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            if searching { ProgressView().progressViewStyle(.linear) }
            List {
                if offerMyLocation {
                    ResultRow(icon: "location", title: "Your location", subtitle: nil, action: onChooseMyLocation)
                }
                if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !recentSearches.isEmpty {
                    Section {
                        ForEach(recentSearches) { recent in
                            HStack(spacing: 12) {
                                Button { onChooseRecent(recent) } label: {
                                    HStack(spacing: 16) {
                                        Image(systemName: "clock.arrow.circlepath")
                                            .font(.system(size: 16))
                                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                                            .frame(width: 36, height: 36)
                                            .background(WaylineColors.surfaceVariant, in: Circle())
                                            .accessibilityHidden(true)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(recent.query).lineLimit(1).foregroundStyle(WaylineColors.onSurface)
                                            if let subtitle = recent.subtitle, !subtitle.isEmpty {
                                                Text(subtitle).font(.subheadline).lineLimit(1).foregroundStyle(WaylineColors.onSurfaceVariant)
                                            }
                                        }
                                        Spacer(minLength: 0)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                Button { onRemoveRecent(recent.id) } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 14))
                                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                                        .frame(width: 36, height: 36)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Remove recent search")
                            }
                        }
                    } header: {
                        HStack {
                            Text("Recent searches")
                            Spacer()
                            Button("Clear all", action: onClearRecents)
                                .font(.subheadline)
                                .textCase(nil)
                        }
                    }
                }
                ForEach(results) { place in
                    let icon = place.kind == "station" || place.kind == "stop" ? "tram" : "mappin"
                    let subtitle = [place.subtitle.isEmpty ? nil : place.subtitle, place.foundWorldwide ? "Worldwide" : nil]
                        .compactMap { $0 }
                        .joined(separator: " · ")
                    ResultRow(icon: icon, title: place.name, subtitle: subtitle.isEmpty ? nil : subtitle) { onChoose(place) }
                }
                if let error, !searching {
                    Text(error).foregroundStyle(WaylineColors.onSurfaceVariant)
                }
            }
            .listStyle(.plain)
        }
    }
}

/// Floating button shown when the map moves after a search.
struct SearchThisAreaButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("Search this area", systemImage: "arrow.clockwise")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(WaylineColors.primary)
                .padding(.horizontal, 16)
                .padding(.vertical, 9)
                .background(WaylineColors.surface, in: Capsule())
                .shadow(color: .black.opacity(0.18), radius: 4, y: 2)
        }
        .buttonStyle(.plain)
    }
}

/// Bottom results list sheet with filter chips for open now, rating, price, and category.
struct SearchResultsSheet: View {
    let title: String
    let allResults: [Place]
    let filteredResults: [Place]
    let filter: SearchFilter
    let loading: Bool
    let error: String?
    var detent: SheetDetent = .half
    var availableHeight: CGFloat = 640
    var onDetentChange: (SheetDetent) -> Void = { _ in }
    let onToggleOpenNow: () -> Void
    let onCycleRating: () -> Void
    let onCyclePrice: () -> Void
    let onToggleCategory: (String) -> Void
    let onClearFilters: () -> Void
    let onChoose: (Place) -> Void
    let onClose: () -> Void

    var body: some View {
        let availablePrices = SearchFilter.availablePrices(allResults)
        let showRating = SearchFilter.hasRatings(allResults)
        let categories = SearchFilter.availableCategories(allResults)

        DraggableSheetContainer(
            detent: detent,
            availableHeight: availableHeight,
            minHeight: 148,
            ignoresBottomSafeArea: true,
            onDetentChange: onDetentChange,
            header: {
                VStack(alignment: .leading, spacing: 0) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(title).font(.headline).lineLimit(1).foregroundStyle(WaylineColors.onSurface)
                            Text(filteredResults.count == 1 ? "1 result" : "\(filteredResults.count) results")
                                .font(.caption)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                        Spacer()
                        Button(action: onClose) {
                            Image(systemName: "xmark").frame(width: 40, height: 40)
                        }
                        .accessibilityLabel("Close results")
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 4)

                    if loading {
                        ProgressView().progressViewStyle(.linear).padding(.horizontal, 20).padding(.vertical, 4)
                    }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            SearchFilterChip(label: "Open now", systemImage: "clock", selected: filter.openNow, action: onToggleOpenNow)
                            if showRating {
                                let ratingLabel = filter.minRating.map { value in
                                    let raw = String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), value)
                                    return (raw.hasSuffix(".0") ? String(raw.dropLast(2)) : raw) + "+"
                                } ?? "Rating"
                                SearchFilterChip(label: ratingLabel, systemImage: "star", selected: filter.minRating != nil, action: onCycleRating)
                            }
                            if !availablePrices.isEmpty {
                                let priceLabel = filter.maxPrice.map { String(repeating: "$", count: $0) } ?? "Price"
                                SearchFilterChip(label: priceLabel, systemImage: nil, selected: filter.maxPrice != nil, action: onCyclePrice)
                            }
                            ForEach(categories, id: \.self) { kind in
                                let pretty = kind == "cafe" ? "Café" : kind.replacingOccurrences(of: "_", with: " ").capitalized
                                SearchFilterChip(
                                    label: pretty,
                                    systemImage: nil,
                                    selected: filter.category?.caseInsensitiveCompare(kind) == .orderedSame
                                ) { onToggleCategory(kind) }
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 6)
                    }
                }
            },
            content: {
                if detent != .small {
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(filteredResults) { place in
                                let icon = place.kind == "station" || place.kind == "stop" ? "tram" : "mappin"
                                let ratingText = place.rating.map { String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), $0) }
                                let priceText = place.priceLevel.map { String(repeating: "$", count: $0) }
                                let subtitle = [
                                    place.subtitle.isEmpty ? nil : place.subtitle,
                                    ratingText,
                                    priceText,
                                    place.foundWorldwide ? "Worldwide" : nil,
                                ].compactMap { $0 }.joined(separator: " · ")
                                ResultRow(icon: icon, title: place.name, subtitle: subtitle.isEmpty ? nil : subtitle) { onChoose(place) }
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 10)
                                Divider().overlay(WaylineColors.outlineVariant)
                            }
                            if !loading && filteredResults.isEmpty {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(error ?? "No matching places found.")
                                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                                    if !filter.isEmpty {
                                        Button("Clear filters", action: onClearFilters)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 20)
                                .padding(.vertical, 16)
                            }
                        }
                        .padding(.bottom, 16)
                    }
                    .frame(maxHeight: .infinity)
                }
            }
        )
    }
}

private struct SearchFilterChip: View {
    let label: String
    let systemImage: String?
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let systemImage {
                    Image(systemName: systemImage).font(.system(size: 12))
                }
                Text(label).font(.subheadline)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .foregroundStyle(selected ? WaylineColors.onPrimaryContainer : WaylineColors.onSurface)
            .background(selected ? WaylineColors.primaryContainer : WaylineColors.surface, in: Capsule())
            .overlay(Capsule().stroke(selected ? Color.clear : WaylineColors.outline))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct ResultRow: View {
    let icon: String
    let title: String
    let subtitle: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 16) {
                Image(systemName: icon)
                    .font(.system(size: 16))
                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                    .frame(width: 36, height: 36)
                    .background(WaylineColors.surfaceVariant, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).lineLimit(1).foregroundStyle(WaylineColors.onSurface)
                    if let subtitle {
                        Text(subtitle).font(.subheadline).lineLimit(1).foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
