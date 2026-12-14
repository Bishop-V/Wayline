package io.github.bishop_v.wayline.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GoodToKnowTest {
    @Test
    fun suppressesSinglePracticalFact() {
        val tags = mapOf("internet_access" to "wlan", "internet_access:fee" to "no")
        val details = GoodToKnow.extractPracticalDetails(tags)
        val all = GoodToKnow.allPracticalFacts(
            Place(
                id = "1",
                name = "Solo Cafe",
                point = LonLat(0.0, 0.0),
                kind = "cafe",
                practicalDetails = details,
            ),
        )
        assertEquals(1, all.size)
        assertEquals("Free Wi-Fi", all.single().text)
        assertTrue(GoodToKnow.goodToKnowFromTags(tags).isEmpty())
    }

    @Test
    fun emitsTwoOrMorePracticalFactsInExpectedOrder() {
        val tags = mapOf(
            "parking" to "surface",
            "parking:fee" to "no",
            "wheelchair" to "yes",
            "toilets" to "customers",
            "toilets:wheelchair" to "yes",
            "reservation" to "recommended",
            "payment:visa" to "yes",
            "payment:cash" to "no",
            "takeaway" to "yes",
            "delivery" to "no",
            "outdoor_seating" to "patio",
            "internet_access" to "wlan",
            "internet_access:fee" to "no",
            "dog" to "outside",
            "smoking" to "no",
        )
        val facts = GoodToKnow.goodToKnowFromTags(tags)
        assertEquals(
            listOf(
                GoodToKnowKey.PARKING to "Free surface parking",
                GoodToKnowKey.WHEELCHAIR to "Wheelchair accessible",
                GoodToKnowKey.TOILETS to "Accessible toilets for customers",
                GoodToKnowKey.RESERVATION to "Reservations recommended",
                GoodToKnowKey.PAYMENT to "Cards accepted (no cash)",
                GoodToKnowKey.TAKEAWAY_DELIVERY to "Takeaway · no delivery",
                GoodToKnowKey.OUTDOOR_SEATING to "Outdoor seating",
                GoodToKnowKey.WIFI to "Free Wi-Fi",
                GoodToKnowKey.DOGS to "Dogs allowed outside",
                GoodToKnowKey.SMOKING to "No smoking",
            ),
            facts.map { it.key to it.text },
        )
    }

    @Test
    fun ignoresUnknownTagValuesWithoutThrowing() {
        val details = GoodToKnow.extractPracticalDetails(
            mapOf(
                "parking" to "spaceship",
                "outdoor_seating" to "maybe",
                "smoking" to "unknown",
            ),
        )
        assertNull(details)
    }

    @Test
    fun cashOnlyPaymentFormatsClearly() {
        val facts = GoodToKnow.goodToKnowFromTags(
            mapOf(
                "payment:cash" to "yes",
                "payment:cards" to "no",
                "takeaway" to "only",
            ),
        )
        assertEquals(listOf("Cash only", "Takeaway only"), facts.map { it.text })
    }
}
