/// Quick search category chips matching the web app's #category-list in exact wording and order.
public struct QuickCategory: Equatable, Hashable, Sendable {
    public let id: String
    public let title: String
}

public enum QuickCategories {
    public static let all: [QuickCategory] = [
        QuickCategory(id: "food", title: "Restaurants"),
        QuickCategory(id: "coffee", title: "Coffee"),
        QuickCategory(id: "parks", title: "Parks"),
        QuickCategory(id: "transit", title: "Transit"),
    ]
}
