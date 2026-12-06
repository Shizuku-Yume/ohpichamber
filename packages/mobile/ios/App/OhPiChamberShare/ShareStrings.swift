import Foundation

/// What the share extension says, in the phone's language. The extension shows at most a
/// notification or a one-button alert, so its few lines live here instead of a strings
/// table per language in the Xcode project.
struct ShareStrings {
    /// Notification body when the share opened a draft.
    let openDraft: String
    /// Notification body when every item was refused; the app names them.
    let nothingTaken: String
    /// Alert shown when notifications are off.
    let savedTitle: String
    let savedMessage: String
    /// Alert shown when notifications are off and nothing could be attached; the app
    /// names each refused item once it is opened.
    let failedTitle: String
    let failedMessage: String
    let ok: String

    static func forPreferredLanguages(_ preferences: [String] = Locale.preferredLanguages) -> ShareStrings {
        for preference in preferences {
            if preference.lowercased().hasPrefix("zh") { return table["zh-Hans"]! }
            if preference.lowercased().hasPrefix("en") { return table["en"]! }
        }
        return table["en"]!
    }

    static let table: [String: ShareStrings] = [
        "en": .init(
            openDraft: "Tap to open the draft in OhPiChamber",
            nothingTaken: "OhPiChamber couldn't attach this. Tap to see why",
            savedTitle: "Saved to OhPiChamber",
            savedMessage: "Open OhPiChamber to continue in a new draft.",
            failedTitle: "Couldn't attach to OhPiChamber",
            failedMessage: "Open OhPiChamber to see why.",
            ok: "OK"),
        "zh-Hans": .init(
            openDraft: "轻点以在 OhPiChamber 中打开草稿",
            nothingTaken: "OhPiChamber 无法附加此内容。轻点查看原因",
            savedTitle: "已保存到 OhPiChamber",
            savedMessage: "打开 OhPiChamber 以在新草稿中继续。",
            failedTitle: "无法附加到 OhPiChamber",
            failedMessage: "打开 OhPiChamber 查看原因。",
            ok: "好"),
    ]
}
