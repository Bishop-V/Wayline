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
    let pendingResumeName: String?
    let error: String?
    let onBack: () -> Void
    let onToggleMobileData: (Bool) -> Void
    let onAdjustAreaOnMap: () -> Void
    let onDownload: (String) -> Void
    let onCancelDownload: () -> Void
    let onResumeDownload: () -> Void
    let onDiscardPendingDownload: () -> Void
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
        pendingResumeName: String?,
        error: String?,
        onBack: @escaping () -> Void,
        onToggleMobileData: @escaping (Bool) -> Void,
        onAdjustAreaOnMap: @escaping () -> Void,
        onDownload: @escaping (String) -> Void,
        onCancelDownload: @escaping () -> Void,
        onResumeDownload: @escaping () -> Void,
        onDiscardPendingDownload: @escaping () -> Void,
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
        self.pendingResumeName = pendingResumeName
        self.error = error
        self.onBack = onBack
        self.onToggleMobileData = onToggleMobileData
        self.onAdjustAreaOnMap = onAdjustAreaOnMap
        self.onDownload = onDownload
        self.onCancelDownload = onCancelDownload
        self.onResumeDownload = onResumeDownload
        self.onDiscardPendingDownload = onDiscardPendingDownload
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

                    if let pendingResumeName, !downloading {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Paused download: \(pendingResumeName)")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(WaylineColors.onSurface)
                            HStack(spacing: 8) {
                                Button("Resume download", action: onResumeDownload)
                                    .buttonStyle(.borderedProminent)
                                Button("Discard", role: .destructive, action: onDiscardPendingDownload)
                                    .buttonStyle(.bordered)
                            }
                        }
                        .padding(.vertical, 4)
                    }

                    Button(action: onAdjustAreaOnMap) {
                        Label("Adjust area on map", systemImage: "crop")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .disabled(downloading)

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

struct OfflineAreaPickerOverlay: View {
    let box: OfflineSelectionBox
    let estimate: PmTilesEstimate?
    let estimating: Bool
    let error: String?
    let onDrag: (SelectionHandle, Double, Double) -> Void
    let onConfirm: () -> Void
    let onCancel: () -> Void

    @State private var lastTranslation: [SelectionHandle: CGSize] = [:]

    var body: some View {
        GeometryReader { proxy in
            let w = max(1.0, Double(proxy.size.width))
            let h = max(1.0, Double(proxy.size.height))
            let left = box.left * w
            let top = box.top * h
            let right = box.right * w
            let bottom = box.bottom * h

            ZStack(alignment: .topLeading) {
                // Dimmed scrim outside the selection rectangle.
                Path { path in
                    path.addRect(CGRect(x: 0, y: 0, width: w, height: h))
                    path.addRect(CGRect(x: left, y: top, width: right - left, height: bottom - top))
                }
                .fill(Color.black.opacity(0.42), style: FillStyle(eoFill: true))
                .allowsHitTesting(false)

                Rectangle()
                    .stroke(WaylineColors.primary, lineWidth: 3)
                    .frame(width: right - left, height: bottom - top)
                    .contentShape(Rectangle())
                    .position(x: (left + right) / 2, y: (top + bottom) / 2)
                    .gesture(dragGesture(for: .move, width: w, height: h))

                cornerHandle(.topLeft, x: left, y: top, width: w, height: h)
                cornerHandle(.topRight, x: right, y: top, width: w, height: h)
                cornerHandle(.bottomLeft, x: left, y: bottom, width: w, height: h)
                cornerHandle(.bottomRight, x: right, y: bottom, width: w, height: h)

                VStack {
                    HStack(spacing: 8) {
                        Button(action: onCancel) {
                            Image(systemName: "chevron.backward")
                                .font(.body.weight(.semibold))
                                .padding(8)
                        }
                        .accessibilityLabel("Cancel selection")
                        Text("Select area to download")
                            .font(.headline)
                        Spacer()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .background(WaylineColors.surface.opacity(0.96))

                    Spacer()

                    VStack(alignment: .leading, spacing: 10) {
                        if estimating {
                            HStack(spacing: 10) {
                                ProgressView()
                                Text("Calculating download size…")
                                    .font(.subheadline)
                            }
                        } else if let error {
                            Text(error)
                                .font(.footnote)
                                .foregroundStyle(WaylineColors.error)
                        } else if let estimate {
                            Text("Estimated size: \(FormatBytes.format(estimate.tileBytes)) (\(estimate.tileCount) tiles)")
                                .font(.subheadline)
                        } else {
                            Text("Drag corners to resize or drag the box to move.")
                                .font(.footnote)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                        Button(action: onConfirm) {
                            Text("Use this area")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    .padding(16)
                    .background(WaylineColors.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .shadow(radius: 8)
                }
            }
        }
    }

    private func cornerHandle(_ handle: SelectionHandle, x: Double, y: Double, width: Double, height: Double) -> some View {
        Circle()
            .fill(WaylineColors.primary)
            .frame(width: 28, height: 28)
            .position(x: x, y: y)
            .gesture(dragGesture(for: handle, width: width, height: height))
    }

    private func dragGesture(for handle: SelectionHandle, width: Double, height: Double) -> some Gesture {
        DragGesture()
            .onChanged { value in
                let prev = lastTranslation[handle] ?? .zero
                let dx = Double(value.translation.width - prev.width) / width
                let dy = Double(value.translation.height - prev.height) / height
                lastTranslation[handle] = value.translation
                onDrag(handle, dx, dy)
            }
            .onEnded { _ in
                lastTranslation[handle] = .zero
            }
    }
}

