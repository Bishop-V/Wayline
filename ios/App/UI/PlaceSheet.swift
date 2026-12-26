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

private enum PlaceTab: String, CaseIterable {
    case overview = "Overview", reviews = "Reviews", about = "About"
}

/// A place's sheet, laid out like the web place page: draggable between small, half and full height, with
/// Overview, Reviews and About tabs above photos and pill-shaped main actions docked at the bottom.
struct PlaceSheet: View {
    let place: Place
    var detent: SheetDetent = .half
    var availableHeight: CGFloat = 640
    var onDetentChange: (SheetDetent) -> Void = { _ in }
    var detailsLoading = false
    var departures: [Departure] = []
    var departuresLoading = false
    var departuresError: String?
    var photos: [PlacePhoto] = []
    var reviews: PlaceReviews?
    var reviewsError: String?
    var hourZone: TimeZone?
    var use24Hour = false
    var canStart = false
    let onDirections: () -> Void
    var onStart: () -> Void = {}
    /// The lists this place is on, to show Saved instead of Save.
    var savedIn: [String] = []
    var onSave: () -> Void = {}
    var placeQuestion: PlaceQuestion?
    var osmSignedIn = false
    var osmBusy = false
    var onAnswerQuestion: (PlaceQuestion, PlaceQuestionChoice) -> Void = { _, _ in }
    var onDismissQuestion: (PlaceQuestion) -> Void = { _ in }
    var onSuggestEdit: (() -> Void)?
    var onAddMissingPlaceHere: (() -> Void)?
    let onClose: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var hoursExpanded = false
    @State private var tab = PlaceTab.overview
    @State private var quickStarted = false

    var body: some View {
        let wheelchairKey = place.wheelchair?.trimmingCharacters(in: .whitespaces).lowercased()
        let wheelchairLabel = wheelchairKey.flatMap { GoodToKnow.wheelchairLabels[$0] }
        let wheelchairBadge = wheelchairKey == "yes" || wheelchairKey == "designated" || wheelchairKey == "limited"
        let evaluatedHours = place.openingHours.flatMap { PlaceHours.evaluate($0, clock24h: use24Hour, zone: hourZone) }

        DraggableSheetContainer(
            detent: detent,
            availableHeight: availableHeight,
            minHeight: 176,
            ignoresBottomSafeArea: true,
            onDetentChange: onDetentChange,
            header: {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(place.name).font(.title2).foregroundStyle(WaylineColors.onSurface)
                        if !place.subtitle.isEmpty || wheelchairBadge {
                            HStack(spacing: 6) {
                                if !place.subtitle.isEmpty {
                                    Text(place.subtitle).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                                }
                                if wheelchairBadge {
                                    Button { tab = .about } label: {
                                        Image(systemName: "figure.roll").font(.system(size: 13))
                                    }
                                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                                    .accessibilityLabel(wheelchairLabel ?? "")
                                }
                            }
                        }
                        if let evaluatedHours {
                            HStack(spacing: 0) {
                                Text(evaluatedHours.open ? "Open" : "Closed")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(evaluatedHours.open ? WaylineColors.primary : WaylineColors.error)
                                if !evaluatedHours.transition.isEmpty {
                                    Text(" · " + evaluatedHours.transition)
                                        .font(.caption)
                                        .foregroundStyle(WaylineColors.onSurfaceVariant)
                                }
                            }
                        }
                        if let summary = reviews?.summary, let average = summary.average, summary.count > 0 {
                            Text(String(format: "%.1f ★ · %ld review%@", average, summary.count, summary.count == 1 ? "" : "s"))
                                .font(.subheadline)
                                .foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                    }
                    .padding(.top, 2)
                    Spacer()
                    Button(action: onClose) {
                        Image(systemName: "xmark").frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Close")
                    .foregroundStyle(WaylineColors.onSurfaceVariant)
                }
                .padding(.leading, 20)
                .padding(.trailing, 8)
                .padding(.bottom, 6)
            },
            content: {
                if detent != .small {
                    Picker("Place details", selection: $tab) {
                        ForEach(PlaceTab.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 4)
                    if detailsLoading {
                        ProgressView().progressViewStyle(.linear).padding(.horizontal, 20)
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            switch tab {
                            case .overview: overview(evaluatedHours: evaluatedHours)
                            case .reviews: ReviewsTab(reviews: reviews, error: reviewsError, available: serverPlaceId(place) != nil)
                            case .about: about(wheelchairLabel: wheelchairLabel)
                            }
                        }
                        .padding(.horizontal, 20)
                        .padding(.vertical, 12)
                    }
                    .frame(maxHeight: .infinity)
                } else {
                    Spacer(minLength: 0)
                }
                Divider()
                actionBar
                    .padding(.horizontal, 20)
                    .padding(.top, 10)
                    .padding(.bottom, 12)
            }
        )
        .onChange(of: place.id) { _, _ in
            hoursExpanded = false
            tab = .overview
        }
    }

    /// Directions, Start, Save, Call and Share; Start and Call only when they work.
    private var actionBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                Button {
                    if quickStarted {
                        quickStarted = false
                        return
                    }
                    onDirections()
                } label: {
                    Label("Directions", systemImage: "arrow.triangle.turn.up.right.diamond")
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .simultaneousGesture(
                    LongPressGesture(minimumDuration: 0.5).onEnded { _ in
                        if canStart {
                            quickStarted = true
                            onStart()
                        }
                    }
                )
                if canStart {
                    Button(action: onStart) { Label("Start", systemImage: "location.north.fill") }
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                }
                Button(action: onSave) {
                    Label(savedIn.isEmpty ? "Save" : "Saved", systemImage: savedIn.isEmpty ? "bookmark" : "bookmark.fill")
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .accessibilityLabel(savedIn.isEmpty ? "Save to a list" : "Saved in " + savedIn.joined(separator: ", "))
                if let phone = place.phone, let url = phoneURL(phone) {
                    Button { openURL(url) } label: { Label("Call", systemImage: "phone") }
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                }
                ShareLink(item: shareText(place)) {
                    Label("Share", systemImage: "square.and.arrow.up")
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
            }
        }
    }

    @ViewBuilder private func overview(evaluatedHours: EvaluatedHours?) -> some View {
        if photos.count == 1, let single = photos.first {
            PhotoTile(photo: single, height: 150)
        } else if photos.count > 1 {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(photos) { photo in
                        PhotoTile(photo: photo, height: 148).frame(width: 220)
                    }
                }
            }
        }
        let facts = GoodToKnow.goodToKnowFacts(place)
        let hasContact = (place.address != nil) || place.openingHours != nil || place.website != nil || place.phone != nil
        if hasContact {
            Card {
                if let address = place.address {
                    DetailRow(icon: "mappin.and.ellipse", label: address, description: "Address")
                }
                if let evaluatedHours {
                    HoursRow(hours: evaluatedHours, expanded: $hoursExpanded)
                } else if let hours = place.openingHours, !hours.trimmingCharacters(in: .whitespaces).isEmpty {
                    DetailRow(icon: "clock", label: hours, description: "Hours")
                }
                if let website = place.website {
                    let lower = website.lowercased()
                    let address = lower.hasPrefix("http://") || lower.hasPrefix("https://") ? website : "https://" + website
                    DetailRow(icon: "globe", label: websiteLabel(website), description: "Website", isLink: true) {
                        if let url = URL(string: address) { openURL(url) }
                    }
                }
                if let phone = place.phone {
                    DetailRow(icon: "phone", label: phone, description: "Phone", isLink: true) {
                        if let url = phoneURL(phone) { openURL(url) }
                    }
                }
            }
        }
        if !facts.isEmpty {
            Card {
                Text("Good to know").font(.subheadline.weight(.semibold)).foregroundStyle(WaylineColors.onSurface)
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
            Card {
                DeparturesSection(
                    place: place, departures: departures, loading: departuresLoading,
                    error: departuresError, zone: hourZone, use24Hour: use24Hour
                )
            }
        }
        if place.isDroppedPin, let onAddMissingPlaceHere {
            Button(action: onAddMissingPlaceHere) {
                Label("Add a missing place here", systemImage: "plus.circle")
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.capsule)
        }
        if let placeQuestion {
            PlaceQuestionCard(
                question: placeQuestion,
                signedIn: osmSignedIn,
                busy: osmBusy,
                onChoose: { choice in onAnswerQuestion(placeQuestion, choice) },
                onDismiss: { onDismissQuestion(placeQuestion) }
            )
        }
    }

    @ViewBuilder private func about(wheelchairLabel: String?) -> some View {
        let links = osmLinks(place)
        Card {
            if place.address == nil {
                DetailRow(icon: "mappin.and.ellipse", label: String(format: "%.6f, %.6f", place.point.lat, place.point.lon), description: "Coordinates")
            }
            if let op = place.operator, !op.trimmingCharacters(in: .whitespaces).isEmpty, op != place.network {
                DetailRow(icon: "info.circle", label: "Operated by " + op, description: "Operator")
            }
            let meta = metaParts(place)
            if !meta.isEmpty {
                DetailRow(icon: "fork.knife", label: meta.joined(separator: " · "), description: "Details")
            }
            if let wheelchairLabel {
                DetailRow(icon: "figure.roll", label: wheelchairLabel, description: "Accessibility")
            }
            if let checkDate = place.checkDate, !checkDate.trimmingCharacters(in: .whitespaces).isEmpty {
                DetailRow(icon: "checkmark.circle", label: "Last checked \(checkDate)", description: "Last checked")
            }
        }
        VStack(alignment: .leading, spacing: 10) {
            if place.isDroppedPin, let onAddMissingPlaceHere {
                Button(action: onAddMissingPlaceHere) {
                    Label("Add a missing place here", systemImage: "plus.circle")
                }
            } else if let onSuggestEdit {
                Button(action: onSuggestEdit) {
                    Label("Suggest an edit", systemImage: "pencil")
                }
            }
            if let url = URL(string: links.view) {
                Link(destination: url) { Label("View or edit in OpenStreetMap", systemImage: "arrow.up.right.square") }
            }
            if let url = URL(string: links.report) {
                Link(destination: url) { Label("Report a map issue", systemImage: "exclamationmark.bubble") }
            }
        }
        .font(.subheadline)
        .foregroundStyle(WaylineColors.primary)
    }
}

/// Fields grouped on a card, as on the web place page.
private struct Card<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) { content }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(WaylineColors.surfaceVariant.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
    }
}

/// A photo with its credit; tapping it opens the photo's page on Wikimedia Commons.
private struct PhotoTile: View {
    let photo: PlacePhoto
    let height: CGFloat
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            if let url = URL(string: photo.page) { openURL(url) }
        } label: {
            ZStack(alignment: .bottomLeading) {
                AsyncImage(url: URL(string: photo.url)) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    WaylineColors.surfaceVariant
                }
                .frame(maxWidth: .infinity)
                .frame(height: height)
                .clipped()
                Text(photo.credit)
                    .font(.caption2)
                    .lineLimit(1)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(Color.black.opacity(0.55), in: RoundedRectangle(cornerRadius: 4))
                    .padding(6)
            }
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Photo by " + photo.credit)
    }
}

/// Reviews from Mangrove, the open review service, with each review's credit.
private struct ReviewsTab: View {
    let reviews: PlaceReviews?
    let error: String?
    let available: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let error {
                Text(error).font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
            } else if let reviews {
                if let average = reviews.summary.average, reviews.summary.count > 0 {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(String(format: "%.1f", average)).font(.largeTitle.weight(.semibold))
                        VStack(alignment: .leading) {
                            StarRow(stars: Int(average.rounded()))
                            Text("\(reviews.summary.count) rating\(reviews.summary.count == 1 ? "" : "s")")
                                .font(.footnote).foregroundStyle(WaylineColors.onSurfaceVariant)
                        }
                    }
                }
                if reviews.reviews.isEmpty {
                    Text(available ? "No reviews yet." : "Reviews show for places from the map's data.")
                        .font(.subheadline).foregroundStyle(WaylineColors.onSurfaceVariant)
                }
                ForEach(reviews.reviews) { review in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 8) {
                            Text(review.nickname?.isEmpty == false ? review.nickname! : "Someone")
                                .font(.subheadline.weight(.semibold))
                            if let stars = review.stars { StarRow(stars: stars) }
                            if let issued = review.issued.flatMap(parseInstant) {
                                Text(issued.formatted(date: .abbreviated, time: .omitted))
                                    .font(.footnote).foregroundStyle(WaylineColors.onSurfaceVariant)
                            }
                        }
                        if let opinion = review.opinion, !opinion.isEmpty {
                            Text(opinion).font(.subheadline).foregroundStyle(WaylineColors.onSurface)
                        }
                        Text(review.license).font(.caption).foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                    Divider()
                }
                if !reviews.reviews.isEmpty, let url = URL(string: "https://mangrove.reviews/") {
                    Link("Reviews from Mangrove", destination: url).font(.footnote)
                }
            } else {
                ProgressView()
            }
        }
    }
}

private struct StarRow: View {
    let stars: Int

    var body: some View {
        HStack(spacing: 1) {
            ForEach(1...5, id: \.self) { value in
                Image(systemName: value <= stars ? "star.fill" : "star").font(.system(size: 11))
            }
        }
        .foregroundStyle(WaylineColors.primary)
        .accessibilityElement()
        .accessibilityLabel("\(stars) out of 5 stars")
    }
}

private func phoneURL(_ phone: String) -> URL? {
    let first = phone.split(separator: ";").first.map(String.init) ?? phone
    let digits = first.filter { $0.isNumber || $0 == "+" }
    return digits.isEmpty ? nil : URL(string: "tel:" + digits)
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
                let groups = departureGroups(departures)
                ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                    if groups.count > 1 {
                        Text(group.kind.group).font(.footnote.weight(.semibold)).foregroundStyle(WaylineColors.onSurfaceVariant)
                    }
                    ForEach(Array(group.departures.prefix(8).enumerated()), id: \.offset) { _, departure in
                        DepartureRow(departure: departure, zone: zone, use24Hour: use24Hour)
                    }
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
        let background = UIColor.fromHex(departure.colors?.background).map { Color($0) } ?? WaylineColors.secondaryContainer
        let foreground = UIColor.fromHex(departure.colors?.text).map { Color($0) } ?? WaylineColors.onSecondaryContainer
        HStack(spacing: 10) {
            Text(departure.lineName.isEmpty ? departure.mode.lowercased() : departure.lineName)
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .foregroundStyle(foreground)
                .background(background, in: RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 2) {
                Text(departure.headsign.isEmpty ? departure.stopName : departure.headsign)
                    .font(.subheadline)
                    .lineLimit(1)
                    .foregroundStyle(WaylineColors.onSurface)
                if let platform = departure.platform {
                    Text(platform.label).font(.footnote).foregroundStyle(WaylineColors.onSurfaceVariant)
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(departureTime(departure.time, zone: zone ?? departure.timeZone.flatMap(TimeZone.init(identifier:)), use24Hour: use24Hour))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(WaylineColors.onSurface)
                if departure.isCancelled {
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
