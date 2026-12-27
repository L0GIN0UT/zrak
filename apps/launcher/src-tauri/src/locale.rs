//! Interface language of the shell's own texts (tray menu, native message boxes). The page keeps
//! its dictionaries in `copy.ts`; this is the whole Rust-side table, and the only Rust source that
//! may hold Russian text (a test in the page's test suite checks it).
//!
//! The language is the stored setting (`ru` or `en`); until the page has stored one, the system's
//! (Russian for `ru*`, English otherwise).

use std::sync::atomic::{AtomicU8, Ordering};

const UNSET: u8 = 0;
const RU: u8 = 1;
const EN: u8 = 2;

static CURRENT: AtomicU8 = AtomicU8::new(UNSET);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Lang {
    Ru,
    En,
}

/// The shell's own texts.
#[derive(Clone, Copy, Debug)]
pub enum Text {
    /// Tray caption prefix: "Wallpaper running: A, B".
    TrayCaption,
    TrayOpen,
    /// The launcher's sections, each opened straight from the tray.
    TrayLibrary,
    TrayConverter,
    TraySettings,
    TrayStop,
    TrayQuit,
    /// Shown by a damaged player before it exits.
    PlayerDamaged,
    /// The dialog that picks a downloaded cursor pack, and its file filter.
    CursorPackTitle,
    CursorPackFilter,
}

/// Russian words of cursor file names, by role id (the English ones live with the pack reader).
pub const CURSOR_WORDS_RU: &[(&str, &[&str])] = &[
    ("arrow", &["обычный", "основной", "стрелка"]),
    ("help", &["справка", "помощь"]),
    ("app-starting", &["фоновый", "фоновыйрежим", "запуск"]),
    ("wait", &["занят", "ожидание", "загрузка"]),
    ("cross", &["точный", "прицел", "крест"]),
    ("ibeam", &["текст"]),
    ("no", &["недоступно", "запрет", "нельзя"]),
    ("size-ns", &["вертикальный", "вертикаль"]),
    ("size-we", &["горизонтальный", "горизонталь"]),
    ("size-nwse", &["диагональ1", "диагональный1"]),
    ("size-nesw", &["диагональ2", "диагональный2"]),
    ("size-all", &["перемещение", "переместить"]),
    ("up-arrow", &["альтернативный", "вверх"]),
    ("hand", &["ссылка", "рука"]),
];

/// `ru*` locale names are Russian, everything else English. Pure.
pub fn from_locale_name(name: &str) -> Lang {
    if name.to_ascii_lowercase().starts_with("ru") {
        Lang::Ru
    } else {
        Lang::En
    }
}

/// The stored choice, or the system's when none is stored (or the value is unknown). Pure apart
/// from the system query.
pub fn resolve(stored: Option<&str>) -> Lang {
    match stored {
        Some("ru") => Lang::Ru,
        Some("en") => Lang::En,
        _ => system(),
    }
}

/// The user's default locale as reported by Windows.
fn system() -> Lang {
    use windows::Win32::Globalization::GetUserDefaultLocaleName;
    let mut buf = [0u16; 85]; // LOCALE_NAME_MAX_LENGTH
                              // SAFETY: `buf` is a valid, writable buffer of the length passed with it.
    let n = unsafe { GetUserDefaultLocaleName(&mut buf) };
    let len = usize::try_from(n)
        .unwrap_or(0)
        .saturating_sub(1)
        .min(buf.len());
    from_locale_name(&String::from_utf16_lossy(&buf[..len]))
}

/// Makes `lang` the language of every text from now on.
pub fn set(lang: Lang) {
    CURRENT.store(if lang == Lang::Ru { RU } else { EN }, Ordering::Relaxed);
}

/// Applies the `language` field of the settings.
pub fn apply(stored: Option<&str>) {
    set(resolve(stored));
}

pub fn current() -> Lang {
    match CURRENT.load(Ordering::Relaxed) {
        RU => Lang::Ru,
        EN => Lang::En,
        _ => {
            let lang = system();
            set(lang);
            lang
        }
    }
}

/// The text in the current language.
pub fn text(which: Text) -> &'static str {
    text_in(current(), which)
}

pub fn text_in(lang: Lang, which: Text) -> &'static str {
    match (lang, which) {
        (Lang::Ru, Text::TrayCaption) => "Обои идут",
        (Lang::En, Text::TrayCaption) => "Wallpaper running",
        (Lang::Ru, Text::TrayOpen) => "Открыть Zrak",
        (Lang::En, Text::TrayOpen) => "Open Zrak",
        (Lang::Ru, Text::TrayLibrary) => "Библиотека",
        (Lang::En, Text::TrayLibrary) => "Library",
        (Lang::Ru, Text::TrayConverter) => "Конвертер",
        (Lang::En, Text::TrayConverter) => "Converter",
        (Lang::Ru, Text::TraySettings) => "Настройки",
        (Lang::En, Text::TraySettings) => "Settings",
        (Lang::Ru, Text::TrayStop) => "Остановить обои",
        (Lang::En, Text::TrayStop) => "Stop wallpaper",
        (Lang::Ru, Text::TrayQuit) => "Выйти",
        (Lang::En, Text::TrayQuit) => "Quit",
        (Lang::Ru, Text::PlayerDamaged) => {
            "Zrak: файл повреждён или обрезан и не может быть открыт. Скачайте его ещё раз."
        }
        (Lang::En, Text::PlayerDamaged) => {
            "Zrak: the file is damaged or cut off and cannot be opened. Download it again."
        }
        (Lang::Ru, Text::CursorPackTitle) => {
            "Набор курсоров: архив .zip или любой файл из папки набора"
        }
        (Lang::En, Text::CursorPackTitle) => {
            "Cursor pack: a .zip archive, or any file from the pack's folder"
        }
        (Lang::Ru, Text::CursorPackFilter) => "Набор курсоров",
        (Lang::En, Text::CursorPackFilter) => "Cursor pack",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn russian_locales_are_russian_and_the_rest_english() {
        assert_eq!(from_locale_name("ru-RU"), Lang::Ru);
        assert_eq!(from_locale_name("RU"), Lang::Ru);
        assert_eq!(from_locale_name("en-US"), Lang::En);
        assert_eq!(from_locale_name("de-DE"), Lang::En);
        assert_eq!(from_locale_name(""), Lang::En);
    }

    #[test]
    fn a_stored_choice_wins_over_the_system() {
        assert_eq!(resolve(Some("ru")), Lang::Ru);
        assert_eq!(resolve(Some("en")), Lang::En);
    }

    #[test]
    fn every_text_exists_in_both_languages_and_differs() {
        for t in [
            Text::TrayCaption,
            Text::TrayOpen,
            Text::TrayLibrary,
            Text::TrayConverter,
            Text::TraySettings,
            Text::TrayStop,
            Text::TrayQuit,
            Text::PlayerDamaged,
            Text::CursorPackTitle,
            Text::CursorPackFilter,
        ] {
            let (ru, en) = (text_in(Lang::Ru, t), text_in(Lang::En, t));
            assert!(!ru.is_empty() && !en.is_empty());
            assert_ne!(ru, en);
        }
    }
}
