import SwiftUI
import WaylineCore

extension TravelMode {
    var icon: String {
        switch self {
        case .car: return "car"
        case .transit: return "tram"
        case .walk: return "figure.walk"
        case .bike: return "bicycle"
        }
    }
}

/// The top of the screen while planning a trip: where from, where to, and how.
struct DirectionsPanel: View {
    let directions: Directions
    let onBack: () -> Void
    let onChooseOrigin: () -> Void
    let onMode: (TravelMode) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 0) {
                Button(action: onBack) {
                    Image(systemName: "chevron.backward").frame(width: 48, height: 48)
                }
                .accessibilityLabel("Close directions")
                .foregroundStyle(WaylineColors.onSurface)
                VStack(spacing: 6) {
                    EndpointField(icon: "circle.circle", text: directions.origin.label, placeholder: "Choose a starting point", action: onChooseOrigin)
                    EndpointField(icon: "mappin", text: directions.destination.name, placeholder: "Destination", action: nil)
                }
                .padding(.trailing, 16)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(TravelMode.allCases, id: \.self) { mode in
                        let selected = directions.mode == mode
                        Button { onMode(mode) } label: {
                            Label(mode.label, systemImage: mode.icon)
                                .font(.subheadline)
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
                .padding(.leading, 48)
                .padding(.trailing, 16)
            }
        }
        .padding(.bottom, 8)
        .background(WaylineColors.surface.shadow(.drop(color: .black.opacity(0.15), radius: 4, y: 2)))
    }
}

private struct EndpointField: View {
    let icon: String
    let text: String
    let placeholder: String
    let action: (() -> Void)?

    var body: some View {
        let content = HStack(spacing: 10) {
            Image(systemName: icon).font(.system(size: 14)).foregroundStyle(WaylineColors.primary).accessibilityHidden(true)
            Text(text.isEmpty ? placeholder : text)
                .lineLimit(1)
                .foregroundStyle(text.isEmpty ? WaylineColors.onSurfaceVariant : WaylineColors.onSurface)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(WaylineColors.surfaceVariant, in: RoundedRectangle(cornerRadius: 10))
        if let action {
            Button(action: action) { content }.buttonStyle(.plain)
        } else {
            content
        }
    }
}

/// The bottom sheet while planning a trip: the routes found, or why there are none.
struct RouteList: View {
    let directions: Directions
    let region: Region
    let onSelect: (Int) -> Void
    let onStartGuidance: () -> Void
    let onRetry: () -> Void
    let onUseMyLocation: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SheetHandle()
            if directions.loading {
                ProgressView().progressViewStyle(.linear).padding(.horizontal, 20).padding(.vertical, 12)
            }
            if let error = directions.error {
                VStack(alignment: .leading, spacing: 4) {
                    Text(error).foregroundStyle(WaylineColors.onSurfaceVariant)
                    HStack(spacing: 16) {
                        if let onUseMyLocation { Button("Use my location", action: onUseMyLocation) }
                        Button("Try again", action: onRetry)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
            }
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(Array(directions.journeys.enumerated()), id: \.offset) { index, journey in
                        if index > 0 { Divider().overlay(WaylineColors.outlineVariant) }
                        JourneyRow(journey: journey, mode: directions.mode, region: region, selected: index == directions.selected) {
                            onSelect(index)
                        }
                    }
                }
            }
            .frame(maxHeight: 300)
            .fixedSize(horizontal: false, vertical: true)
            // Transitous asks apps to link to its data sources wherever its trips appear.
            if directions.journeys.contains(where: \.fromTransitous), let sources = URL(string: "https://transitous.org/sources/") {
                Link("Trips planned with Transitous using open transit data", destination: sources)
                    .font(.footnote)
                    .foregroundStyle(WaylineColors.primary)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 10)
            }
            if directions.mode != .transit && !directions.journeys.isEmpty && !directions.loading {
                HStack {
                    Spacer()
                    Button(action: onStartGuidance) {
                        Label("Start", systemImage: "location.north.fill")
                            .font(.headline)
                            .foregroundStyle(.white)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 10)
                            .background(WaylineColors.primary, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 10)
            } else {
                Spacer().frame(height: 8)
            }
        }
    }
}

private struct JourneyRow: View {
    let journey: Journey
    let mode: TravelMode
    let region: Region
    let selected: Bool
    let action: () -> Void

    var body: some View {
        let times: String? = {
            guard let start = parseInstant(journey.startTime), let end = parseInstant(journey.endTime) else { return nil }
            return Format.tripTimes(
                start: start, startZone: region.zoneAt(start, timeZone: journey.startTimeZone),
                end: end, endZone: region.zoneAt(end, timeZone: journey.endTimeZone)
            )
        }()
        let detail: String? = {
            if let summary = journey.transitSummary {
                let walk = journey.walkingSeconds >= 60 ? "Walk " + Format.duration(journey.walkingSeconds) : nil
                return [summary, walk].compactMap { $0 }.joined(separator: " · ")
            }
            return journey.distanceMeters > 0 ? Format.distance(journey.distanceMeters) : nil
        }()
        Button(action: action) {
            HStack(spacing: 16) {
                Image(systemName: mode.icon)
                    .font(.system(size: 16))
                    .frame(width: 36, height: 36)
                    .background(WaylineColors.surfaceVariant, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    if let detail { Text(detail).lineLimit(2).foregroundStyle(WaylineColors.onSurface) }
                    if let times, mode == .transit {
                        Text(times).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                }
                Spacer(minLength: 12)
                Text(Format.duration(journey.duration))
                    .font(.headline)
                    .foregroundStyle(selected ? WaylineColors.primary : WaylineColors.onSurface)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
            .background(selected ? WaylineColors.primaryContainer.opacity(0.45) : WaylineColors.surface)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
