package io.github.bishop_v.wayline.core

/** Quick search category chips matching the web app's #category-list in exact wording and order. */
data class QuickCategory(val id: String, val title: String)

object QuickCategories {
    val all: List<QuickCategory> = listOf(
        QuickCategory("food", "Restaurants"),
        QuickCategory("coffee", "Coffee"),
        QuickCategory("parks", "Parks"),
        QuickCategory("transit", "Transit"),
    )
}
