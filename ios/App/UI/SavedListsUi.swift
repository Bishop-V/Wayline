import SwiftUI
import WaylineCore

// Saved lists in the iOS app: kept on this device, the Save picker on a place, and the You tab's lists and recent
// places. Mirrors android/app/.../ui/SavedListsUi.kt.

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

/// A list's icon on its colour, as the web app draws it: a drawn icon, or the list's emoji.
struct ListBadge: View {
    let list: SavedList
    var size: CGFloat = 34

    var body: some View {
        ZStack {
            Circle().fill(Color(UIColor.fromHex(list.color) ?? UIColor(hex: 0x2F5FB3)))
            if let symbol = drawnIcons[list.icon] {
                Image(systemName: symbol).font(.system(size: size / 2.2)).foregroundStyle(.white)
            } else {
                Text(list.icon).font(.system(size: size / 2))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The You tab: the person's lists and their recent places. Opening a list shows its places, which the map shows too.
struct YouTabContent: View {
    let lists: SavedLists
    let openList: SavedList?
    let recentPlaces: [RecentSearch]
    /// How the lists sync with an account, for the list page's note.
    var syncMode: ListSyncMode = .off
    let expanded: Bool
    let onOpenList: (String?) -> Void
    let onNewList: (String) -> Void
    let onSetShown: (String, Bool) -> Void
    let onDeleteList: (String) -> Void
    let onRemovePlace: (String, Place) -> Void
    let onSelectPlace: (Place) -> Void
    let onChooseRecent: (RecentSearch) -> Void
    let onClearRecents: () -> Void

    @State private var naming = false
    @State private var newName = ""
    @State private var confirmClear = false
    @State private var confirmDelete = false

    var body: some View {
        if let openList {
            listContent(openList)
        } else {
            allLists
        }
    }

    private var allLists: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Your lists").font(.headline).foregroundStyle(WaylineColors.onSurface)
                Spacer()
                Button { newName = ""; naming = true } label: { Label("New list", systemImage: "plus") }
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
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 20)
                                .padding(.vertical, 10)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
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
                        }
                        ForEach(recentPlaces) { recent in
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
                    .padding(.bottom, 12)
                }
            }
        }
        .alert("New list", isPresented: $naming) {
            TextField("List name", text: $newName)
            Button("Create") { onNewList(newName) }
            Button("Cancel", role: .cancel) {}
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
