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

/// The top of the screen while planning a trip: where from, any stops, where to, and how.
struct DirectionsPanel: View {
    let directions: Directions
    let onBack: () -> Void
    let onChooseOrigin: () -> Void
    let onChooseDestination: () -> Void
    let onSwap: () -> Void
    let onAddStop: () -> Void
    let onEditStop: (Int) -> Void
    let onRemoveStop: (Int) -> Void
    let onMoveStopUp: (Int) -> Void
    let onMode: (TravelMode) -> Void
    let onOptions: () -> Void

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
                    ForEach(Array(directions.stops.enumerated()), id: \.offset) { index, stop in
                        HStack(spacing: 4) {
                            EndpointField(icon: "\(index + 1).circle", text: stop.name, placeholder: "Stop", action: { onEditStop(index) })
                            if index > 0 {
                                Button { onMoveStopUp(index) } label: { Image(systemName: "arrow.up").frame(width: 32, height: 40) }
                                    .accessibilityLabel("Move stop \(index + 1) up")
                            }
                            Button { onRemoveStop(index) } label: { Image(systemName: "xmark").frame(width: 32, height: 40) }
                                .accessibilityLabel("Remove stop \(index + 1)")
                        }
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                    EndpointField(icon: "mappin", text: directions.destination.name, placeholder: "Destination", action: onChooseDestination)
                }
                Button(action: onSwap) {
                    Image(systemName: "arrow.up.arrow.down").frame(width: 44, height: 44)
                }
                .accessibilityLabel("Swap start and destination")
                .foregroundStyle(WaylineColors.onSurface)
                .padding(.trailing, 4)
            }
            HStack(spacing: 16) {
                Button(action: onAddStop) { Label("Add stop", systemImage: "plus") }
                Button(action: onOptions) {
                    Label(optionsLabel, systemImage: "slider.horizontal.3")
                }
                Spacer()
            }
            .font(.subheadline)
            .foregroundStyle(WaylineColors.primary)
            .padding(.leading, 48)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(TravelMode.allCases, id: \.self) { mode in
                        let selected = directions.mode == mode
                        let time = directions.modeTimes[mode].map { Format.duration($0) }
                        Button { onMode(mode) } label: {
                            Label(time ?? mode.label, systemImage: mode.icon)
                                .font(.subheadline)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .foregroundStyle(selected ? WaylineColors.onPrimaryContainer : WaylineColors.onSurface)
                                .background(selected ? WaylineColors.primaryContainer : WaylineColors.surface, in: Capsule())
                                .overlay(Capsule().stroke(selected ? Color.clear : WaylineColors.outline))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(time.map { "\(mode.label), \($0)" } ?? mode.label)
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

    private var optionsLabel: String {
        var parts: [String] = []
        switch directions.timing {
        case .now: break
        case .departAt: parts.append("Depart at")
        case .arriveBy: parts.append("Arrive by")
        }
        if directions.options.count > 0 { parts.append("\(directions.options.count) option\(directions.options.count == 1 ? "" : "s")") }
        return parts.isEmpty ? "Options" : parts.joined(separator: " · ")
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

/// The bottom sheet while planning a trip: draggable between small, half and full height.
struct RouteList: View {
    let directions: Directions
    let region: Region
    var detent: SheetDetent = .half
    var availableHeight: CGFloat = 560
    var onDetentChange: (SheetDetent) -> Void = { _ in }
    let onSelect: (Int) -> Void
    let onPreviewStep: (LonLat?) -> Void
    let onStartGuidance: () -> Void
    let onRetry: () -> Void
    let onUseMyLocation: (() -> Void)?

    var body: some View {
        DraggableSheetContainer(
            detent: detent,
            availableHeight: availableHeight,
            minHeight: 156,
            ignoresBottomSafeArea: true,
            onDetentChange: onDetentChange,
            header: {
                VStack(alignment: .leading, spacing: 0) {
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
                    } else if detent == .small, directions.journeys.indices.contains(directions.selected) {
                        JourneyRow(
                            journey: directions.journeys[directions.selected],
                            mode: directions.mode,
                            region: region,
                            selected: true
                        ) {
                            onDetentChange(.half)
                        }
                    }
                }
            },
            content: {
                if detent != .small {
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(Array(directions.journeys.enumerated()), id: \.offset) { index, journey in
                                if index > 0 { Divider().overlay(WaylineColors.outlineVariant) }
                                JourneyRow(journey: journey, mode: directions.mode, region: region, selected: index == directions.selected) {
                                    onSelect(index)
                                }
                                if index == directions.selected {
                                    JourneyDetails(journey: journey, region: region, onPreviewStep: onPreviewStep)
                                }
                            }
                        }
                    }
                    .frame(maxHeight: .infinity)
                } else {
                    Spacer(minLength: 0)
                }
                // Transitous asks apps to link to its data sources wherever its trips appear.
                if directions.journeys.contains(where: \.fromTransitous), let sources = URL(string: "https://transitous.org/sources/") {
                    Link("Trips planned with Transitous using open transit data", destination: sources)
                        .font(.footnote)
                        .foregroundStyle(WaylineColors.primary)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 8)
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
        )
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
                let transfers = journey.transfers > 0 ? "\(journey.transfers) transfer\(journey.transfers == 1 ? "" : "s")" : nil
                return [summary, transfers, walk].compactMap { $0 }.joined(separator: " · ")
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

/// The chosen route's steps, and for transit each ride with its line, platform and stops. Tapping a step shows it
/// on the map.
private struct JourneyDetails: View {
    let journey: Journey
    let region: Region
    let onPreviewStep: (LonLat?) -> Void
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                expanded.toggle()
                if !expanded { onPreviewStep(nil) }
            } label: {
                Label(expanded ? "Hide steps" : "Steps", systemImage: expanded ? "chevron.up" : "list.bullet")
                    .font(.subheadline)
                    .foregroundStyle(WaylineColors.primary)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 8)
            }
            .buttonStyle(.plain)
            if expanded {
                ForEach(Array(journey.legs.enumerated()), id: \.offset) { _, leg in
                    if leg.isTransit {
                        transitRow(leg)
                    } else {
                        ForEach(Array(leg.steps.enumerated()), id: \.offset) { _, step in
                            Button { onPreviewStep(step.location) } label: {
                                HStack(alignment: .firstTextBaseline, spacing: 12) {
                                    Text(step.instruction).foregroundStyle(WaylineColors.onSurface)
                                    Spacer(minLength: 8)
                                    if step.distance >= 1 {
                                        Text(Format.distance(step.distance)).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                                    }
                                }
                                .padding(.horizontal, 20)
                                .padding(.vertical, 8)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(step.location == nil)
                        }
                    }
                }
            }
        }
    }

    private func transitRow(_ leg: Leg) -> some View {
        // Name the zones when the trip starts and ends on different clocks, as its summary does.
        let nameZones = parseInstant(journey.endTime).map { end in
            Format.clocksDiffer(
                region.zoneAt(end, timeZone: journey.startTimeZone), region.zoneAt(end, timeZone: journey.endTimeZone), at: end
            )
        } ?? false
        let clock = { (time: String, stop: TripStop) in
            parseInstant(time).map { Format.clock($0, zone: region.zoneAt($0, timeZone: stop.timeZone), named: nameZones) }
        }
        let line = [leg.label, leg.headsign.map { "toward " + $0 }].compactMap { $0 }.joined(separator: " ")
        let board = [clock(leg.startTime, leg.from), leg.from.name, leg.from.track.map { "platform " + $0 }]
            .compactMap { $0 }.joined(separator: " · ")
        let alight = [clock(leg.endTime, leg.to), leg.to.name, leg.to.track.map { "platform " + $0 }]
            .compactMap { $0 }.joined(separator: " · ")
        return Button { onPreviewStep(leg.from.point) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(line).font(.headline).foregroundStyle(WaylineColors.onSurface)
                Text(board).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                Text("\(leg.stopCount) stop\(leg.stopCount == 1 ? "" : "s") · " + Format.duration(leg.duration))
                    .font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                Text(alight).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Leave now, depart at or arrive by, and the options the web app has.
struct TripOptionsSheet: View {
    let mode: TravelMode
    @State var timing: TripTiming
    @State var options: TripOptions
    let onDone: (TripTiming, TripOptions) -> Void
    @State private var when: Int
    @State private var time: Date

    init(mode: TravelMode, timing: TripTiming, options: TripOptions, onDone: @escaping (TripTiming, TripOptions) -> Void) {
        self.mode = mode
        _timing = State(initialValue: timing)
        _options = State(initialValue: options)
        self.onDone = onDone
        switch timing {
        case .now:
            _when = State(initialValue: 0)
            _time = State(initialValue: Date())
        case .departAt(let date):
            _when = State(initialValue: 1)
            _time = State(initialValue: date)
        case .arriveBy(let date):
            _when = State(initialValue: 2)
            _time = State(initialValue: date)
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("When", selection: $when) {
                        Text("Leave now").tag(0)
                        Text("Depart at").tag(1)
                        Text("Arrive by").tag(2)
                    }
                    .pickerStyle(.segmented)
                    if when != 0 {
                        DatePicker("Time", selection: $time)
                    }
                }
                if mode == .car {
                    Section {
                        ForEach(RouteAvoid.allCases, id: \.self) { item in
                            Toggle(item.label, isOn: Binding(
                                get: { options.avoid.contains(item) },
                                set: { on in if on { options.avoid.insert(item) } else { options.avoid.remove(item) } }
                            ))
                        }
                    }
                }
                if mode == .transit || mode == .walk {
                    Section {
                        Toggle("Wheelchair accessible", isOn: $options.wheelchair)
                    }
                }
            }
            .navigationTitle("Options")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        let chosen: TripTiming = when == 1 ? .departAt(time) : when == 2 ? .arriveBy(time) : .now
                        onDone(chosen, options)
                    }
                }
            }
        }
    }
}
