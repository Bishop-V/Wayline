import SwiftUI
import WaylineCore

// Saved lists in the iOS app: kept on this device, the Save picker on a place, and the You tab's lists, nearby saved,
// recently saved, and searchable/filterable recent places. Mirrors android/app/.../ui/SavedListsUi.kt.

/// Keeps the saved lists on this device only, in the web app's shape.
final class SavedListStore {
    private let defaults: UserDefaults
    private let key = "wayline_saved_lists"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func load() -> SavedLists { SavedListRules.read(defaults.data(forKey: key)) }

    func save(_ state: SavedLists) { defaults.set(SavedListRules.encode(state), forKey: key) }
}

private let drawnIcons: [String: String] = [
    "heart": "heart.fill", "flag": "flag.fill", "luggage": "suitcase.fill", "bookmark": "bookmark.fill", "star": "star.fill",
    "utensils": "fork.knife", "coffee": "cup.and.saucer.fill", "house": "house.fill", "briefcase": "briefcase.fill",
    "camera": "camera.fill", "music": "music.note", "tree-pine": "tree.fill", "mountain": "mountain.2.fill",
    "shopping-bag": "bag.fill", "dumbbell": "dumbbell.fill", "plane": "airplane", "gift": "gift.fill",
    "book-open": "book.fill", "graduation-cap": "graduationcap.fill", "sparkles": "sparkles",
]

struct IconBadge: View {
    let iconName: String
    let colorHex: String
    var size: CGFloat = 34

    var body: some View {
        ZStack {
            Circle().fill(Color(UIColor.fromHex(colorHex) ?? UIColor(hex: 0x2F5FB3)))
            if let symbol = drawnIcons[iconName] {
                Image(systemName: symbol).font(.system(size: size / 2.2)).foregroundStyle(.white)
            } else {
                Text(iconName).font(.system(size: size / 2))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A list's icon on its colour, as the web app draws it: a drawn icon, or the list's emoji.
struct ListBadge: View {
    let list: SavedList
    var size: CGFloat = 34

    var body: some View {
        IconBadge(iconName: list.icon, colorHex: list.color, size: size)
    }
}

/// The You tab: the person's lists, saved places nearby, recently saved places, and searchable/filterable recent places.
struct YouTabContent: View {
    let lists: SavedLists
    let openList: SavedList?
    let recentPlaces: [RecentSearch]
    var referencePoint: LonLat? = nil
    /// How the lists sync with an account, for the list page's note.
    var syncMode: ListSyncMode = .off
    let expanded: Bool
    let onOpenList: (String?) -> Void
    let onNewList: (_ name: String, _ description: String, _ icon: String, _ color: String?) -> Void
    var onEditList: (_ id: String, _ name: String, _ description: String, _ icon: String, _ color: String) -> Void = { _, _, _, _, _ in }
    let onSetShown: (String, Bool) -> Void
    let onDeleteList: (String) -> Void
    let onRemovePlace: (String, Place) -> Void
    let onSelectPlace: (Place) -> Void
    let onChooseRecent: (RecentSearch) -> Void
    let onClearRecents: () -> Void

    @State private var creating = false
    @State private var editingList: SavedList?
    @State private var confirmClear = false
    @State private var confirmDelete = false
    @State private var recentFilter = RecentPlacesFilter()

    var body: some View {
        Group {
            if let openList {
                listContent(openList)
            } else {
                allLists
            }
        }
        .sheet(isPresented: $creating) {
            let customCount = lists.lists.filter { $0.starter == nil }.count
            let defaultColor = SavedListRules.listColors[customCount % SavedListRules.listColors.count]
            ListEditorSheet(
                title: "New list",
                confirmLabel: "Create",
                initialName: "",
                initialDescription: "",
                initialIcon: "bookmark",
                initialColor: defaultColor,
                onCancel: { creating = false },
                onSave: { name, description, icon, color in
                    creating = false
                    onNewList(name, description, icon, color)
                }
            )
        }
        .sheet(item: $editingList) { list in
            ListEditorSheet(
                title: "Edit list",
                confirmLabel: "Save",
                initialName: list.name,
                initialDescription: list.description,
                initialIcon: list.icon,
                initialColor: list.color,
                onCancel: { editingList = nil },
                onSave: { name, description, icon, color in
                    editingList = nil
                    onEditList(list.id, name, description, icon, color)
                }
            )
        }
    }

    private var allLists: some View {
        let nearby = referencePoint.map { SavedListRules.savedPlacesNearby(lists, from: $0) } ?? []
        let recentlySaved = SavedListRules.recentlySaved(lists)
        let categories = SavedListRules.recentPlaceCategories(recentPlaces)
        let areas = SavedListRules.recentPlaceAreas(recentPlaces)
        let filteredRecents = SavedListRules.filterRecentPlaces(recentPlaces, saved: lists, filter: recentFilter)

        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Your lists").font(.headline).foregroundStyle(WaylineColors.onSurface)
                Spacer()
                Button { creating = true } label: { Label("New list", systemImage: "plus") }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 4)
            if expanded {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(lists.lists) { list in
                            Button { onOpenList(list.id) } label: {
                                HStack(spacing: 14) {
                                    ListBadge(list: list)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(list.name).font(.body).foregroundStyle(WaylineColors.onSurface).lineLimit(1)
                                        Text(SavedListRules.summary(list)).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                                        if !list.description.isEmpty {
                                            Text(list.description)
                                                .font(.caption)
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
                        }
                        if !nearby.isEmpty {
                            Divider().padding(.vertical, 8)
                            NearbySavedSection(items: nearby, onSelectPlace: onSelectPlace)
                        }
                        if !recentlySaved.isEmpty {
                            Divider().padding(.vertical, 8)
                            RecentlySavedSection(items: recentlySaved, onSelectPlace: onSelectPlace)
                        }
                        Divider().padding(.vertical, 8)
                        HStack {
                            Text("Recent places").font(.headline).foregroundStyle(WaylineColors.onSurface)
                            Spacer()
                            if !recentPlaces.isEmpty { Button("Clear") { confirmClear = true } }
                        }
                        .padding(.horizontal, 20)
                        if recentPlaces.isEmpty {
                            Text("Places you open show here. They stay on this device.")
                                .font(.subheadline)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                                .padding(.horizontal, 20)
                                .padding(.vertical, 4)
                        } else {
                            RecentPlacesFilterBar(
                                filter: $recentFilter,
                                categories: categories,
                                areas: areas
                            )
                        }
                        if !recentPlaces.isEmpty && filteredRecents.isEmpty && recentFilter.isActive {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("No recent places match those filters.")
                                    .font(.subheadline)
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                                Button("Clear filters") { recentFilter = RecentPlacesFilter() }
                                    .font(.subheadline)
                            }
                            .padding(.horizontal, 20)
                            .padding(.vertical, 8)
                        }
                        ForEach(filteredRecents) { recent in
                            Button { onChooseRecent(recent) } label: {
                                HStack(spacing: 14) {
                                    Image(systemName: "clock.arrow.circlepath")
                                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(recent.query).font(.body).foregroundStyle(WaylineColors.onSurface).lineLimit(1)
                                        if let subtitle = recent.subtitle {
                                            Text(subtitle).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant).lineLimit(1)
                                        }
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 20)
                                .padding(.vertical, 10)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.bottom, 16)
                }
            }
        }
        .alert("Clear recent places?", isPresented: $confirmClear) {
            Button("Clear", role: .destructive, action: onClearRecents)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("They're removed from this device for good. Your recent searches go too.")
        }
    }

    private func listContent(_ list: SavedList) -> some View {
        let places = SavedListRules.places(list)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Button { onOpenList(nil) } label: { Image(systemName: "chevron.left") }
                    .accessibilityLabel("All lists")
                ListBadge(list: list, size: 28)
                Text(list.name).font(.headline).foregroundStyle(WaylineColors.onSurface).lineLimit(1)
                Spacer()
                Button { editingList = list } label: { Image(systemName: "pencil") }
                    .accessibilityLabel("Edit list")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(SavedListRules.summary(list) + (syncMode == .server ? " · synced to your account"
                        : syncMode == .private ? " · not syncing on this phone" : " · only on this device"))
                        .font(.subheadline)
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                        .padding(.horizontal, 20)
                    if syncMode != .off {
                        Text(syncMode == .server ? "Whoever runs this Wayline server could read your synced lists."
                             : "Private sync is on for your account. This phone can't unlock it yet, so your lists don't sync here.")
                            .font(.footnote)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 2)
                    }
                    if !list.description.isEmpty {
                        Text(list.description).font(.subheadline).padding(.horizontal, 20).padding(.vertical, 4)
                    }
                    Toggle("Show on map", isOn: Binding(get: { list.shown }, set: { onSetShown(list.id, $0) }))
                        .padding(.horizontal, 20)
                        .padding(.vertical, 4)
                    if list.starter == nil {
                        Button("Delete list", role: .destructive) { confirmDelete = true }
                            .padding(.horizontal, 20)
                            .padding(.vertical, 4)
                    }
                    Divider().padding(.vertical, 6)
                    if places.isEmpty {
                        Text("Use Save on a place to add it here.")
                            .font(.subheadline)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 8)
                    }
                    ForEach(places, id: \.id) { place in
                        HStack {
                            Button { onSelectPlace(place) } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(place.name).font(.body).foregroundStyle(WaylineColors.onSurface).lineLimit(1)
                                    if !place.subtitle.isEmpty {
                                        Text(place.subtitle).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant).lineLimit(1)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            Button { onRemovePlace(list.id, place) } label: { Image(systemName: "xmark") }
                                .accessibilityLabel("Remove \(place.name) from \(list.name)")
                        }
                        .padding(.horizontal, 20)
                        .padding(.vertical, 8)
                    }
                }
                .padding(.bottom, 12)
            }
        }
        .alert("Delete \(list.name)?", isPresented: $confirmDelete) {
            Button("Delete", role: .destructive) { onDeleteList(list.id) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Its places stay on any other lists.")
        }
    }
}

private struct NearbySavedSection: View {
    let items: [NearbySavedPlace]
    let onSelectPlace: (Place) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Saved places nearby").font(.headline).foregroundStyle(WaylineColors.onSurface)
                Spacer()
                Text("Within 25 km").font(.caption).foregroundStyle(WaylineColors.onSurfaceVariant)
            }
            .padding(.horizontal, 20)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(items) { item in
                        Button { onSelectPlace(item.place) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    IconBadge(iconName: item.listIcon, colorHex: item.listColor, size: 26)
                                    Text(Format.distance(item.distanceMetres))
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                                }
                                Text(item.place.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(WaylineColors.onSurface)
                                    .lineLimit(1)
                                Text(item.listName)
                                    .font(.caption)
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                                    .lineLimit(1)
                            }
                            .padding(12)
                            .frame(width: 172, alignment: .leading)
                            .background(WaylineColors.surfaceVariant.opacity(0.55), in: RoundedRectangle(cornerRadius: 16))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 20)
            }
        }
    }
}

private struct RecentlySavedSection: View {
    let items: [RecentlySavedPlace]
    let onSelectPlace: (Place) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Recently saved")
                .font(.headline)
                .foregroundStyle(WaylineColors.onSurface)
                .padding(.horizontal, 20)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(items) { item in
                        Button { onSelectPlace(item.place) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                IconBadge(iconName: item.listIcon, colorHex: item.listColor, size: 26)
                                Text(item.place.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(WaylineColors.onSurface)
                                    .lineLimit(1)
                                Text(item.listName)
                                    .font(.caption)
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                                    .lineLimit(1)
                            }
                            .padding(12)
                            .frame(width: 172, alignment: .leading)
                            .background(WaylineColors.surfaceVariant.opacity(0.55), in: RoundedRectangle(cornerRadius: 16))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 20)
            }
        }
    }
}

private struct RecentPlacesFilterBar: View {
    @Binding var filter: RecentPlacesFilter
    let categories: [String]
    let areas: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(WaylineColors.onSurfaceVariant)
                TextField("Search recent places", text: $filter.query)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if !filter.query.isEmpty {
                    Button { filter.query = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                    .accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(WaylineColors.surfaceVariant.opacity(0.6), in: Capsule())
            .padding(.horizontal, 20)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    filterChip("Saved", selected: filter.savedOnly) {
                        filter.savedOnly.toggle()
                    }
                    ForEach(categories, id: \.self) { cat in
                        let active = filter.category?.caseInsensitiveCompare(cat) == .orderedSame
                        filterChip(cat, selected: active) {
                            filter.category = active ? nil : cat
                        }
                    }
                    ForEach(areas, id: \.self) { area in
                        let active = filter.area?.caseInsensitiveCompare(area) == .orderedSame
                        filterChip(area, selected: active) {
                            filter.area = active ? nil : area
                        }
                    }
                    if filter.isActive {
                        Button("Clear") { filter = RecentPlacesFilter() }
                            .font(.subheadline)
                            .padding(.horizontal, 6)
                    }
                }
                .padding(.horizontal, 20)
            }
        }
        .padding(.vertical, 6)
    }

    private func filterChip(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(selected ? .semibold : .regular))
                .foregroundStyle(selected ? .white : WaylineColors.onSurface)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(selected ? WaylineColors.primary : WaylineColors.surfaceVariant.opacity(0.7), in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

private struct ListEditorSheet: View {
    let title: String
    let confirmLabel: String
    let onCancel: () -> Void
    let onSave: (_ name: String, _ description: String, _ icon: String, _ color: String) -> Void

    @State private var name: String
    @State private var description: String
    @State private var icon: String
    @State private var emojiInput: String
    @State private var color: String

    init(
        title: String,
        confirmLabel: String,
        initialName: String,
        initialDescription: String,
        initialIcon: String,
        initialColor: String,
        onCancel: @escaping () -> Void,
        onSave: @escaping (_ name: String, _ description: String, _ icon: String, _ color: String) -> Void
    ) {
        self.title = title
        self.confirmLabel = confirmLabel
        self.onCancel = onCancel
        self.onSave = onSave
        _name = State(initialValue: initialName)
        _description = State(initialValue: initialDescription)
        _icon = State(initialValue: initialIcon)
        _emojiInput = State(initialValue: SavedListRules.iconNames.contains(initialIcon) ? "" : initialIcon)
        _color = State(initialValue: initialColor)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack {
                        Spacer()
                        IconBadge(iconName: icon, colorHex: color, size: 52)
                        Spacer()
                    }
                    .listRowBackground(Color.clear)
                }
                Section("Details") {
                    TextField("List name", text: $name)
                    TextField("Description (optional)", text: $description, axis: .vertical)
                        .lineLimit(2...4)
                }
                Section("Icon") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(SavedListRules.iconOrder, id: \.self) { option in
                                let selected = icon == option
                                Button {
                                    icon = option
                                    emojiInput = ""
                                } label: {
                                    ZStack {
                                        Circle().fill(selected ? Color(UIColor.fromHex(color) ?? UIColor(hex: 0x2F5FB3)) : WaylineColors.surfaceVariant)
                                        if let symbol = drawnIcons[option] {
                                            Image(systemName: symbol)
                                                .font(.system(size: 16))
                                                .foregroundStyle(selected ? .white : WaylineColors.onSurfaceVariant)
                                        }
                                    }
                                    .frame(width: 36, height: 36)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(option)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    TextField("Or enter an emoji", text: $emojiInput)
                        .onChange(of: emojiInput) { _, raw in
                            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                            if SavedListRules.validIcon(trimmed) {
                                icon = trimmed
                            }
                        }
                }
                Section("Colour") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            ForEach(SavedListRules.pickerColors, id: \.self) { hex in
                                let selected = color.caseInsensitiveCompare(hex) == .orderedSame
                                Button { color = hex } label: {
                                    ZStack {
                                        Circle().fill(Color(UIColor.fromHex(hex) ?? UIColor(hex: 0x2F5FB3)))
                                        if selected {
                                            Image(systemName: "checkmark").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                                        }
                                    }
                                    .frame(width: 34, height: 34)
                                    .overlay(
                                        Circle().stroke(selected ? WaylineColors.onSurface : Color.clear, lineWidth: 2)
                                    )
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(hex)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onCancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(confirmLabel) { onSave(name, description, icon, color) }
                        .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Save on a place: every list with a tick where the place is, and a way to make a new list for it.
struct SavePickerSheet: View {
    let place: Place
    let lists: SavedLists
    let onToggle: (String) -> Void
    let onNewList: (String) -> Void
    let onDone: () -> Void

    @State private var newName = ""

    var body: some View {
        NavigationStack {
            List {
                ForEach(lists.lists) { list in
                    let on = SavedListRules.inList(list, place)
                    Button { onToggle(list.id) } label: {
                        HStack(spacing: 12) {
                            ListBadge(list: list, size: 30)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(list.name).foregroundStyle(WaylineColors.onSurface)
                                Text("Private").font(.caption).foregroundStyle(WaylineColors.onSurfaceVariant)
                            }
                            Spacer()
                            Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(on ? Color.accentColor : WaylineColors.onSurfaceVariant)
                        }
                    }
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
                Section("New list") {
                    TextField("New list name", text: $newName)
                    Button("Create and save") {
                        onNewList(newName)
                        newName = ""
                    }
                    .disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .navigationTitle("Save to a list")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: onDone) } }
        }
    }
}
