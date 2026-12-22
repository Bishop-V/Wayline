import SwiftUI
import UIKit
import WaylineCore

/// The handle at the top of a bottom sheet.
struct SheetHandle: View {
    var body: some View {
        Capsule()
            .fill(WaylineColors.outline)
            .frame(width: 36, height: 5)
            .frame(maxWidth: .infinity)
            .padding(.top, 8)
            .padding(.bottom, 6)
            .accessibilityHidden(true)
    }
}

struct PlaceSheet: View {
    let place: Place
    var detailsLoading = false
    var departures: [Departure] = []
    var departuresLoading = false
    var departuresError: String?
    var hourZone: TimeZone?
    var use24Hour = false
    let onDirections: () -> Void
    let onClose: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var hoursExpanded = false

    var body: some View {
        let wheelchairKey = place.wheelchair?.trimmingCharacters(in: .whitespaces).lowercased()
        let wheelchairLabel = wheelchairKey.flatMap { GoodToKnow.wheelchairLabels[$0] }
        let wheelchairBadge = wheelchairKey == "yes" || wheelchairKey == "designated" || wheelchairKey == "limited"
        let facts = GoodToKnow.goodToKnowFacts(place)
        let evaluatedHours = place.openingHours.flatMap { PlaceHours.evaluate($0, clock24h: use24Hour, zone: hourZone) }
        let hasDetails = evaluatedHours != nil || place.openingHours != nil || wheelchairLabel != nil || place.phone != nil
            || place.website != nil || place.cuisine != nil || place.operator != nil || !facts.isEmpty || place.isTransitStop

        VStack(alignment: .leading, spacing: 0) {
            SheetHandle()
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(place.name).font(.title2).foregroundStyle(WaylineColors.onSurface)
                    if !place.subtitle.isEmpty || wheelchairBadge {
                        HStack(spacing: 6) {
                            if !place.subtitle.isEmpty {
                                Text(place.subtitle).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                            }
                            if wheelchairBadge {
                                Image(systemName: "figure.roll")
                                    .font(.system(size: 13))
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                                    .accessibilityLabel(wheelchairLabel ?? "")
                            }
                        }
                    }
                }
                .padding(.top, 4)
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark").frame(width: 44, height: 44)
                }
                .accessibilityLabel("Close")
                .foregroundStyle(WaylineColors.onSurfaceVariant)
            }
            HStack(spacing: 8) {
                Button(action: onDirections) {
                    Label("Directions", systemImage: "arrow.triangle.turn.up.right.diamond")
                }
                .buttonStyle(.borderedProminent)
                ShareLink(item: shareText(place)) {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
                .buttonStyle(.bordered)
            }
            .padding(.top, 14)

            if detailsLoading && !hasDetails {
                ProgressView().progressViewStyle(.linear).padding(.top, 12)
            }

            if hasDetails {
                Divider().padding(.top, 12)
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        if detailsLoading { ProgressView().progressViewStyle(.linear) }
                        if let evaluatedHours {
                            HoursRow(hours: evaluatedHours, expanded: $hoursExpanded)
                        } else if let hours = place.openingHours, !hours.trimmingCharacters(in: .whitespaces).isEmpty {
                            DetailRow(icon: "clock", label: hours, description: "Hours")
                        }
                        if let wheelchairLabel {
                            DetailRow(icon: "figure.roll", label: wheelchairLabel, description: "Accessibility")
                        }
                        if let phone = place.phone {
                            DetailRow(icon: "phone", label: phone, description: "Phone", isLink: true) {
                                let digits = phone.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? phone
                                if let url = URL(string: "tel:" + digits) { openURL(url) }
                            }
                        }
                        if let website = place.website {
                            let lower = website.lowercased()
                            let address = lower.hasPrefix("http://") || lower.hasPrefix("https://") ? website : "https://" + website
                            DetailRow(icon: "globe", label: websiteLabel(website), description: "Website", isLink: true) {
                                if let url = URL(string: address) { openURL(url) }
                            }
                        }
                        let meta = metaParts(place)
                        if !meta.isEmpty {
                            DetailRow(icon: "info.circle", label: meta.joined(separator: " · "), description: "Details")
                        }
                        if !facts.isEmpty {
                            Divider()
                            Text("Good to know").font(.subheadline.weight(.semibold)).foregroundStyle(WaylineColors.onSurface)
                            VStack(alignment: .leading, spacing: 8) {
                                ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
                                    HStack(spacing: 12) {
                                        Image(systemName: goodToKnowIcon(fact.icon))
                                            .font(.system(size: 15))
                                            .frame(width: 20)
                                            .foregroundStyle(WaylineColors.onSurfaceVariant)
                                            .accessibilityHidden(true)
                                        Text(fact.text).font(.subheadline).foregroundStyle(WaylineColors.onSurface)
                                    }
                                }
                            }
                        }
                        if place.isTransitStop {
                            Divider()
                            DeparturesSection(
                                place: place, departures: departures, loading: departuresLoading,
                                error: departuresError, zone: hourZone, use24Hour: use24Hour
                            )
                        }
                    }
                    .padding(.top, 12)
                }
                .frame(maxHeight: UIScreen.main.bounds.height * 0.4)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 16)
        .onChange(of: place.id) { _, _ in hoursExpanded = false }
    }
}

private struct HoursRow: View {
    let hours: EvaluatedHours
    @Binding var expanded: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 12) {
                    Image(systemName: "clock")
                        .frame(width: 20)
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                        .accessibilityHidden(true)
                    (Text(hours.open ? "Open" : "Closed")
                        .fontWeight(.semibold)
                        .foregroundColor(hours.open ? WaylineColors.primary : WaylineColors.error)
                        + Text(hours.transition.isEmpty ? "" : " · \(hours.transition)").foregroundColor(WaylineColors.onSurfaceVariant))
                        .font(.subheadline)
                    Spacer(minLength: 0)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                        .accessibilityLabel(expanded ? "Hide hours" : "Show all hours")
                }
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(hours.schedule.enumerated()), id: \.offset) { _, day in
                        HStack(alignment: .top, spacing: 0) {
                            Text(day.day).frame(width: 108, alignment: .leading).foregroundStyle(WaylineColors.onSurface)
                            Text(day.hours).foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                        .font(.footnote.weight(day.current ? .semibold : .regular))
                    }
                }
                .padding(.leading, 32)
            }
        }
    }
}

private struct DetailRow: View {
    let icon: String
    let label: String
    let description: String
    var isLink = false
    var action: (() -> Void)?

    var body: some View {
        let row = HStack(spacing: 12) {
            Image(systemName: icon)
                .frame(width: 20)
                .foregroundStyle(WaylineColors.onSurfaceVariant)
                .accessibilityLabel(description)
            Text(label).font(.subheadline).foregroundStyle(isLink ? WaylineColors.primary : WaylineColors.onSurface)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        if let action {
            Button(action: action) { row }.buttonStyle(.plain)
        } else {
            row
        }
    }
}

private struct DeparturesSection: View {
    let place: Place
    let departures: [Departure]
    let loading: Bool
    let error: String?
    let zone: TimeZone?
    let use24Hour: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Departures").font(.subheadline.weight(.semibold)).foregroundStyle(WaylineColors.onSurface)
                Spacer()
                if !departures.isEmpty {
                    Text(departures.contains(where: \.realTime) ? "Includes live estimates" : "Scheduled departures")
                        .font(.caption)
                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                }
            }
            if !place.stopIds.isEmpty {
                Text("\(place.stopIds.count == 1 ? "Stop ID" : "Stop IDs"): \(place.stopIds.joined(separator: ", "))")
                    .font(.footnote)
                    .foregroundStyle(WaylineColors.onSurfaceVariant)
            }
            if loading {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Loading departures...").font(.footnote).foregroundStyle(WaylineColors.onSurfaceVariant)
                }
            } else if let error {
                Text(error).font(.footnote).foregroundStyle(WaylineColors.error)
            } else if departures.isEmpty {
                Text("No upcoming departures for this stop.").font(.footnote).foregroundStyle(WaylineColors.onSurfaceVariant)
            } else {
                ForEach(Array(departures.prefix(12).enumerated()), id: \.offset) { _, departure in
                    DepartureRow(departure: departure, zone: zone, use24Hour: use24Hour)
                }
            }
        }
    }
}

private struct DepartureRow: View {
    let departure: Departure
    let zone: TimeZone?
    let use24Hour: Bool

    var body: some View {
        let routeColor = UIColor.fromHex(departure.routeColor)
        let background = routeColor.map { Color($0) } ?? WaylineColors.secondaryContainer
        let foreground = UIColor.fromHex(departure.routeTextColor).map { Color($0) }
            ?? (routeColor != nil ? Color.white : WaylineColors.onSecondaryContainer)
        HStack(spacing: 10) {
            Text(departure.routeShortName.isEmpty ? departure.mode.lowercased() : departure.routeShortName)
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .foregroundStyle(foreground)
                .background(background, in: RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 2) {
                Text(departure.headsign.isEmpty ? (departure.place.name ?? departure.routeShortName) : departure.headsign)
                    .font(.subheadline)
                    .lineLimit(1)
                    .foregroundStyle(WaylineColors.onSurface)
                if let platform = departure.place.platform, !platform.isEmpty {
                    Text("Platform \(platform)").font(.footnote).foregroundStyle(WaylineColors.onSurfaceVariant)
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(departureTime(departure.place.time, zone: zone, use24Hour: use24Hour))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(WaylineColors.onSurface)
                if departure.cancelled {
                    Text("Cancelled").font(.caption).foregroundStyle(WaylineColors.error)
                } else if departure.realTime {
                    Text("Live").font(.caption).foregroundStyle(WaylineColors.primary)
                }
            }
        }
    }
}

private func departureTime(_ iso: String?, zone: TimeZone?, use24Hour: Bool) -> String {
    guard let iso, !iso.isEmpty else { return "--" }
    guard let date = parseInstant(iso) else { return iso }
    let formatter = DateFormatter()
    formatter.timeZone = zone ?? .current
    formatter.dateFormat = use24Hour ? "HH:mm" : "h:mm a"
    return formatter.string(from: date)
}

private func websiteLabel(_ website: String) -> String {
    var label = website
    for prefix in ["https://", "http://"] where label.hasPrefix(prefix) { label.removeFirst(prefix.count) }
    while label.hasSuffix("/") { label.removeLast() }
    return label
}

private func metaParts(_ place: Place) -> [String] {
    var parts: [String] = []
    if let cuisine = place.cuisine {
        let words = cuisine.split(separator: ";").map { part -> String in
            let text = part.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "_", with: " ")
            return text.prefix(1).uppercased() + text.dropFirst()
        }.joined(separator: ", ")
        if !words.trimmingCharacters(in: .whitespaces).isEmpty { parts.append(words) }
    }
    if let op = place.operator, !op.trimmingCharacters(in: .whitespaces).isEmpty, op.caseInsensitiveCompare(place.name) != .orderedSame {
        parts.append(op)
    }
    if let network = place.network, !network.trimmingCharacters(in: .whitespaces).isEmpty,
       network.caseInsensitiveCompare(place.operator ?? "") != .orderedSame {
        parts.append(network)
    }
    return parts
}

/// Shares a place as text with an OpenStreetMap link, which every phone and browser can open.
func shareText(_ place: Place) -> String {
    let lat = String(format: "%.6f", locale: Locale(identifier: "en_US_POSIX"), place.point.lat)
    let lon = String(format: "%.6f", locale: Locale(identifier: "en_US_POSIX"), place.point.lon)
    let link = "https://www.openstreetmap.org/?mlat=\(lat)&mlon=\(lon)#map=18/\(lat)/\(lon)"
    return [place.name, place.address, link].compactMap { $0 }.joined(separator: "\n")
}

private func goodToKnowIcon(_ icon: String) -> String {
    switch icon {
    case "circle-parking": return "parkingsign.circle"
    case "accessibility": return "figure.roll"
    case "toilet": return "toilet"
    case "calendar-check": return "calendar.badge.checkmark"
    case "banknote": return "banknote"
    case "credit-card": return "creditcard"
    case "shopping-bag": return "bag"
    case "package": return "shippingbox"
    case "umbrella": return "umbrella"
    case "wifi": return "wifi"
    case "wifi-off": return "wifi.slash"
    case "paw-print": return "pawprint"
    case "cigarette": return "smoke"
    case "cigarette-off": return "nosign"
    default: return "info.circle"
    }
}
