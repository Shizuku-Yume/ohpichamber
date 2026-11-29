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
        let language = Bundle.preferredLocalizations(from: Array(table.keys), forPreferences: preferences).first
        return language.flatMap { table[$0] } ?? table["en"]!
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
        "ar": .init(
            openDraft: "اضغط لفتح المسودة في OhPiChamber",
            nothingTaken: "تعذّر على OhPiChamber إرفاق هذا. اضغط لمعرفة السبب",
            savedTitle: "تم الحفظ في OhPiChamber",
            savedMessage: "افتح OhPiChamber للمتابعة في مسودة جديدة.",
            failedTitle: "تعذّر الإرفاق في OhPiChamber",
            failedMessage: "افتح OhPiChamber لمعرفة السبب.",
            ok: "حسنًا"),
        "de": .init(
            openDraft: "Tippen, um den Entwurf in OhPiChamber zu öffnen",
            nothingTaken: "OhPiChamber konnte das nicht anhängen. Tippen für Details",
            savedTitle: "In OhPiChamber gespeichert",
            savedMessage: "Öffne OhPiChamber, um in einem neuen Entwurf weiterzumachen.",
            failedTitle: "Anhängen in OhPiChamber fehlgeschlagen",
            failedMessage: "Öffne OhPiChamber, um den Grund zu sehen.",
            ok: "OK"),
        "es": .init(
            openDraft: "Toca para abrir el borrador en OhPiChamber",
            nothingTaken: "OhPiChamber no pudo adjuntar esto. Toca para ver el motivo",
            savedTitle: "Guardado en OhPiChamber",
            savedMessage: "Abre OhPiChamber para continuar en un borrador nuevo.",
            failedTitle: "No se pudo adjuntar en OhPiChamber",
            failedMessage: "Abre OhPiChamber para ver el motivo.",
            ok: "OK"),
        "fr": .init(
            openDraft: "Touchez pour ouvrir le brouillon dans OhPiChamber",
            nothingTaken: "OhPiChamber n'a pas pu joindre ceci. Touchez pour voir pourquoi",
            savedTitle: "Enregistré dans OhPiChamber",
            savedMessage: "Ouvrez OhPiChamber pour continuer dans un nouveau brouillon.",
            failedTitle: "Impossible de joindre dans OhPiChamber",
            failedMessage: "Ouvrez OhPiChamber pour voir pourquoi.",
            ok: "OK"),
        "he": .init(
            openDraft: "הקש כדי לפתוח את הטיוטה ב-OhPiChamber",
            nothingTaken: "OhPiChamber לא הצליח לצרף את זה. הקש כדי לראות למה",
            savedTitle: "נשמר ב-OhPiChamber",
            savedMessage: "פתח את OhPiChamber כדי להמשיך בטיוטה חדשה.",
            failedTitle: "לא ניתן לצרף ב-OhPiChamber",
            failedMessage: "פתח את OhPiChamber כדי לראות למה.",
            ok: "אישור"),
        "ja": .init(
            openDraft: "タップしてOhPiChamberで下書きを開く",
            nothingTaken: "OhPiChamberに添付できませんでした。タップして理由を確認",
            savedTitle: "OhPiChamberに保存しました",
            savedMessage: "OhPiChamberを開くと新しい下書きで続けられます。",
            failedTitle: "OhPiChamberに添付できませんでした",
            failedMessage: "OhPiChamberを開いて理由を確認してください。",
            ok: "OK"),
        "ko": .init(
            openDraft: "탭하여 OhPiChamber에서 초안 열기",
            nothingTaken: "OhPiChamber에 첨부하지 못했습니다. 탭하여 이유 보기",
            savedTitle: "OhPiChamber에 저장됨",
            savedMessage: "OhPiChamber를 열어 새 초안에서 계속하세요.",
            failedTitle: "OhPiChamber에 첨부하지 못했습니다",
            failedMessage: "OhPiChamber를 열어 이유를 확인하세요.",
            ok: "확인"),
        "nl": .init(
            openDraft: "Tik om het concept in OhPiChamber te openen",
            nothingTaken: "OhPiChamber kon dit niet bijvoegen. Tik om te zien waarom",
            savedTitle: "Bewaard in OhPiChamber",
            savedMessage: "Open OhPiChamber om verder te gaan in een nieuw concept.",
            failedTitle: "Bijvoegen in OhPiChamber mislukt",
            failedMessage: "Open OhPiChamber om te zien waarom.",
            ok: "OK"),
        "pl": .init(
            openDraft: "Stuknij, aby otworzyć szkic w OhPiChamber",
            nothingTaken: "OhPiChamber nie mógł tego dołączyć. Stuknij, aby zobaczyć dlaczego",
            savedTitle: "Zapisano w OhPiChamber",
            savedMessage: "Otwórz OhPiChamber, aby kontynuować w nowym szkicu.",
            failedTitle: "Nie udało się dołączyć w OhPiChamber",
            failedMessage: "Otwórz OhPiChamber, aby zobaczyć dlaczego.",
            ok: "OK"),
        "pt-BR": .init(
            openDraft: "Toque para abrir o rascunho no OhPiChamber",
            nothingTaken: "O OhPiChamber não conseguiu anexar isto. Toque para ver o motivo",
            savedTitle: "Salvo no OhPiChamber",
            savedMessage: "Abra o OhPiChamber para continuar em um novo rascunho.",
            failedTitle: "Não foi possível anexar no OhPiChamber",
            failedMessage: "Abra o OhPiChamber para ver o motivo.",
            ok: "OK"),
        "tr": .init(
            openDraft: "Taslağı OhPiChamber'da açmak için dokunun",
            nothingTaken: "OhPiChamber bunu ekleyemedi. Nedenini görmek için dokunun",
            savedTitle: "OhPiChamber'a kaydedildi",
            savedMessage: "Yeni bir taslakta devam etmek için OhPiChamber'ı açın.",
            failedTitle: "OhPiChamber'a eklenemedi",
            failedMessage: "Nedenini görmek için OhPiChamber'ı açın.",
            ok: "Tamam"),
        "uk": .init(
            openDraft: "Торкніться, щоб відкрити чернетку в OhPiChamber",
            nothingTaken: "OhPiChamber не вдалося це прикріпити. Торкніться, щоб побачити чому",
            savedTitle: "Збережено в OhPiChamber",
            savedMessage: "Відкрийте OhPiChamber, щоб продовжити в новій чернетці.",
            failedTitle: "Не вдалося прикріпити в OhPiChamber",
            failedMessage: "Відкрийте OhPiChamber, щоб побачити чому.",
            ok: "OK"),
        "zh-Hans": .init(
            openDraft: "轻点以在 OhPiChamber 中打开草稿",
            nothingTaken: "OhPiChamber 无法附加此内容。轻点查看原因",
            savedTitle: "已保存到 OhPiChamber",
            savedMessage: "打开 OhPiChamber 以在新草稿中继续。",
            failedTitle: "无法附加到 OhPiChamber",
            failedMessage: "打开 OhPiChamber 查看原因。",
            ok: "好"),
        "zh-Hant": .init(
            openDraft: "點一下以在 OhPiChamber 中開啟草稿",
            nothingTaken: "OhPiChamber 無法附加此內容。點一下查看原因",
            savedTitle: "已儲存到 OhPiChamber",
            savedMessage: "開啟 OhPiChamber 以在新草稿中繼續。",
            failedTitle: "無法附加到 OhPiChamber",
            failedMessage: "開啟 OhPiChamber 查看原因。",
            ok: "好"),
    ]
}
