import Security
import SwiftUI
import WaylineCore

struct PendingOsmAuth: Codable, Equatable {
    var state: String
    var verifier: String
    var server: String
}

/// Keeps the OpenStreetMap OAuth token and pending PKCE state in the Keychain.
/// Answered question IDs and the test-server toggle stay in UserDefaults.
final class OsmSessionStore {
    private let service = "io.github.bishop-v.wayline.osm"
    private let defaults: UserDefaults
    private let testServerKey = "wayline_osm_use_test_server"
    private let handledKey = "wayline_osm_handled_ids"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private func query(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private func read<T: Decodable>(_ type: T.Type, account: String) -> T? {
        var search = query(account: account)
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return try? JSONDecoder().decode(type, from: data)
    }

    private func write<T: Encodable>(_ value: T?, account: String) {
        SecItemDelete(query(account: account) as CFDictionary)
        guard let value, let data = try? JSONEncoder().encode(value) else { return }
        var add = query(account: account)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    func loadSession() -> OsmSession? { read(OsmSession.self, account: "session") }
    func saveSession(_ session: OsmSession?) { write(session, account: "session") }
    func loadPendingAuth() -> PendingOsmAuth? { read(PendingOsmAuth.self, account: "pending") }
    func savePendingAuth(_ pending: PendingOsmAuth?) { write(pending, account: "pending") }

    func loadUseTestServer() -> Bool { defaults.bool(forKey: testServerKey) }
    func saveUseTestServer(_ enabled: Bool) { defaults.set(enabled, forKey: testServerKey) }

    func loadHandledOsmIds() -> Set<String> {
        Set(defaults.stringArray(forKey: handledKey) ?? [])
    }

    func markHandled(_ osmId: String) {
        var list = defaults.stringArray(forKey: handledKey) ?? []
        list.removeAll { $0 == osmId }
        list.append(osmId)
        if list.count > 2000 { list = Array(list.suffix(2000)) }
        defaults.set(list, forKey: handledKey)
    }
}

/// Content for the Contribute tab inside the draggable home sheet.
struct ContributeTabContent: View {
    let session: OsmSession?
    let useTestServer: Bool
    let loginAvailable: Bool
    let busy: Bool
    let nearbyQuestions: [(place: Place, question: PlaceQuestion)]
    let expanded: Bool
    let onSignIn: () -> Void
    let onSignOut: () -> Void
    let onToggleTestServer: (Bool) -> Void
    let onAddPlace: () -> Void
    let onLeaveNote: () -> Void
    let onAnswerChoice: (Place, PlaceQuestion, PlaceQuestionChoice) -> Void
    let onDismissQuestion: (PlaceQuestion) -> Void
    let onOpenPlace: (Place) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Contribute")
                        .font(.headline)
                        .foregroundStyle(WaylineColors.onSurface)
                    Spacer()
                    if useTestServer {
                        Text("Test server")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(WaylineColors.error.opacity(0.15), in: Capsule())
                            .foregroundStyle(WaylineColors.error)
                    }
                }
                if expanded {
                    HStack(spacing: 8) {
                        Button(action: onAddPlace) {
                            Label("Add place", systemImage: "mappin.and.ellipse")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        Button(action: onLeaveNote) {
                            Label("Leave note", systemImage: "note.text.badge.plus")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        if let session {
                            HStack(spacing: 8) {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundStyle(WaylineColors.primary)
                                Text("Signed in to OpenStreetMap as \(session.userName)")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(WaylineColors.onSurface)
                                Spacer()
                                Button("Sign out", action: onSignOut)
                                    .font(.subheadline)
                                    .disabled(busy)
                            }
                        } else {
                            Text("Sign in with OpenStreetMap to save edits directly, or leave a public note without signing in.")
                                .font(.caption)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                            if loginAvailable {
                                Button("Sign in with OpenStreetMap", action: onSignIn)
                                    .buttonStyle(.bordered)
                                    .buttonBorderShape(.capsule)
                                    .disabled(busy)
                            } else {
                                Text("OpenStreetMap sign-in is not configured for this server.")
                                    .font(.caption)
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                            }
                        }
                        Toggle(isOn: Binding(get: { useTestServer }, set: { onToggleTestServer($0) })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Use OpenStreetMap test server").font(.caption.weight(.medium))
                                Text("Edits go to master.apis.dev.openstreetmap.org")
                                    .font(.caption2)
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                            }
                        }
                        .disabled(busy)
                    }
                    .padding(14)
                    .background(WaylineColors.surfaceVariant.opacity(0.55), in: RoundedRectangle(cornerRadius: 14))

                    if !nearbyQuestions.isEmpty {
                        Text("Quick questions nearby")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                        ForEach(nearbyQuestions, id: \.question.osmId) { item in
                            PlaceQuestionCard(
                                question: item.question,
                                signedIn: session != nil,
                                busy: busy,
                                subtitle: item.place.subtitle.isEmpty ? nil : item.place.subtitle,
                                onHeaderTap: { onOpenPlace(item.place) },
                                onChoose: { onAnswerChoice(item.place, item.question, $0) },
                                onDismiss: { onDismissQuestion(item.question) }
                            )
                        }
                    } else {
                        Text("Open a place or pan the map to find places that need opening hours or accessibility details.")
                            .font(.subheadline)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 16)
        }
    }
}

/// One quiet question about a place, with inline confirmation before saving or sending a note.
struct PlaceQuestionCard: View {
    let question: PlaceQuestion
    let signedIn: Bool
    let busy: Bool
    var subtitle: String? = nil
    var onHeaderTap: (() -> Void)? = nil
    let onChoose: (PlaceQuestionChoice) -> Void
    let onDismiss: () -> Void

    @State private var pendingChoice: PlaceQuestionChoice?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(question.prompt)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(WaylineColors.onSurface)
                    if let subtitle {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture { onHeaderTap?() }
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13))
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                        .frame(width: 28, height: 28)
                }
                .accessibilityLabel("Don't ask about this place again")
            }

            if let confirm = pendingChoice {
                let savesDirect = signedIn && !confirm.tagChanges.isEmpty
                Text(
                    savesDirect
                        ? "Save this answer straight to OpenStreetMap?"
                        : "Leave a public note so local mappers can update OpenStreetMap?"
                )
                .font(.caption)
                .foregroundStyle(WaylineColors.onSurfaceVariant)
                HStack(spacing: 8) {
                    Button(savesDirect ? "Save" : "Send note") {
                        pendingChoice = nil
                        onChoose(confirm)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .disabled(busy)
                    Button("Cancel") { pendingChoice = nil }
                        .font(.subheadline)
                }
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(question.choices) { choice in
                            Button(choice.label) {
                                if choice.opensHoursEditor { onChoose(choice) }
                                else { pendingChoice = choice }
                            }
                            .buttonStyle(.bordered)
                            .buttonBorderShape(.capsule)
                            .disabled(busy)
                        }
                    }
                }
            }
        }
        .padding(12)
        .background(WaylineColors.surfaceVariant.opacity(0.55), in: RoundedRectangle(cornerRadius: 14))
    }
}

/// Modal sheet for Suggest an edit (when signed in) or leaving a public note.
struct SuggestEditSheet: View {
    let place: Place
    let session: OsmSession?
    let loaded: LoadedOsmElement?
    let loading: Bool
    let saving: Bool
    let error: String?
    let loginAvailable: Bool
    let initialNoteText: String
    let useTestServer: Bool
    let onSignIn: () -> Void
    let onSaveEdit: (PlaceEditDraft) -> Void
    let onSendNote: (String) -> Void
    let onDismiss: () -> Void

    @State private var noteMode = false
    @State private var draft = PlaceEditDraft()
    @State private var noteBody = ""
    @State private var urlError: String?

    var body: some View {
        NavigationStack {
            Form {
                if useTestServer {
                    Text("Using OpenStreetMap test server (master.apis.dev.openstreetmap.org).")
                        .font(.caption)
                        .foregroundStyle(WaylineColors.error)
                }
                if let error {
                    Text(error).font(.caption).foregroundStyle(WaylineColors.error)
                }
                if session == nil && loginAvailable {
                    Button("Sign in with OpenStreetMap to edit directly", action: onSignIn)
                }
                if noteMode || session == nil {
                    Section("Public note for \(place.name)") {
                        TextField("What needs fixing?", text: $noteBody, axis: .vertical)
                            .lineLimit(3...6)
                        Text("Notes are public on OpenStreetMap so local mappers can update the map.")
                            .font(.caption)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                    Section {
                        Button("Send note") { onSendNote(noteBody) }
                            .disabled(saving || noteBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        if session != nil {
                            Button("Edit directly") { noteMode = false }
                        }
                    }
                } else if loading {
                    ProgressView("Loading current OpenStreetMap details…")
                } else {
                    let baseTags = loaded?.tags ?? [:]
                    let changes = OsmEditRules.buildEditTagChanges(currentTags: baseTags, draft: draft)
                    let diffs = OsmChangeBuilder.tagDifferences(current: baseTags, changes: changes)

                    Section("Details") {
                        TextField("Name", text: $draft.name)
                        TextField("Also known as", text: $draft.altName)
                        TextField("Opening hours (e.g. Mo-Fr 09:00-17:00)", text: $draft.openingHours)
                        TextField("Phone", text: $draft.phone)
                            .keyboardType(.phonePad)
                        TextField("Website (https://...)", text: $draft.website)
                            .keyboardType(.URL)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                        if OsmEditRules.isFoodOrDrink(baseTags) || baseTags["website:menu"] != nil {
                            TextField("Menu link (https://...)", text: $draft.menuUrl)
                                .keyboardType(.URL)
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)
                        }
                    }

                    Section("Accessibility & features") {
                        Picker("Step-free entry", selection: $draft.wheelchair) {
                            Text("Not sure").tag("")
                            Text("Yes").tag("yes")
                            Text("Partly").tag("limited")
                            Text("No").tag("no")
                        }
                        if OsmEditRules.isFoodOrDrink(baseTags) {
                            Picker("Outdoor seating", selection: $draft.outdoorSeating) {
                                Text("Not sure").tag("")
                                Text("Yes").tag("yes")
                                Text("No").tag("no")
                            }
                            Picker("Wi-Fi", selection: $draft.internetAccess) {
                                Text("Not sure").tag("")
                                Text("Yes").tag("wlan")
                                Text("No").tag("no")
                            }
                            Picker("Takeaway", selection: $draft.takeaway) {
                                Text("Not sure").tag("")
                                Text("Yes").tag("yes")
                                Text("No").tag("no")
                            }
                        }
                    }

                    if !diffs.isEmpty {
                        Section("Changes to upload") {
                            ForEach(diffs, id: \.key) { d in
                                Text("\(d.key): \(d.from ?? "(empty)") → \(d.to ?? "(removed)")")
                                    .font(.caption)
                            }
                        }
                    }

                    Section("Describe your change") {
                        Toggle("I've been here and seen it myself", isOn: $draft.survey)
                        TextField("Required (e.g. Updated hours from sign)", text: $draft.comment)
                        if let urlError {
                            Text(urlError).font(.caption).foregroundStyle(WaylineColors.error)
                        }
                    }

                    Section {
                        Button("Save to OpenStreetMap") {
                            if let err = OsmEditRules.validateWebsiteUrl(draft.website, label: "website")
                                ?? OsmEditRules.validateWebsiteUrl(draft.menuUrl, label: "menu") {
                                urlError = err
                            } else {
                                onSaveEdit(draft)
                            }
                        }
                        .disabled(saving || diffs.isEmpty || draft.comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        Button("Leave a public note instead") { noteMode = true }
                    }
                }
            }
            .navigationTitle(noteMode || session == nil ? "Leave a note" : "Suggest an edit")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onDismiss) }
            }
        }
        .onAppear {
            noteMode = session == nil
            noteBody = initialNoteText
            if let loaded {
                draft = OsmEditRules.draftFromTags(loaded.tags)
            } else {
                draft = PlaceEditDraft(
                    name: place.name,
                    openingHours: place.openingHours ?? "",
                    phone: place.phone ?? "",
                    website: place.website ?? "",
                    wheelchair: place.wheelchair ?? ""
                )
            }
        }
        .onChange(of: loaded?.version) { _, _ in
            if let loaded { draft = OsmEditRules.draftFromTags(loaded.tags) }
        }
    }
}

/// Fixed centre-of-map pin overlay for picking where a missing place is located.
struct AddPlacePinOverlay: View {
    let zoom: Double
    let onUseSpot: () -> Void
    let onCancel: () -> Void

    var body: some View {
        let closeEnough = zoom >= 17.0
        ZStack {
            Image(systemName: "mappin.circle.fill")
                .font(.system(size: 40))
                .foregroundStyle(WaylineColors.primary)
                .shadow(radius: 3)
                .padding(.bottom, 32)
            VStack {
                Spacer()
                VStack(alignment: .leading, spacing: 10) {
                    Text("Add a missing place").font(.headline)
                    Text(
                        closeEnough
                            ? "Move the map so the pin sits on the place."
                            : "Zoom in closer (zoom 17) so the pin lands on the right spot."
                    )
                    .font(.subheadline)
                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                    HStack(spacing: 12) {
                        Button("Use this spot", action: onUseSpot)
                            .buttonStyle(.borderedProminent)
                            .buttonBorderShape(.capsule)
                            .disabled(!closeEnough)
                        Button("Cancel", action: onCancel)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
                .background(
                    UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24)
                        .fill(WaylineColors.surface)
                        .shadow(color: .black.opacity(0.18), radius: 8)
                        .ignoresSafeArea(edges: .bottom)
                )
            }
        }
    }
}

/// Modal sheet for adding a missing place to OpenStreetMap (or sending a note when signed out).
struct AddMissingPlaceSheet: View {
    let point: LonLat
    let session: OsmSession?
    let nearbyDuplicates: [NearbyOsmFeature]
    let loadingDuplicates: Bool
    let saving: Bool
    let error: String?
    let useTestServer: Bool
    let onOpenDuplicate: (NearbyOsmFeature) -> Void
    let onCreatePlace: (MissingPlaceCategory, String, String, String, String, String, String, Bool) -> Void
    let onSendNote: (String) -> Void
    let onDismiss: () -> Void

    @State private var categoryQuery = ""
    @State private var selectedCategory: MissingPlaceCategory?
    @State private var name = ""
    @State private var hours = ""
    @State private var phone = ""
    @State private var website = ""
    @State private var wheelchair = ""
    @State private var seenMyself = false
    @State private var comment = ""
    @State private var showTags = false
    @State private var noteFallback = false
    @State private var noteText = ""

    var body: some View {
        NavigationStack {
            Form {
                if useTestServer {
                    Text("Using OpenStreetMap test server (master.apis.dev.openstreetmap.org).")
                        .font(.caption)
                        .foregroundStyle(WaylineColors.error)
                }
                if let error {
                    Text(error).font(.caption).foregroundStyle(WaylineColors.error)
                }
                if loadingDuplicates {
                    Text("Checking nearby places on OpenStreetMap…").font(.caption)
                } else if !nearbyDuplicates.isEmpty && selectedCategory == nil {
                    Section("Already near this spot?") {
                        ForEach(nearbyDuplicates.prefix(4)) { dup in
                            Button { onOpenDuplicate(dup) } label: {
                                HStack {
                                    Text(dup.name).foregroundStyle(WaylineColors.onSurface)
                                    Spacer()
                                    Text("\(Int(dup.distanceMeters)) m")
                                        .font(.caption)
                                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                                }
                            }
                        }
                    }
                }

                if noteFallback {
                    Section("Describe the missing place") {
                        TextField("What is here?", text: $noteText, axis: .vertical)
                            .lineLimit(3...6)
                        Button("Send public note") { onSendNote(noteText) }
                            .disabled(saving || noteText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        Button("Back") { noteFallback = false }
                    }
                } else if let cat = selectedCategory {
                    Section {
                        HStack {
                            Text(cat.label).font(.headline)
                            Spacer()
                            Button("Change") { selectedCategory = nil }
                        }
                        TextField(cat.namedPlace ? "Name" : "Name (optional)", text: $name)
                        ForEach(OsmEditRules.nameWarnings(name: name, categoryLabel: cat.label), id: \.self) { warning in
                            Label(warning, systemImage: "exclamationmark.triangle.fill")
                                .font(.caption)
                                .foregroundStyle(WaylineColors.error)
                        }
                        if cat.namedPlace {
                            TextField("Opening hours (optional)", text: $hours)
                            TextField("Phone (optional)", text: $phone).keyboardType(.phonePad)
                            TextField("Website (optional)", text: $website)
                                .keyboardType(.URL)
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)
                            Picker("Step-free entry", selection: $wheelchair) {
                                Text("Not sure").tag("")
                                Text("Yes").tag("yes")
                                Text("Partly").tag("limited")
                                Text("No").tag("no")
                            }
                        }
                    }
                    Section {
                        DisclosureGroup("Show OpenStreetMap tags", isExpanded: $showTags) {
                            let tags = previewTags(cat)
                            ForEach(tags.sorted(by: { $0.key < $1.key }), id: \.key) { k, v in
                                Text("\(k)=\(v)").font(.caption.monospaced())
                            }
                        }
                        Toggle("I've been here and seen it myself", isOn: $seenMyself)
                    }
                    Section {
                        if session != nil {
                            TextField("Describe your change (required)", text: $comment)
                            Button("Add to OpenStreetMap") {
                                onCreatePlace(cat, name, hours, phone, website, wheelchair, comment, seenMyself)
                            }
                            .disabled(
                                saving || !seenMyself
                                    || comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                    || (cat.namedPlace && name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            )
                        } else {
                            Button("Send as public note") {
                                var parts = ["Missing place: \(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? cat.label : "\(name.trimmingCharacters(in: .whitespacesAndNewlines)) (\(cat.label))")"]
                                if !hours.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { parts.append("Hours: \(hours.trimmingCharacters(in: .whitespacesAndNewlines))") }
                                if !phone.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { parts.append("Phone: \(phone.trimmingCharacters(in: .whitespacesAndNewlines))") }
                                if !website.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { parts.append("Website: \(website.trimmingCharacters(in: .whitespacesAndNewlines))") }
                                if !wheelchair.isEmpty { parts.append("Step-free entry: \(wheelchair)") }
                                onSendNote(parts.joined(separator: "\n"))
                            }
                            .disabled(saving || !seenMyself || (cat.namedPlace && name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                        }
                    }
                } else {
                    Section("What kind of place is it?") {
                        TextField("coffee, haircut, dentist…", text: $categoryQuery)
                        ForEach(MissingPlaceCategory.search(categoryQuery)) { cat in
                            Button(cat.label) { selectedCategory = cat }
                                .foregroundStyle(WaylineColors.onSurface)
                        }
                    }
                    Section {
                        Button("Can't find it? Describe it in a note") { noteFallback = true }
                    }
                }
            }
            .navigationTitle("Add a missing place")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onDismiss) }
            }
        }
    }

    private func previewTags(_ cat: MissingPlaceCategory) -> [String: String] {
        var tags = cat.tags
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let h = hours.trimmingCharacters(in: .whitespacesAndNewlines)
        let p = phone.trimmingCharacters(in: .whitespacesAndNewlines)
        let w = website.trimmingCharacters(in: .whitespacesAndNewlines)
        if !n.isEmpty { tags["name"] = n }
        if !h.isEmpty { tags["opening_hours"] = h }
        if !p.isEmpty { tags["phone"] = p }
        if !w.isEmpty { tags["website"] = w }
        if !wheelchair.isEmpty { tags["wheelchair"] = wheelchair }
        return tags
    }
}

/// Standalone public note sheet for the Contribute tab.
struct PublicNoteSheet: View {
    let point: LonLat
    let saving: Bool
    let useTestServer: Bool
    let onSend: (String) -> Void
    let onDismiss: () -> Void

    @State private var text = ""

    var body: some View {
        NavigationStack {
            Form {
                Text(String(format: "Describe what is wrong or missing near %.5f, %.5f.", point.lat, point.lon))
                    .font(.caption)
                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                TextField("Note", text: $text, axis: .vertical)
                    .lineLimit(3...6)
                Button("Send note") { onSend(text) }
                    .disabled(saving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .navigationTitle(useTestServer ? "Leave a note (test server)" : "Leave a public note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onDismiss) }
            }
        }
        .presentationDetents([.medium])
    }
}
