import AVFoundation
import SwiftUI
import WaylineCore

private func maneuverSymbol(type: String, modifier: String?) -> String {
    if type == "arrive" { return "flag.checkered" }
    switch modifier {
    case "left": return "arrow.turn.up.left"
    case "right": return "arrow.turn.up.right"
    case "slight left": return "arrow.up.left"
    case "slight right": return "arrow.up.right"
    case "sharp left": return "arrow.turn.down.left"
    case "sharp right": return "arrow.turn.down.right"
    case "uturn": return "arrow.uturn.left"
    default: return "arrow.up"
    }
}

private func maneuverSymbol(for instruction: NavInstruction) -> String {
    maneuverSymbol(type: instruction.type, modifier: instruction.modifier)
}

/// Top banner shown during active turn-by-turn guidance with maneuver icon, distance, and instruction.
struct GuidanceTopBanner: View {
    let guidance: GuidanceState
    var onOpenSteps: () -> Void = {}

    var body: some View {
        let instruction = guidance.progress.instruction
        let distanceText = guidance.arrived ? "Arrived" : NavigationCore.formatSpokenDistance(guidance.progress.distanceToManeuver)
        Button {
            if !guidance.arrived { onOpenSteps() }
        } label: {
            VStack(spacing: 0) {
                HStack(spacing: 14) {
                    Image(systemName: maneuverSymbol(for: instruction))
                        .font(.system(size: 24, weight: .bold))
                        .frame(width: 48, height: 48)
                        .background(Color.white.opacity(0.16), in: Circle())
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(distanceText)
                            .font(.title3.weight(.bold))
                        Text(instruction.text)
                            .font(.subheadline.weight(.medium))
                            .lineLimit(2)
                        if let then = instruction.then, !then.isEmpty, !guidance.arrived {
                            Text("Then \(then)")
                                .font(.caption)
                                .opacity(0.86)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                    if !guidance.arrived {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 15, weight: .semibold))
                            .opacity(0.86)
                            .accessibilityLabel("Show upcoming steps")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
                if let lanes = guidance.drive?.lanes, !lanes.isEmpty { LaneStrip(lanes: lanes) }
                if guidance.rerouting {
                    ProgressView()
                        .progressViewStyle(.linear)
                        .tint(.white)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 8)
                }
            }
            .foregroundStyle(.white)
            .background(WaylineColors.primary, in: RoundedRectangle(cornerRadius: 20))
            .shadow(color: .black.opacity(0.22), radius: 6, y: 2)
        }
        .buttonStyle(.plain)
        .disabled(guidance.arrived)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }
}

/// Bottom bar shown during active turn-by-turn guidance with ETA, remaining stats, sound, power saving, overview, and End.
struct GuidanceBottomBar: View {
    let guidance: GuidanceState
    let zone: TimeZone
    let onNextSound: () -> Void
    let onToggleOverview: () -> Void
    var onTogglePowerSaving: () -> Void = {}
    var onWalkFromHere: () -> Void = {}
    let onEnd: () -> Void

    private var soundSymbol: String {
        switch guidance.sound {
        case .all: return "speaker.wave.2.fill"
        case .alerts: return "speaker.wave.1.fill"
        case .muted: return "speaker.slash.fill"
        }
    }

    private var arrivalSummary: String? {
        guard let arrival = guidance.arrival else { return nil }
        var parts: [String] = []
        if arrival.entrances.contains(where: { $0.kind == .main }) {
            parts.append("Main entrance")
        } else if !arrival.entrances.isEmpty {
            parts.append("Entrance mapped")
        }
        if !arrival.parking.isEmpty {
            parts.append(arrival.parking.count == 1 ? "1 parking lot nearby" : "\(arrival.parking.count) parking lots nearby")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var body: some View {
        let eta = guidance.etaText(zone: zone)
        let duration = Format.duration(guidance.progress.remainingDuration)
        let distance = Format.distance(guidance.progress.remainingDistance)
        let showWalkFromHere = guidance.mode == .car && (guidance.arrived || guidance.arrival?.hasData == true)

        VStack(alignment: .leading, spacing: 10) {
            if guidance.rerouting {
                Text("Rerouting…")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(WaylineColors.primary)
            }
            if showWalkFromHere {
                HStack(spacing: 8) {
                    if let summary = arrivalSummary {
                        Text(summary)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    Button(action: onWalkFromHere) {
                        Label("Walk from here", systemImage: "figure.walk")
                            .font(.subheadline.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                }
            }
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(guidance.arrived ? "You have arrived" : duration)
                        .font(.title2.weight(.bold))
                        .foregroundStyle(WaylineColors.onSurface)
                    Text(guidance.arrived ? guidance.destination.name : "\(distance) · \(eta) arrival")
                        .font(.subheadline)
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Button(action: onNextSound) {
                    Image(systemName: soundSymbol)
                        .font(.system(size: 18))
                        .foregroundStyle(guidance.sound == .muted ? WaylineColors.onSurfaceVariant : WaylineColors.primary)
                        .frame(width: 40, height: 40)
                }
                .accessibilityLabel("Sound: \(guidance.sound.label)")

                if !guidance.arrived {
                    Button(action: onTogglePowerSaving) {
                        Image(systemName: "battery.25")
                            .font(.system(size: 18))
                            .foregroundStyle(guidance.powerSaving ? WaylineColors.primary : WaylineColors.onSurfaceVariant)
                            .frame(width: 40, height: 40)
                    }
                    .accessibilityLabel("Power Saving mode")
                }

                Button(action: onToggleOverview) {
                    Image(systemName: guidance.overview ? "location.fill" : "map")
                        .font(.system(size: 18))
                        .foregroundStyle(WaylineColors.primary)
                        .frame(width: 40, height: 40)
                }
                .accessibilityLabel(guidance.overview ? "Follow route" : "Route overview")

                Button(action: onEnd) {
                    Text("End")
                        .font(.headline)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 9)
                        .background(Color.red, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity)
        .background(
            UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24)
                .fill(WaylineColors.surface)
                .shadow(color: .black.opacity(0.18), radius: 8)
                .ignoresSafeArea(edges: .bottom)
        )
    }
}

/// Sheet listing upcoming turns during active navigation so the user can preview any step on the map.
struct GuidanceStepsSheet: View {
    let guidance: GuidanceState
    let onPreviewStep: (LonLat) -> Void
    let onDismiss: () -> Void

    var body: some View {
        let steps = NavigationCore.upcomingSteps(trip: guidance.trip, currentStepIndex: guidance.progress.stepIndex)
        NavigationStack {
            List(steps) { item in
                Button {
                    onPreviewStep(item.point)
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: maneuverSymbol(type: item.type, modifier: item.modifier))
                            .font(.system(size: 18, weight: .semibold))
                            .frame(width: 28)
                            .foregroundStyle(item.isCurrent ? WaylineColors.primary : WaylineColors.onSurfaceVariant)
                        Text(item.text)
                            .font(.subheadline.weight(item.isCurrent ? .semibold : .regular))
                            .foregroundStyle(WaylineColors.onSurface)
                            .lineLimit(2)
                        Spacer(minLength: 8)
                        Text(Format.distance(item.distance))
                            .font(.caption)
                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                    .padding(.vertical, 4)
                }
                .listRowBackground(item.isCurrent ? WaylineColors.primary.opacity(0.12) : WaylineColors.surface)
            }
            .listStyle(.plain)
            .navigationTitle("Steps (\(steps.count))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", action: onDismiss)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Minimal OLED monochrome overlay to save battery during turn-by-turn guidance. Tap anywhere to restore full UI.
struct PowerSavingGuidanceOverlay: View {
    let guidance: GuidanceState
    let zone: TimeZone
    let onExit: () -> Void

    var body: some View {
        let instruction = guidance.progress.instruction
        let distanceText = guidance.arrived ? "Arrived" : NavigationCore.formatSpokenDistance(guidance.progress.distanceToManeuver)
        let eta = guidance.etaText(zone: zone)
        let remainingDuration = Format.duration(guidance.progress.remainingDuration)
        let remainingDistance = Format.distance(guidance.progress.remainingDistance)
        let totalLength = max(1.0, guidance.trip.length)
        let progress = max(0.0, min(1.0, guidance.progress.along / totalLength))

        ZStack {
            Color.black.ignoresSafeArea()
            VStack {
                VStack(spacing: 12) {
                    Image(systemName: maneuverSymbol(for: instruction))
                        .font(.system(size: 64, weight: .bold))
                        .foregroundStyle(.white)
                    Text(distanceText)
                        .font(.largeTitle.weight(.bold))
                        .foregroundStyle(.white)
                    Text(instruction.text)
                        .font(.headline)
                        .foregroundStyle(Color(white: 0.88))
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                    if let then = instruction.then, !then.isEmpty, !guidance.arrived {
                        Text("Then \(then)")
                            .font(.subheadline)
                            .foregroundStyle(Color(white: 0.72))
                            .lineLimit(1)
                    }
                }
                .padding(.top, 72)

                Spacer()

                GeometryReader { geo in
                    let x = geo.size.width * progress
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(Color(white: 0.25))
                            .frame(height: 4)
                        Capsule()
                            .fill(Color.white)
                            .frame(width: max(0, geo.size.width - x), height: 4)
                            .offset(x: x)
                        Circle()
                            .fill(Color.white)
                            .frame(width: 12, height: 12)
                            .offset(x: max(0, x - 6))
                        Circle()
                            .fill(Color.white)
                            .frame(width: 8, height: 8)
                            .offset(x: max(0, geo.size.width - 4))
                    }
                }
                .frame(height: 16)
                .padding(.horizontal, 12)

                Spacer()

                VStack(spacing: 6) {
                    Text(remainingDuration)
                        .font(.title.weight(.bold))
                        .foregroundStyle(.white)
                    Text("\(remainingDistance) · \(eta) arrival")
                        .font(.subheadline)
                        .foregroundStyle(Color(white: 0.82))
                    Text("Tap anywhere to exit Power Saving")
                        .font(.caption)
                        .foregroundStyle(Color(white: 0.62))
                        .padding(.top, 14)
                }
                .padding(.bottom, 40)
            }
            .padding(.horizontal, 28)
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: onExit)
    }
}

/// Platform AVSpeechSynthesizer wrapper used only during active guidance.
@MainActor
final class VoiceAnnouncer: NSObject, AVSpeechSynthesizerDelegate {
    private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func speak(_ text: String) {
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        // Heard with the phone locked or on silent, over music that turns down for as long as it takes.
        let audio = AVAudioSession.sharedInstance()
        try? audio.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
        try? audio.setActive(true)
        let utterance = AVSpeechUtterance(string: text)
        let own = Locale.preferredLanguages.first
        utterance.voice = own.flatMap { AVSpeechSynthesisVoice(language: $0) } ?? AVSpeechSynthesisVoice(language: "en-US")
        synthesizer.speak(utterance)
    }

    /// Lets music back up once nothing more is being said.
    private func finished() {
        guard !synthesizer.isSpeaking else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    func stop() {
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
    }
}
