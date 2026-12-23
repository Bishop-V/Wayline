import SwiftUI
import WaylineCore

struct OfflineAreasScreen: View {
    let areas: [OfflineArea]
    let suggestedName: String
    let isOnline: Bool
    let onUnmeteredWifi: Bool
    let allowMobileData: Bool
    let estimate: PmTilesEstimate?
    let estimating: Bool
    let downloading: Bool
    let downloadProgress: (done: Int64, total: Int64)?
    let error: String?
    let onBack: () -> Void
    let onToggleMobileData: (Bool) -> Void
    let onDownload: (String) -> Void
    let onCancelDownload: () -> Void
    let onOpenArea: (OfflineArea) -> Void
    let onRenameArea: (String, String) -> Void
    let onDeleteArea: (String) -> Void

    @State private var draftName: String
    @State private var renamingArea: OfflineArea?
    @State private var renameText = ""
    @State private var deletingArea: OfflineArea?

    init(
        areas: [OfflineArea],
        suggestedName: String,
        isOnline: Bool,
        onUnmeteredWifi: Bool,
        allowMobileData: Bool,
        estimate: PmTilesEstimate?,
        estimating: Bool,
        downloading: Bool,
        downloadProgress: (done: Int64, total: Int64)?,
        error: String?,
        onBack: @escaping () -> Void,
        onToggleMobileData: @escaping (Bool) -> Void,
        onDownload: @escaping (String) -> Void,
        onCancelDownload: @escaping () -> Void,
        onOpenArea: @escaping (OfflineArea) -> Void,
        onRenameArea: @escaping (String, String) -> Void,
        onDeleteArea: @escaping (String) -> Void
    ) {
        self.areas = areas
        self.suggestedName = suggestedName
        self.isOnline = isOnline
        self.onUnmeteredWifi = onUnmeteredWifi
        self.allowMobileData = allowMobileData
        self.estimate = estimate
        self.estimating = estimating
        self.downloading = downloading
        self.downloadProgress = downloadProgress
        self.error = error
        self.onBack = onBack
        self.onToggleMobileData = onToggleMobileData
        self.onDownload = onDownload
        self.onCancelDownload = onCancelDownload
        self.onOpenArea = onOpenArea
        self.onRenameArea = onRenameArea
        self.onDeleteArea = onDeleteArea
        _draftName = State(initialValue: suggestedName)
    }

    private var waitingForWifi: Bool { isOnline && !allowMobileData && !onUnmeteredWifi }
    private var canDownload: Bool { isOnline && !waitingForWifi && !estimating && !downloading && estimate != nil }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Browse this area and search its places offline. Directions and transit departures still need a connection.")
                        .font(.footnote)
                        .foregroundStyle(WaylineColors.onSurfaceVariant)

                    TextField("Area name", text: $draftName)
                        .disabled(downloading)

                    if !isOnline {
                        Label("You are offline. Connect to download a new area.", systemImage: "icloud.slash")
                            .font(.footnote)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                    } else if estimating {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text("Calculating download size...")
                                .font(.footnote)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                    } else if let estimate {
                        Text("Download size: \(FormatBytes.format(estimate.tileBytes)) (\(estimate.tileCount) tiles)")
                            .font(.subheadline)
                            .foregroundStyle(WaylineColors.onSurface)
                    }

                    if waitingForWifi {
                        Label("Wi-Fi only is enabled. Connect to Wi-Fi or turn on mobile data below.", systemImage: "wifi.slash")
                            .font(.footnote)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                    }

                    if let error {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(WaylineColors.error)
                    }

                    if downloading {
                        let done = downloadProgress?.done ?? 0
                        let total = max(Int64(1), downloadProgress?.total ?? 1)
                        VStack(alignment: .leading, spacing: 8) {
                            ProgressView(value: Double(done), total: Double(total))
                            HStack {
                                Text("Downloading \(FormatBytes.format(done)) / \(FormatBytes.format(total))")
                                    .font(.caption)
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                                Spacer()
                                Button("Cancel", action: onCancelDownload)
                                    .font(.subheadline)
                            }
                        }
                    } else {
                        let sizeHint = estimate.map { " (\(FormatBytes.format($0.tileBytes)))" } ?? ""
                        Button {
                            onDownload(draftName)
                        } label: {
                            Label("Download area\(sizeHint)", systemImage: "arrow.down.circle.fill")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(!canDownload)
                    }

                    Toggle(isOn: Binding(get: { allowMobileData }, set: onToggleMobileData)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Download over mobile data")
                            Text(allowMobileData ? "Allowed when Wi-Fi isn't connected" : "Wi-Fi only (default)")
                                .font(.caption)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                    }
                } header: {
                    Text("Download area on screen")
                }

                Section("Downloaded areas") {
                    if areas.isEmpty {
                        Text("No offline areas downloaded yet.")
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                    } else {
                        ForEach(areas) { area in
                            HStack(spacing: 12) {
                                Button {
                                    onOpenArea(area)
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "map")
                                            .foregroundStyle(WaylineColors.primary)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(area.name)
                                                .font(.body.weight(.medium))
                                                .foregroundStyle(WaylineColors.onSurface)
                                            Text("\(FormatBytes.format(area.sizeBytes)) · \(area.placeCount) searchable places")
                                                .font(.caption)
                                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                                        }
                                        Spacer()
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)

                                Button {
                                    renameText = area.name
                                    renamingArea = area
                                } label: {
                                    Image(systemName: "pencil")
                                        .frame(width: 32, height: 32)
                                }
                                .buttonStyle(.borderless)
                                .accessibilityLabel("Rename area")

                                Button(role: .destructive) {
                                    deletingArea = area
                                } label: {
                                    Image(systemName: "trash")
                                        .frame(width: 32, height: 32)
                                }
                                .buttonStyle(.borderless)
                                .accessibilityLabel("Delete area")
                            }
                        }
                    }
                }
            }
            .navigationTitle("Offline areas")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Back", action: onBack)
                }
            }
            .onChange(of: suggestedName) { _, next in
                if !downloading { draftName = next }
            }
            .alert("Rename offline area", isPresented: Binding(
                get: { renamingArea != nil },
                set: { open in if !open { renamingArea = nil } }
            )) {
                TextField("Name", text: $renameText)
                Button("Save") {
                    if let target = renamingArea {
                        let trimmed = renameText.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !trimmed.isEmpty { onRenameArea(target.id, trimmed) }
                    }
                    renamingArea = nil
                }
                Button("Cancel", role: .cancel) { renamingArea = nil }
            }
            .alert("Delete offline area?", isPresented: Binding(
                get: { deletingArea != nil },
                set: { open in if !open { deletingArea = nil } }
            )) {
                Button("Delete", role: .destructive) {
                    if let target = deletingArea { onDeleteArea(target.id) }
                    deletingArea = nil
                }
                Button("Cancel", role: .cancel) { deletingArea = nil }
            } message: {
                if let target = deletingArea {
                    Text("Remove \"\(target.name)\" (\(FormatBytes.format(target.sizeBytes))) from this device?")
                }
            }
        }
    }
}
