package io.github.bishop_v.wayline.core

import kotlinx.serialization.Serializable

enum class GoodToKnowKey {
    PARKING,
    WHEELCHAIR,
    TOILETS,
    RESERVATION,
    PAYMENT,
    TAKEAWAY_DELIVERY,
    OUTDOOR_SEATING,
    WIFI,
    DOGS,
    SMOKING,
}

@Serializable
data class PracticalDetails(
    val parking: String? = null,
    val toilets: String? = null,
    val reservation: String? = null,
    val payment: String? = null,
    val takeawayDelivery: String? = null,
    val outdoorSeating: String? = null,
    val wifi: String? = null,
    val dogs: String? = null,
    val smoking: String? = null,
)

data class GoodToKnowFact(
    val key: GoodToKnowKey,
    val icon: String,
    val text: String,
)

/** Mirrors src/good-to-know.ts rules and wording for OSM practical facts and the >= 2 display threshold. */
object GoodToKnow {
    private fun norm(value: String?): String = value?.trim()?.lowercase() ?: ""
    private fun tokens(value: String?): List<String> =
        norm(value).split(';').map { it.trim() }.filter { it.isNotEmpty() }

    private val parkingPriority = listOf(
        "no" to "no",
        "private" to "private",
        "customers" to "customers",
        "free" to "free",
        "fee" to "paid",
        "underground" to "underground",
        "multi-storey" to "multi-storey",
        "rooftop" to "rooftop",
        "garage" to "garage",
        "garage_boxes" to "garage",
        "carports" to "covered",
        "sheds" to "covered",
        "surface" to "surface",
        "lot" to "lot",
        "street_side" to "street_side",
        "layby" to "layby",
        "lane" to "roadside",
        "on_kerb" to "roadside",
        "half_on_kerb" to "roadside",
        "shoulder" to "roadside",
        "yes" to "yes",
    )
    private val feeEligibleParking = setOf("surface", "underground", "multi-storey", "rooftop", "lot", "garage", "covered")

    private fun extractParking(tags: Map<String, String>): String? {
        val values = tokens(tags["parking"]).toSet()
        val fee = norm(tags["parking:fee"])
        val kind = parkingPriority.firstOrNull { (tagValue, _) -> tagValue in values }?.second
        return when {
            kind == null -> when (fee) {
                "no" -> "free"
                "yes" -> "paid"
                else -> null
            }
            kind in setOf("no", "private", "customers", "free", "paid") -> kind
            kind == "yes" -> when (fee) {
                "no" -> "free"
                "yes" -> "paid"
                else -> "yes"
            }
            kind in feeEligibleParking && (fee == "no" || fee == "yes") ->
                "${if (fee == "no") "free" else "paid"}-$kind"
            else -> kind
        }
    }

    private fun extractToilets(tags: Map<String, String>): String? {
        val toilets = norm(tags["toilets"])
        val access = norm(tags["toilets:access"])
        val wheelchair = norm(tags["toilets:wheelchair"])
        if (toilets == "no") return "no"
        if (toilets in setOf("yes", "customers", "public", "permissive")) {
            val scope = when {
                toilets == "customers" || access == "customers" -> "customers"
                toilets == "public" || access == "public" -> "public"
                else -> ""
            }
            return when (wheelchair) {
                "yes", "designated" -> if (scope.isNotEmpty()) "$scope-accessible" else "accessible"
                "limited" -> if (scope.isNotEmpty()) "$scope-limited" else "limited-wheelchair"
                "no" -> if (scope.isNotEmpty()) "$scope-no-wheelchair" else "no-wheelchair"
                else -> scope.ifEmpty { "yes" }
            }
        }
        if (toilets.isEmpty()) {
            return when (wheelchair) {
                "yes", "designated" -> "accessible"
                "limited" -> "limited-wheelchair"
                "no" -> "wheelchair-only-no"
                else -> null
            }
        }
        return null
    }

    private val reservationMap = mapOf(
        "yes" to "yes",
        "no" to "no",
        "required" to "required",
        "only" to "required",
        "recommended" to "recommended",
        "optional" to "optional",
        "members" to "members",
    )

    private val cardBrandKeys = setOf(
        "cards", "visa", "mastercard", "american_express", "discover_card", "maestro",
        "girocard", "v_pay", "unionpay", "jcb", "diners_club", "visa_debit", "visa_electron", "dkv", "uta",
    )
    private val contactlessKeys = setOf("contactless", "mastercard_contactless", "apple_pay", "google_pay")
    private val mobilePayKeys = setOf("app", "paypal", "alipay", "wechat", "upi", "blik")
    private val cryptoKeys = setOf("cryptocurrencies", "bitcoin")
    private val storedValueKeys = setOf("electronic_purses", "prepaid_ticket", "account_cards", "clipper", "ep_easycard", "ep_ipass")

    private fun extractPayment(tags: Map<String, String>): String? {
        var cash = norm(tags["payment:cash"])
        if (cash.isEmpty() && (norm(tags["payment:coins"]) == "yes" || norm(tags["payment:notes"]) == "yes")) {
            cash = "yes"
        }
        val cardsExplicit = norm(tags["payment:cards"])
        val creditCards = norm(tags["payment:credit_cards"])
        val debitCards = norm(tags["payment:debit_cards"])
        var brandCardYes = false
        var contactlessYes = false
        var mobileYes = false
        var cryptoYes = false
        var chequeYes = false
        var storedValueYes = false

        for ((key, raw) in tags) {
            if (!key.startsWith("payment:") || norm(raw) != "yes") continue
            when (val method = key.removePrefix("payment:")) {
                in cardBrandKeys -> brandCardYes = true
                in contactlessKeys -> contactlessYes = true
                in mobilePayKeys -> mobileYes = true
                in cryptoKeys -> cryptoYes = true
                "cheque" -> chequeYes = true
                in storedValueKeys -> storedValueYes = true
            }
        }

        val anyCardYes = brandCardYes || creditCards == "yes" || debitCards == "yes"
        val noCards = cardsExplicit == "no" || (!anyCardYes && creditCards == "no" && debitCards == "no")
        val accepted = mutableListOf<String>()
        if (cash == "yes") accepted += "cash"
        if (cardsExplicit == "yes" || brandCardYes || (creditCards == "yes" && debitCards == "yes")) {
            accepted += "cards"
        } else if (creditCards == "yes") {
            accepted += "credit-cards"
        } else if (debitCards == "yes") {
            accepted += "debit-cards"
        }
        if (contactlessYes) accepted += "contactless"
        if (mobileYes) accepted += "mobile"
        if (cryptoYes) accepted += "crypto"
        if (chequeYes && accepted.isEmpty()) accepted += "cheque"
        if (storedValueYes && accepted.isEmpty()) accepted += "stored-value"

        if (cash == "only" || (cash == "yes" && noCards && accepted.size == 1)) {
            return "cash-only"
        }
        val parts = accepted.toMutableList()
        if (cash == "no") parts += "!cash"
        if (noCards && !anyCardYes) parts += "!cards"
        return parts.takeIf { it.isNotEmpty() }?.joinToString(",")
    }

    private fun extractTakeawayDelivery(tags: Map<String, String>): String? {
        val takeaway = norm(tags["takeaway"]).takeIf { it in setOf("yes", "no", "only") } ?: ""
        val delivery = norm(tags["delivery"]).takeIf { it in setOf("yes", "no", "only") } ?: ""
        return when {
            takeaway.isEmpty() && delivery.isEmpty() -> null
            takeaway == "only" && delivery == "yes" -> "takeaway-only+delivery"
            takeaway == "only" -> "takeaway-only"
            delivery == "only" -> "delivery-only"
            takeaway == "yes" && delivery == "yes" -> "both"
            takeaway == "yes" && delivery == "no" -> "takeaway,!delivery"
            takeaway == "yes" -> "takeaway"
            delivery == "yes" && takeaway == "no" -> "delivery,!takeaway"
            delivery == "yes" -> "delivery"
            takeaway == "no" && delivery == "no" -> "none"
            takeaway == "no" -> "!takeaway"
            delivery == "no" -> "!delivery"
            else -> null
        }
    }

    private val outdoorYes = setOf("yes", "sidewalk", "terrace", "patio", "garden", "street", "pedestrian_zone")

    private fun extractOutdoorSeating(tags: Map<String, String>): String? = when (norm(tags["outdoor_seating"])) {
        in outdoorYes -> "yes"
        "no" -> "no"
        else -> null
    }

    private fun extractWifi(tags: Map<String, String>): String? {
        val values = tokens(tags["internet_access"])
        val fee = norm(tags["internet_access:fee"])
        val wifi = norm(tags["wifi"])
        val feeSuffix = when {
            fee == "no" || wifi == "free" -> "-free"
            fee == "yes" -> "-paid"
            fee == "customers" -> "-customers"
            else -> ""
        }
        return when {
            "wlan" in values || (values.isEmpty() && wifi in setOf("yes", "free")) -> "wlan$feeSuffix"
            "yes" in values -> "yes$feeSuffix"
            "wired" in values -> "wired"
            "terminal" in values -> "terminal"
            "no" in values || (values.isEmpty() && wifi == "no") -> "no"
            else -> null
        }
    }

    private val dogMap = mapOf("yes" to "yes", "leashed" to "leashed", "unleashed" to "unleashed", "outside" to "outside", "no" to "no")
    private val smokingMap = mapOf("no" to "no", "outside" to "outside", "separated" to "area", "isolated" to "area", "yes" to "yes", "dedicated" to "dedicated")

    fun extractPracticalDetails(tags: Map<String, String>): PracticalDetails? {
        val details = PracticalDetails(
            parking = extractParking(tags),
            toilets = extractToilets(tags),
            reservation = reservationMap[norm(tags["reservation"])],
            payment = extractPayment(tags),
            takeawayDelivery = extractTakeawayDelivery(tags),
            outdoorSeating = extractOutdoorSeating(tags),
            wifi = extractWifi(tags),
            dogs = dogMap[norm(tags["dog"]).ifEmpty { norm(tags["dogs"]) }],
            smoking = smokingMap[norm(tags["smoking"])],
        )
        return details.takeIf {
            it.parking != null || it.toilets != null || it.reservation != null || it.payment != null ||
                it.takeawayDelivery != null || it.outdoorSeating != null || it.wifi != null ||
                it.dogs != null || it.smoking != null
        }
    }

    private val parkingLabels = mapOf(
        "yes" to "Parking available",
        "free" to "Free parking",
        "paid" to "Paid parking",
        "no" to "No parking",
        "customers" to "Customer parking",
        "private" to "Private parking",
        "surface" to "Surface parking",
        "free-surface" to "Free surface parking",
        "paid-surface" to "Paid surface parking",
        "underground" to "Underground parking",
        "free-underground" to "Free underground parking",
        "paid-underground" to "Paid underground parking",
        "multi-storey" to "Multi-level parking",
        "free-multi-storey" to "Free multi-level parking",
        "paid-multi-storey" to "Paid multi-level parking",
        "rooftop" to "Rooftop parking",
        "free-rooftop" to "Free rooftop parking",
        "paid-rooftop" to "Paid rooftop parking",
        "lot" to "Parking lot",
        "free-lot" to "Free parking lot",
        "paid-lot" to "Paid parking lot",
        "garage" to "Parking garage",
        "free-garage" to "Free parking garage",
        "paid-garage" to "Paid parking garage",
        "covered" to "Covered parking",
        "free-covered" to "Free covered parking",
        "paid-covered" to "Paid covered parking",
        "street_side" to "Street-side parking",
        "roadside" to "Roadside parking",
        "layby" to "Lay-by parking",
    )

    val wheelchairLabels = mapOf(
        "yes" to "Wheelchair accessible",
        "designated" to "Wheelchair accessible",
        "limited" to "Limited wheelchair access",
        "no" to "No wheelchair access",
    )

    private val toiletsLabels = mapOf(
        "yes" to "Toilets available",
        "no" to "No toilets",
        "customers" to "Toilets for customers",
        "public" to "Public toilets",
        "accessible" to "Wheelchair-accessible toilets",
        "customers-accessible" to "Accessible toilets for customers",
        "public-accessible" to "Accessible public toilets",
        "limited-wheelchair" to "Toilets (limited wheelchair access)",
        "customers-limited" to "Customer toilets (limited wheelchair access)",
        "public-limited" to "Public toilets (limited wheelchair access)",
        "no-wheelchair" to "Toilets (not wheelchair accessible)",
        "customers-no-wheelchair" to "Customer toilets (not wheelchair accessible)",
        "public-no-wheelchair" to "Public toilets (not wheelchair accessible)",
        "wheelchair-only-no" to "Toilets not wheelchair accessible",
    )

    private val reservationLabels = mapOf(
        "yes" to "Reservations accepted",
        "no" to "Reservations not accepted",
        "required" to "Reservations required",
        "recommended" to "Reservations recommended",
        "optional" to "Reservations optional",
        "members" to "Reservations for members",
    )

    private val paymentItemLabels = mapOf(
        "cash" to "cash",
        "cards" to "cards",
        "credit-cards" to "credit cards",
        "debit-cards" to "debit cards",
        "contactless" to "contactless",
        "mobile" to "mobile pay",
        "crypto" to "crypto",
        "cheque" to "checks",
        "stored-value" to "prepaid cards",
    )

    private fun joinEnglish(items: List<String>): String = when (items.size) {
        0 -> ""
        1 -> items[0]
        2 -> "${items[0]} and ${items[1]}"
        else -> "${items.dropLast(1).joinToString(", ")} and ${items.last()}"
    }

    private fun capitalize(text: String): String =
        if (text.isEmpty()) "" else text[0].uppercaseChar() + text.substring(1)

    private fun formatPayment(value: String): Pair<String, String>? {
        if (value == "cash-only") return "banknote" to "Cash only"
        val parts = value.split(',').filter { it.isNotEmpty() }
        if (parts.isEmpty()) return null
        val noCash = "!cash" in parts
        val noCards = "!cards" in parts
        val positive = parts.filterNot { it.startsWith("!") }
        if (positive.isEmpty()) {
            return when {
                noCash && noCards -> "credit-card" to "No cash or cards"
                noCash -> "credit-card" to "Cash not accepted"
                noCards -> "banknote" to "No payment cards"
                else -> null
            }
        }
        val glyph = if (positive.size == 1 && positive[0] == "cash") "banknote" else "credit-card"
        val words = positive.mapNotNull { paymentItemLabels[it] }
        if (words.isEmpty()) return null
        var text = if (words.size == 1 && !noCash && !noCards) {
            when (positive[0]) {
                "contactless" -> "Contactless payment"
                "mobile" -> "Mobile payment"
                "crypto" -> "Cryptocurrency accepted"
                else -> "${capitalize(words[0])} accepted"
            }
        } else {
            val joined = capitalize(joinEnglish(words))
            when {
                noCash && words.size > 2 -> joined
                words.size <= 2 -> "$joined accepted"
                else -> joined
            }
        }
        if (noCash) text += " (no cash)" else if (noCards) text += " (no cards)"
        return glyph to text
    }

    private val takeawayDeliveryFacts = mapOf(
        "both" to ("shopping-bag" to "Takeaway and delivery"),
        "takeaway-only+delivery" to ("shopping-bag" to "Takeaway and delivery (no dine-in)"),
        "takeaway-only" to ("shopping-bag" to "Takeaway only"),
        "delivery-only" to ("package" to "Delivery only"),
        "takeaway" to ("shopping-bag" to "Takeaway available"),
        "takeaway,!delivery" to ("shopping-bag" to "Takeaway · no delivery"),
        "delivery" to ("package" to "Delivery available"),
        "delivery,!takeaway" to ("package" to "Delivery · no takeaway"),
        "none" to ("shopping-bag" to "No takeaway or delivery"),
        "!takeaway" to ("shopping-bag" to "No takeaway"),
        "!delivery" to ("package" to "No delivery"),
    )

    private val outdoorSeatingLabels = mapOf("yes" to "Outdoor seating", "no" to "No outdoor seating")

    private val wifiFacts = mapOf(
        "wlan-free" to ("wifi" to "Free Wi-Fi"),
        "wlan-paid" to ("wifi" to "Paid Wi-Fi"),
        "wlan-customers" to ("wifi" to "Wi-Fi for customers"),
        "wlan" to ("wifi" to "Wi-Fi available"),
        "yes-free" to ("wifi" to "Free internet access"),
        "yes-paid" to ("wifi" to "Paid internet access"),
        "yes-customers" to ("wifi" to "Internet for customers"),
        "yes" to ("wifi" to "Internet access"),
        "wired" to ("wifi" to "Wired internet"),
        "terminal" to ("wifi" to "Computer terminals"),
        "no" to ("wifi-off" to "No Wi-Fi"),
    )

    private val dogLabels = mapOf(
        "yes" to "Dogs allowed",
        "leashed" to "Dogs allowed on leash",
        "unleashed" to "Dogs allowed off leash",
        "outside" to "Dogs allowed outside",
        "no" to "No dogs allowed",
    )

    private val smokingFacts = mapOf(
        "no" to ("cigarette-off" to "No smoking"),
        "outside" to ("cigarette" to "Smoking outside only"),
        "area" to ("cigarette" to "Designated smoking area"),
        "yes" to ("cigarette" to "Smoking allowed"),
        "dedicated" to ("cigarette" to "Smoking venue"),
    )

    fun allPracticalFacts(place: Place): List<GoodToKnowFact> {
        val details = place.practicalDetails
        val facts = mutableListOf<GoodToKnowFact>()
        fun add(key: GoodToKnowKey, icon: String, text: String?) {
            if (text != null) facts += GoodToKnowFact(key, icon, text)
        }
        details?.parking?.let { add(GoodToKnowKey.PARKING, "circle-parking", parkingLabels[it]) }
        wheelchairLabels[norm(place.wheelchair)]?.let { add(GoodToKnowKey.WHEELCHAIR, "accessibility", it) }
        details?.toilets?.let { add(GoodToKnowKey.TOILETS, "toilet", toiletsLabels[it]) }
        details?.reservation?.let { add(GoodToKnowKey.RESERVATION, "calendar-check", reservationLabels[it]) }
        details?.payment?.let { formatPayment(it)?.let { (icon, text) -> add(GoodToKnowKey.PAYMENT, icon, text) } }
        details?.takeawayDelivery?.let { takeawayDeliveryFacts[it]?.let { (icon, text) -> add(GoodToKnowKey.TAKEAWAY_DELIVERY, icon, text) } }
        details?.outdoorSeating?.let { add(GoodToKnowKey.OUTDOOR_SEATING, "umbrella", outdoorSeatingLabels[it]) }
        details?.wifi?.let { wifiFacts[it]?.let { (icon, text) -> add(GoodToKnowKey.WIFI, icon, text) } }
        details?.dogs?.let { add(GoodToKnowKey.DOGS, "paw-print", dogLabels[it]) }
        details?.smoking?.let { smokingFacts[it]?.let { (icon, text) -> add(GoodToKnowKey.SMOKING, icon, text) } }
        return facts
    }

    /** Returns "Good to know" facts only when at least two exist, matching the web app. */
    fun goodToKnowFacts(place: Place): List<GoodToKnowFact> =
        allPracticalFacts(place).takeIf { it.size >= 2 } ?: emptyList()

    fun goodToKnowFromTags(tags: Map<String, String>): List<GoodToKnowFact> = goodToKnowFacts(
        Place(
            id = "",
            name = "",
            point = LonLat(0.0, 0.0),
            kind = "place",
            wheelchair = tags["wheelchair"],
            practicalDetails = extractPracticalDetails(tags),
        ),
    )
}
