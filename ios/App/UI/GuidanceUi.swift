import AVFoundation
import SwiftUI
import WaylineCore

private func maneuverSymbol(for instruction: NavInstruction) -> String {
    if instruction.type == "arrive" { return "flag.checkered" }
    switch instruction.modifier {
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

/// Top banner shown during active turn-by-turn guidance with maneuver icon, distance, and instruction.
struct GuidanceTopBanner: View {
    let guidance: GuidanceState

    var body: some View {
        let instruction = guidance.progress.instruction
        let distanceText = guidance.arrived ? "Arrived" : NavigationCore.formatSpokenDistance(guidance.progress.distanceToManeuver)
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
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }
}

/// Bottom bar shown during active turn-by-turn guidance with ETA, remaining stats, sound, overview, and End.
struct GuidanceBottomBar: View {
    let guidance: GuidanceState
    let zone: TimeZone
    let onNextSound: () -> Void
    let onToggleOverview: () -> Void
    let onEnd: () -> Void

    private var soundSymbol: String {
        switch guidance.sound {
        case .all: return "speaker.wave.2.fill"
        case .alerts: return "speaker.wave.1.fill"
        case .muted: return "speaker.slash.fill"
        }
    }

    var body: some View {
        let eta = guidance.etaText(zone: zone)
        let duration = Format.duration(guidance.progress.remainingDuration)
        let distance = Format.distance(guidance.progress.remainingDistance)

        VStack(alignment: .leading, spacing: 10) {
            if guidance.rerouting {
                Text("Rerouting…")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(WaylineColors.primary)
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
        // The directions are in English, so another language's voice would misread them.
        let own = Locale.preferredLanguages.first { $0.hasPrefix("en") }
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
