//! A built-in theme's colour scheme as it is stored and shared: `#rrggbb` text, `main` required,
//! the other tones optional. What the colours do to a picture is the page's business.

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// Most themes that can have a scheme of their own.
pub const MAX_SCHEMES: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThemeScheme {
    pub main: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadows: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlights: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
}

/// `#rrggbb`, nothing else.
pub fn is_hex(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
}

impl ThemeScheme {
    pub fn is_valid(&self) -> bool {
        is_hex(&self.main)
            && [&self.shadows, &self.highlights, &self.background]
                .into_iter()
                .flatten()
                .all(|c| is_hex(c))
    }
}

/// Every key a theme id, every colour `#rrggbb`, not too many.
pub fn all_valid(map: &BTreeMap<String, ThemeScheme>) -> bool {
    map.len() <= MAX_SCHEMES
        && map
            .iter()
            .all(|(id, s)| crate::cli::valid_theme_id(id) && s.is_valid())
}

/// Reads the stored map: an entry that is not a scheme is dropped, anything that is not a map is
/// empty. A damaged colour never costs the user the other settings.
pub fn lenient<'de, D>(d: D) -> Result<BTreeMap<String, ThemeScheme>, D::Error>
where
    D: Deserializer<'de>,
{
    let Value::Object(map) = Value::deserialize(d)? else {
        return Ok(BTreeMap::new());
    };
    Ok(map
        .into_iter()
        .filter_map(|(id, v)| {
            let scheme: ThemeScheme = serde_json::from_value(v).ok()?;
            (crate::cli::valid_theme_id(&id) && scheme.is_valid()).then_some((id, scheme))
        })
        .take(MAX_SCHEMES)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Holder {
        #[serde(deserialize_with = "lenient")]
        s: BTreeMap<String, ThemeScheme>,
    }

    fn read(json: &str) -> BTreeMap<String, ThemeScheme> {
        serde_json::from_str::<Holder>(json)
            .map(|h| h.s)
            .unwrap_or_default()
    }

    #[test]
    fn only_six_digit_hex_is_a_colour() {
        assert!(is_hex("#c81e3c") && is_hex("#FFFFFF"));
        for bad in ["c81e3c", "#fff", "#c81e3cf", "#c81e3g", "#ю81e3", ""] {
            assert!(!is_hex(bad), "{bad}");
        }
    }

    #[test]
    fn garbage_entries_are_dropped_and_good_ones_kept() {
        let got = read(
            r##"{"s":{
                "eye":{"main":"#f0a020","shadows":"#3a0610"},
                "signal":{"main":"red"},
                "skull":{"main":"#f0a020","glow":1},
                "statue":7,
                "Bad Id":{"main":"#f0a020"},
                "swarm":{"main":"#f0a020","background":"#12"}
            }}"##,
        );
        assert_eq!(got.keys().collect::<Vec<_>>(), ["eye"]);
        assert!(read(r#"{"s":[1,2]}"#).is_empty() && read(r#"{"s":null}"#).is_empty());
    }

    #[test]
    fn the_map_is_bounded() {
        let one = ThemeScheme {
            main: "#f0a020".into(),
            shadows: None,
            highlights: None,
            background: None,
        };
        let many: BTreeMap<String, ThemeScheme> = (0..=MAX_SCHEMES)
            .map(|i| (format!("t{i}"), one.clone()))
            .collect();
        assert!(!all_valid(&many));
        let text = serde_json::to_string(&serde_json::json!({ "s": many })).unwrap_or_default();
        assert_eq!(read(&text).len(), MAX_SCHEMES);
    }
}
