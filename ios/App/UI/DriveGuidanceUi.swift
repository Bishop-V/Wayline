import SwiftUI
import WaylineCore

/// The lanes before the next turn, from left to right, with the ones to use standing out.
struct LaneStrip: View {
    let lanes: [Lane]

    var body: some View {
        VStack(spacing: 0) {
            Divider().overlay(Color.white.opacity(0.3))
            HStack(spacing: 0) {
                ForEach(Array(lanes.enumerated()), id: \.offset) { index, lane in
                    LaneArrows(lane: lane, divided: index > 0)
                        .aspectRatio(1.4, contentMode: .fit)
                        .frame(maxWidth: 48)
                }
            }
            .padding(.vertical, 8)
        }
        .padding(.horizontal, 16)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(DriveGuidance.laneDescription(lanes))
    }
}

private struct LaneArrows: View {
    private static let dimmed = 0.45

    let lane: Lane
    let divided: Bool

    var body: some View {
        let drawing = DriveGuidance.laneDrawing(lane)
        Canvas { context, size in
            if divided {
                var line = Path()
                line.move(to: .zero)
                line.addLine(to: CGPoint(x: 0, y: size.height))
                context.stroke(line, with: .color(.white.opacity(Self.dimmed)), style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
            }
            let unit: CGFloat = size.height / 24
            let left: CGFloat = (size.width - size.height) / 2 + CGFloat(drawing.shift) * unit
            for arrow in drawing.arrows {
                var path = Path()
                for points in [arrow.line, arrow.head] where !points.isEmpty {
                    path.addLines(points.map { CGPoint(x: left + CGFloat($0.x) * unit, y: CGFloat($0.y) * unit) })
                }
                let strength: Double = (lane.usable ? 1 : Self.dimmed) * (arrow.dim ? Self.dimmed : 1)
                context.stroke(
                    path,
                    with: .color(.white.opacity(strength)),
                    style: StrokeStyle(lineWidth: 2.4 * unit, lineCap: .round, lineJoin: .round)
                )
            }
        }
    }
}

/// The speed limit where it is known, with the current speed beside it.
struct SpeedPanel: View {
    let drive: DriveStatus

    var body: some View {
        HStack(spacing: 6) {
            if let limit = drive.limit { LimitSign(limit: limit) }
            if let speed = drive.speed {
                VStack(spacing: 0) {
                    Text("\(speed)").font(.title3.weight(.bold))
                    Text(drive.unit.rawValue).font(.caption2)
                }
                .foregroundStyle(drive.over ? Color.white : WaylineColors.onSurface)
                .frame(minWidth: 36)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(drive.over ? Color.red : WaylineColors.surface, in: RoundedRectangle(cornerRadius: 12))
                .shadow(color: .black.opacity(0.22), radius: 4, y: 2)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(speed) \(drive.unit.rawValue)" + (drive.over ? ", over the limit" : ""))
            }
        }
    }
}

private struct LimitSign: View {
    // Signs look the same by day and night, like the ones beside the road.
    private static let ink = Color(red: 0.11, green: 0.11, blue: 0.11)
    private static let ring = Color(red: 0.77, green: 0.13, blue: 0.12)

    let limit: SpeedLimit

    var body: some View {
        VStack(spacing: 0) {
            if limit.square { Text("LIMIT").font(.system(size: 9, weight: .bold)) }
            Text("\(limit.value)").font(.system(size: 20, weight: .bold))
        }
        .foregroundStyle(Self.ink)
        .frame(width: limit.square ? 46 : 52, height: limit.square ? 54 : 52)
        .background(Color.white, in: RoundedRectangle(cornerRadius: limit.square ? 6 : 26))
        .overlay {
            RoundedRectangle(cornerRadius: limit.square ? 6 : 26)
                .strokeBorder(limit.square ? Self.ink : Self.ring, lineWidth: limit.square ? 2 : 5)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Speed limit \(limit.value) \(limit.unit.rawValue)")
    }
}
