import Foundation

public enum GoodToKnowKey: Sendable {
    case parking
    case wheelchair
    case toilets
    case reservation
    case payment
    case takeawayDelivery
    case outdoorSeating
    case wifi
    case dogs
    case smoking
}

public struct PracticalDetails: Equatable, Sendable {
    public var parking: String?
    public var toilets: String?
    public var reservation: String?
    public var payment: String?
    public var takeawayDelivery: String?
    public var outdoorSeating: String?
    public var wifi: String?
    public var dogs: String?
    public var smoking: String?

    public init(
        parking: String? = nil, toilets: String? = nil, reservation: String? = nil, payment: String? = nil,
        takeawayDelivery: String? = nil, outdoorSeating: String? = nil, wifi: String? = nil, dogs: String? = nil,
        smoking: String? = nil
    ) {
        self.parking = parking
        self.toilets = toilets
        self.reservation = reservation
        self.payment = payment
        self.takeawayDelivery = takeawayDelivery
        self.outdoorSeating = outdoorSeating
        self.wifi = wifi
        self.dogs = dogs
        self.smoking = smoking
    }
}

public struct GoodToKnowFact: Equatable, Sendable {
    public var key: GoodToKnowKey
    public var icon: String
    public var text: String
}

/// Mirrors src/good-to-know.ts rules and wording for OSM practical facts and the >= 2 display threshold.
public enum GoodToKnow {
    private static func norm(_ value: String?) -> String {
        value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    }

    private static func tokens(_ value: String?) -> [String] {
        norm(value).split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private static let parkingPriority: [(String, String)] = [
        ("no", "no"),
        ("private", "private"),
        ("customers", "customers"),
        ("free", "free"),
        ("fee", "paid"),
        ("underground", "underground"),
        ("multi-storey", "multi-storey"),
        ("rooftop", "rooftop"),
        ("garage", "garage"),
        ("garage_boxes", "garage"),
        ("carports", "covered"),
        ("sheds", "covered"),
        ("surface", "surface"),
        ("lot", "lot"),
        ("street_side", "street_side"),
        ("layby", "layby"),
        ("lane", "roadside"),
        ("on_kerb", "roadside"),
        ("half_on_kerb", "roadside"),
        ("shoulder", "roadside"),
        ("yes", "yes"),
    ]
    private static let feeEligibleParking: Set<String> = ["surface", "underground", "multi-storey", "rooftop", "lot", "garage", "covered"]

    private static func extractParking(_ tags: [String: String]) -> String? {
        let values = Set(tokens(tags["parking"]))
        let fee = norm(tags["parking:fee"])
        guard let kind = parkingPriority.first(where: { values.contains($0.0) })?.1 else {
            switch fee {
            case "no": return "free"
            case "yes": return "paid"
            default: return nil
            }
        }
        if ["no", "private", "customers", "free", "paid"].contains(kind) { return kind }
        if kind == "yes" {
            switch fee {
            case "no": return "free"
            case "yes": return "paid"
            default: return "yes"
            }
        }
        if feeEligibleParking.contains(kind) && (fee == "no" || fee == "yes") {
            return "\(fee == "no" ? "free" : "paid")-\(kind)"
        }
        return kind
    }

    private static func extractToilets(_ tags: [String: String]) -> String? {
        let toilets = norm(tags["toilets"])
        let access = norm(tags["toilets:access"])
        let wheelchair = norm(tags["toilets:wheelchair"])
        if toilets == "no" { return "no" }
        if ["yes", "customers", "public", "permissive"].contains(toilets) {
            let scope: String
            if toilets == "customers" || access == "customers" {
                scope = "customers"
            } else if toilets == "public" || access == "public" {
                scope = "public"
            } else {
                scope = ""
            }
            switch wheelchair {
            case "yes", "designated": return scope.isEmpty ? "accessible" : "\(scope)-accessible"
            case "limited": return scope.isEmpty ? "limited-wheelchair" : "\(scope)-limited"
            case "no": return scope.isEmpty ? "no-wheelchair" : "\(scope)-no-wheelchair"
            default: return scope.isEmpty ? "yes" : scope
            }
        }
        if toilets.isEmpty {
            switch wheelchair {
            case "yes", "designated": return "accessible"
            case "limited": return "limited-wheelchair"
            case "no": return "wheelchair-only-no"
            default: return nil
            }
        }
        return nil
    }

    private static let reservationMap: [String: String] = [
        "yes": "yes",
        "no": "no",
        "required": "required",
        "only": "required",
        "recommended": "recommended",
        "optional": "optional",
        "members": "members",
    ]

    private static let cardBrandKeys: Set<String> = [
        "cards", "visa", "mastercard", "american_express", "discover_card", "maestro",
        "girocard", "v_pay", "unionpay", "jcb", "diners_club", "visa_debit", "visa_electron", "dkv", "uta",
    ]
    private static let contactlessKeys: Set<String> = ["contactless", "mastercard_contactless", "apple_pay", "google_pay"]
    private static let mobilePayKeys: Set<String> = ["app", "paypal", "alipay", "wechat", "upi", "blik"]
    private static let cryptoKeys: Set<String> = ["cryptocurrencies", "bitcoin"]
    private static let storedValueKeys: Set<String> = ["electronic_purses", "prepaid_ticket", "account_cards", "clipper", "ep_easycard", "ep_ipass"]

    private static func extractPayment(_ tags: [String: String]) -> String? {
        var cash = norm(tags["payment:cash"])
        if cash.isEmpty && (norm(tags["payment:coins"]) == "yes" || norm(tags["payment:notes"]) == "yes") {
            cash = "yes"
        }
        let cardsExplicit = norm(tags["payment:cards"])
        let creditCards = norm(tags["payment:credit_cards"])
        let debitCards = norm(tags["payment:debit_cards"])
        var brandCardYes = false
        var contactlessYes = false
        var mobileYes = false
        var cryptoYes = false
        var chequeYes = false
        var storedValueYes = false

        for (key, raw) in tags {
            guard key.hasPrefix("payment:"), norm(raw) == "yes" else { continue }
            let method = String(key.dropFirst("payment:".count))
            if cardBrandKeys.contains(method) {
                brandCardYes = true
            } else if contactlessKeys.contains(method) {
                contactlessYes = true
            } else if mobilePayKeys.contains(method) {
                mobileYes = true
            } else if cryptoKeys.contains(method) {
                cryptoYes = true
            } else if method == "cheque" {
                chequeYes = true
            } else if storedValueKeys.contains(method) {
                storedValueYes = true
            }
        }

        let anyCardYes = brandCardYes || creditCards == "yes" || debitCards == "yes"
        let noCards = cardsExplicit == "no" || (!anyCardYes && creditCards == "no" && debitCards == "no")
        var accepted: [String] = []
        if cash == "yes" { accepted.append("cash") }
        if cardsExplicit == "yes" || brandCardYes || (creditCards == "yes" && debitCards == "yes") {
            accepted.append("cards")
        } else if creditCards == "yes" {
            accepted.append("credit-cards")
        } else if debitCards == "yes" {
            accepted.append("debit-cards")
        }
        if contactlessYes { accepted.append("contactless") }
        if mobileYes { accepted.append("mobile") }
        if cryptoYes { accepted.append("crypto") }
        if chequeYes && accepted.isEmpty { accepted.append("cheque") }
        if storedValueYes && accepted.isEmpty { accepted.append("stored-value") }

        if cash == "only" || (cash == "yes" && noCards && accepted.count == 1) {
            return "cash-only"
        }
        var parts = accepted
        if cash == "no" { parts.append("!cash") }
        if noCards && !anyCardYes { parts.append("!cards") }
        return parts.isEmpty ? nil : parts.joined(separator: ",")
    }

    private static func extractTakeawayDelivery(_ tags: [String: String]) -> String? {
        let allowed: Set<String> = ["yes", "no", "only"]
        let takeawayValue = norm(tags["takeaway"])
        let deliveryValue = norm(tags["delivery"])
        let takeaway = allowed.contains(takeawayValue) ? takeawayValue : ""
        let delivery = allowed.contains(deliveryValue) ? deliveryValue : ""
        switch (takeaway, delivery) {
        case ("", ""): return nil
        case ("only", "yes"): return "takeaway-only+delivery"
        case ("only", _): return "takeaway-only"
        case (_, "only"): return "delivery-only"
        case ("yes", "yes"): return "both"
        case ("yes", "no"): return "takeaway,!delivery"
        case ("yes", _): return "takeaway"
        case ("no", "yes"): return "delivery,!takeaway"
        case (_, "yes"): return "delivery"
        case ("no", "no"): return "none"
        case ("no", _): return "!takeaway"
        case (_, "no"): return "!delivery"
        default: return nil
        }
    }

    private static let outdoorYes: Set<String> = ["yes", "sidewalk", "terrace", "patio", "garden", "street", "pedestrian_zone"]

    private static func extractOutdoorSeating(_ tags: [String: String]) -> String? {
        let value = norm(tags["outdoor_seating"])
        if outdoorYes.contains(value) { return "yes" }
        return value == "no" ? "no" : nil
    }

    private static func extractWifi(_ tags: [String: String]) -> String? {
        let values = tokens(tags["internet_access"])
        let fee = norm(tags["internet_access:fee"])
        let wifi = norm(tags["wifi"])
        let feeSuffix: String
        if fee == "no" || wifi == "free" {
            feeSuffix = "-free"
        } else if fee == "yes" {
            feeSuffix = "-paid"
        } else if fee == "customers" {
            feeSuffix = "-customers"
        } else {
            feeSuffix = ""
        }
        if values.contains("wlan") || (values.isEmpty && (wifi == "yes" || wifi == "free")) { return "wlan" + feeSuffix }
        if values.contains("yes") { return "yes" + feeSuffix }
        if values.contains("wired") { return "wired" }
        if values.contains("terminal") { return "terminal" }
        if values.contains("no") || (values.isEmpty && wifi == "no") { return "no" }
        return nil
    }

    private static let dogMap: [String: String] = ["yes": "yes", "leashed": "leashed", "unleashed": "unleashed", "outside": "outside", "no": "no"]
    private static let smokingMap: [String: String] = ["no": "no", "outside": "outside", "separated": "area", "isolated": "area", "yes": "yes", "dedicated": "dedicated"]

    public static func extractPracticalDetails(_ tags: [String: String]) -> PracticalDetails? {
        let dog = norm(tags["dog"])
        let details = PracticalDetails(
            parking: extractParking(tags),
            toilets: extractToilets(tags),
            reservation: reservationMap[norm(tags["reservation"])],
            payment: extractPayment(tags),
            takeawayDelivery: extractTakeawayDelivery(tags),
            outdoorSeating: extractOutdoorSeating(tags),
            wifi: extractWifi(tags),
            dogs: dogMap[dog.isEmpty ? norm(tags["dogs"]) : dog],
            smoking: smokingMap[norm(tags["smoking"])]
        )
        return details == PracticalDetails() ? nil : details
    }

    private static let parkingLabels: [String: String] = [
        "yes": "Parking available",
        "free": "Free parking",
        "paid": "Paid parking",
        "no": "No parking",
        "customers": "Customer parking",
        "private": "Private parking",
        "surface": "Surface parking",
        "free-surface": "Free surface parking",
        "paid-surface": "Paid surface parking",
        "underground": "Underground parking",
        "free-underground": "Free underground parking",
        "paid-underground": "Paid underground parking",
        "multi-storey": "Multi-level parking",
        "free-multi-storey": "Free multi-level parking",
        "paid-multi-storey": "Paid multi-level parking",
        "rooftop": "Rooftop parking",
        "free-rooftop": "Free rooftop parking",
        "paid-rooftop": "Paid rooftop parking",
        "lot": "Parking lot",
        "free-lot": "Free parking lot",
        "paid-lot": "Paid parking lot",
        "garage": "Parking garage",
        "free-garage": "Free parking garage",
        "paid-garage": "Paid parking garage",
        "covered": "Covered parking",
        "free-covered": "Free covered parking",
        "paid-covered": "Paid covered parking",
        "street_side": "Street-side parking",
        "roadside": "Roadside parking",
        "layby": "Lay-by parking",
    ]

    public static let wheelchairLabels: [String: String] = [
        "yes": "Wheelchair accessible",
        "designated": "Wheelchair accessible",
        "limited": "Limited wheelchair access",
        "no": "No wheelchair access",
    ]

    private static let toiletsLabels: [String: String] = [
        "yes": "Toilets available",
        "no": "No toilets",
        "customers": "Toilets for customers",
        "public": "Public toilets",
        "accessible": "Wheelchair-accessible toilets",
        "customers-accessible": "Accessible toilets for customers",
        "public-accessible": "Accessible public toilets",
        "limited-wheelchair": "Toilets (limited wheelchair access)",
        "customers-limited": "Customer toilets (limited wheelchair access)",
        "public-limited": "Public toilets (limited wheelchair access)",
        "no-wheelchair": "Toilets (not wheelchair accessible)",
        "customers-no-wheelchair": "Customer toilets (not wheelchair accessible)",
        "public-no-wheelchair": "Public toilets (not wheelchair accessible)",
        "wheelchair-only-no": "Toilets not wheelchair accessible",
    ]

    private static let reservationLabels: [String: String] = [
        "yes": "Reservations accepted",
        "no": "Reservations not accepted",
        "required": "Reservations required",
        "recommended": "Reservations recommended",
        "optional": "Reservations optional",
        "members": "Reservations for members",
    ]

    private static let paymentItemLabels: [String: String] = [
        "cash": "cash",
        "cards": "cards",
        "credit-cards": "credit cards",
        "debit-cards": "debit cards",
        "contactless": "contactless",
        "mobile": "mobile pay",
        "crypto": "crypto",
        "cheque": "checks",
        "stored-value": "prepaid cards",
    ]

    private static func joinEnglish(_ items: [String]) -> String {
        switch items.count {
        case 0: return ""
        case 1: return items[0]
        case 2: return "\(items[0]) and \(items[1])"
        default: return items.dropLast().joined(separator: ", ") + " and " + items[items.count - 1]
        }
    }

    private static func capitalize(_ text: String) -> String {
        text.prefix(1).uppercased() + text.dropFirst()
    }

    private static func formatPayment(_ value: String) -> (String, String)? {
        if value == "cash-only" { return ("banknote", "Cash only") }
        let parts = value.split(separator: ",").map(String.init).filter { !$0.isEmpty }
        if parts.isEmpty { return nil }
        let noCash = parts.contains("!cash")
        let noCards = parts.contains("!cards")
        let positive = parts.filter { !$0.hasPrefix("!") }
        if positive.isEmpty {
            if noCash && noCards { return ("credit-card", "No cash or cards") }
            if noCash { return ("credit-card", "Cash not accepted") }
            if noCards { return ("banknote", "No payment cards") }
            return nil
        }
        let glyph = positive.count == 1 && positive[0] == "cash" ? "banknote" : "credit-card"
        let words = positive.compactMap { paymentItemLabels[$0] }
        if words.isEmpty { return nil }
        var text: String
        if words.count == 1 && !noCash && !noCards {
            switch positive[0] {
            case "contactless": text = "Contactless payment"
            case "mobile": text = "Mobile payment"
            case "crypto": text = "Cryptocurrency accepted"
            default: text = "\(capitalize(words[0])) accepted"
            }
        } else {
            let joined = capitalize(joinEnglish(words))
            if noCash && words.count > 2 {
                text = joined
            } else if words.count <= 2 {
                text = "\(joined) accepted"
            } else {
                text = joined
            }
        }
        if noCash {
            text += " (no cash)"
        } else if noCards {
            text += " (no cards)"
        }
        return (glyph, text)
    }

    private static let takeawayDeliveryFacts: [String: (String, String)] = [
        "both": ("shopping-bag", "Takeaway and delivery"),
        "takeaway-only+delivery": ("shopping-bag", "Takeaway and delivery (no dine-in)"),
        "takeaway-only": ("shopping-bag", "Takeaway only"),
        "delivery-only": ("package", "Delivery only"),
        "takeaway": ("shopping-bag", "Takeaway available"),
        "takeaway,!delivery": ("shopping-bag", "Takeaway · no delivery"),
        "delivery": ("package", "Delivery available"),
        "delivery,!takeaway": ("package", "Delivery · no takeaway"),
        "none": ("shopping-bag", "No takeaway or delivery"),
        "!takeaway": ("shopping-bag", "No takeaway"),
        "!delivery": ("package", "No delivery"),
    ]

    private static let outdoorSeatingLabels: [String: String] = ["yes": "Outdoor seating", "no": "No outdoor seating"]

    private static let wifiFacts: [String: (String, String)] = [
        "wlan-free": ("wifi", "Free Wi-Fi"),
        "wlan-paid": ("wifi", "Paid Wi-Fi"),
        "wlan-customers": ("wifi", "Wi-Fi for customers"),
        "wlan": ("wifi", "Wi-Fi available"),
        "yes-free": ("wifi", "Free internet access"),
        "yes-paid": ("wifi", "Paid internet access"),
        "yes-customers": ("wifi", "Internet for customers"),
        "yes": ("wifi", "Internet access"),
        "wired": ("wifi", "Wired internet"),
        "terminal": ("wifi", "Computer terminals"),
        "no": ("wifi-off", "No Wi-Fi"),
    ]

    private static let dogLabels: [String: String] = [
        "yes": "Dogs allowed",
        "leashed": "Dogs allowed on leash",
        "unleashed": "Dogs allowed off leash",
        "outside": "Dogs allowed outside",
        "no": "No dogs allowed",
    ]

    private static let smokingFacts: [String: (String, String)] = [
        "no": ("cigarette-off", "No smoking"),
        "outside": ("cigarette", "Smoking outside only"),
        "area": ("cigarette", "Designated smoking area"),
        "yes": ("cigarette", "Smoking allowed"),
        "dedicated": ("cigarette", "Smoking venue"),
    ]

    public static func allPracticalFacts(_ place: Place) -> [GoodToKnowFact] {
        let details = place.practicalDetails
        var facts: [GoodToKnowFact] = []
        func add(_ key: GoodToKnowKey, _ icon: String, _ text: String?) {
            if let text { facts.append(GoodToKnowFact(key: key, icon: icon, text: text)) }
        }
        func addFact(_ key: GoodToKnowKey, _ fact: (String, String)?) {
            if let fact { facts.append(GoodToKnowFact(key: key, icon: fact.0, text: fact.1)) }
        }
        if let parking = details?.parking { add(.parking, "circle-parking", parkingLabels[parking]) }
        if let label = wheelchairLabels[norm(place.wheelchair)] { add(.wheelchair, "accessibility", label) }
        if let toilets = details?.toilets { add(.toilets, "toilet", toiletsLabels[toilets]) }
        if let reservation = details?.reservation { add(.reservation, "calendar-check", reservationLabels[reservation]) }
        if let payment = details?.payment { addFact(.payment, formatPayment(payment)) }
        if let value = details?.takeawayDelivery { addFact(.takeawayDelivery, takeawayDeliveryFacts[value]) }
        if let value = details?.outdoorSeating { add(.outdoorSeating, "umbrella", outdoorSeatingLabels[value]) }
        if let value = details?.wifi { addFact(.wifi, wifiFacts[value]) }
        if let value = details?.dogs { add(.dogs, "paw-print", dogLabels[value]) }
        if let value = details?.smoking { addFact(.smoking, smokingFacts[value]) }
        return facts
    }

    /// Returns "Good to know" facts only when at least two exist, matching the web app.
    public static func goodToKnowFacts(_ place: Place) -> [GoodToKnowFact] {
        let facts = allPracticalFacts(place)
        return facts.count >= 2 ? facts : []
    }

    public static func goodToKnowFromTags(_ tags: [String: String]) -> [GoodToKnowFact] {
        goodToKnowFacts(Place(
            id: "", name: "", point: LonLat(0, 0), kind: "place",
            wheelchair: tags["wheelchair"], practicalDetails: extractPracticalDetails(tags)
        ))
    }
}
