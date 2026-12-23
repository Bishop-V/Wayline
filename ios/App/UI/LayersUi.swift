import SwiftUI
import WaylineCore

struct LayersButton: View {
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            Image(systemName: "square.3.layers.3d")
                .font(.system(size: 17))
                .foregroundStyle(WaylineColors.onSurfaceVariant)
                .frame(width: 40, height: 40)
                .background(WaylineColors.surface, in: Circle())
                .shadow(color: .black.opacity(0.22), radius: 4, y: 2)
        }
        .accessibilityLabel("Layers")
    }
}

/// Map types and map details, as in the web app's panel.
struct LayersSheet: View {
    let catalog: LayerCatalog
    let state: MapLayerState
    let online: Bool
    let aqiScale: String
    let onType: (String) -> Void
    let onDetail: (String) -> Void

    private let columns = Array(repeating: GridItem(.flexible(), alignment: .top), count: 3)

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Map type").font(.headline)
                grid(catalog.types, isOn: { $0 == state.type }, onTap: onType)
                Text("Map details").font(.headline)
                grid(catalog.details, isOn: { state.details.contains($0) }, onTap: onDetail)
                if !online {
                    Text("You're offline. The greyed out layers need an internet connection.")
                        .font(.footnote)
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                } else if state.details.contains(LayerCatalog.airQualityId) {
                    AirQualityLegend(catalog: catalog, scale: aqiScale)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 24)
        }
        .background(WaylineColors.surface)
    }

    private func grid(_ choices: [LayerChoice], isOn: @escaping (String) -> Bool, onTap: @escaping (String) -> Void) -> some View {
        LazyVGrid(columns: columns, spacing: 12) {
            ForEach(choices) { choice in
                LayerTile(choice: choice, on: isOn(choice.id)) { onTap(choice.id) }
                    .disabled(!online && choice.needsInternet)
                    .opacity(!online && choice.needsInternet ? 0.38 : 1)
            }
        }
    }
}

private struct LayerTile: View {
    let choice: LayerChoice
    let on: Bool
    let onTap: () -> Void

    private var symbol: String {
        switch choice.id {
        case "satellite": return "globe.americas.fill"
        case "terrain": return "mountain.2.fill"
        case "transit": return "tram.fill"
        case "biking": return "bicycle"
        case "streetPhotos": return "camera.fill"
        case "wildfires": return "flame.fill"
        case "airQuality": return "wind"
        default: return "map.fill"
        }
    }

    var body: some View {
        let tint = on ? WaylineColors.primary : WaylineColors.onSurfaceVariant
        Button(action: onTap) {
            VStack(spacing: 6) {
                Image(systemName: symbol)
                    .font(.system(size: 22))
                    .frame(width: 60, height: 60)
                    .background(on ? WaylineColors.primaryContainer : WaylineColors.surfaceVariant, in: RoundedRectangle(cornerRadius: 16))
                    .overlay {
                        if on { RoundedRectangle(cornerRadius: 16).strokeBorder(WaylineColors.primary, lineWidth: 2) }
                    }
                Text(choice.label)
                    .font(.caption)
                    .multilineTextAlignment(.center)
            }
            .foregroundStyle(tint)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(choice.label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct AirQualityLegend: View {
    let catalog: LayerCatalog
    let scale: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Air quality (\(scale == "european" ? "European" : "US") AQI)").font(.subheadline.weight(.medium))
            ForEach(catalog.legend(scale), id: \.label) { band in
                HStack(spacing: 6) {
                    Circle()
                        .fill(UIColor.fromHex(band.color).map { Color($0) } ?? .gray)
                        .frame(width: 12, height: 12)
                    Text(band.label).font(.footnote)
                }
            }
        }
    }
}

/// Whose data the map shows, with a link to each.
struct MapCredits: View {
    let layers: [LayerChoice]
    @Environment(\.openURL) private var openURL

    private struct Credit: Identifiable {
        let text: String
        let link: String
        var id: String { text }
    }

    private var credits: [Credit] {
        [Credit(text: "© OpenStreetMap", link: "https://www.openstreetmap.org/copyright")]
            + layers.compactMap { layer in layer.credit.map { Credit(text: $0, link: layer.creditUrl ?? "") } }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            ForEach(credits) { credit in
                Button {
                    if let url = URL(string: credit.link) { openURL(url) }
                } label: {
                    Text(credit.text)
                        .font(.caption2)
                        .underline()
                        .multilineTextAlignment(.leading)
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                }
            }
        }
        .padding(.horizontal, 4)
        .background(WaylineColors.surface.opacity(0.7), in: RoundedRectangle(cornerRadius: 4))
        .frame(maxWidth: 240, alignment: .leading)
    }
}
