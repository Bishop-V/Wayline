import SwiftUI
import WaylineCore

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
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 0) {
            if open {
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

struct SearchResults: View {
    let results: [Place]
    let searching: Bool
    let error: String?
    let offerMyLocation: Bool
    let onChoose: (Place) -> Void
    let onChooseMyLocation: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            if searching { ProgressView().progressViewStyle(.linear) }
            List {
                if offerMyLocation {
                    ResultRow(icon: "location", title: "Your location", subtitle: nil, action: onChooseMyLocation)
                }
                ForEach(results) { place in
                    let icon = place.kind == "station" || place.kind == "stop" ? "tram" : "mappin"
                    ResultRow(icon: icon, title: place.name, subtitle: place.subtitle.isEmpty ? nil : place.subtitle) { onChoose(place) }
                }
                if let error, !searching {
                    Text(error).foregroundStyle(WaylineColors.onSurfaceVariant)
                }
            }
            .listStyle(.plain)
        }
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
