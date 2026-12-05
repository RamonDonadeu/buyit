//! Turns the text of a product search into Postgres regular expressions to run over the normalised
//! product name (lower case, without accents). `\m` and `\M` are the start and end of a word.

use std::collections::BTreeSet;

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

const MAX_WORDS: usize = 6;
/// Shorter words are one letter away from too many others to guess what was meant.
const MIN_TYPO_LENGTH: usize = 5;
/// The variants of a longer word make a pattern too large for Postgres to compile.
const MAX_TYPO_LENGTH: usize = 20;
const SYNONYMS: &str = include_str!("synonyms.txt");

/// The patterns of one searched word.
#[derive(Debug)]
pub struct Term {
    pub word: String,
    /// A word of the name starts like the term (so results appear while typing), or is a synonym.
    pub exact: String,
    /// A whole word of the name is the term or a synonym, in singular or plural.
    pub whole: String,
    /// The name starts with such a whole word.
    pub whole_start: String,
    /// The name starts with a word that starts like the term.
    pub prefix_start: String,
    /// A whole word one typing mistake away. None for words too short to guess.
    pub typo: Option<String>,
    /// The name starts with such a word.
    pub typo_start: Option<String>,
}

pub(crate) fn normalize(s: &str) -> String {
    s.nfd().filter(|c| !is_combining_mark(*c)).collect::<String>().to_lowercase()
}

fn words(q: &str) -> Vec<String> {
    normalize(q)
        .split(|c: char| !(c.is_alphanumeric() || matches!(c, ',' | '.' | '%')))
        .map(|w| w.trim_matches([',', '.']))
        .filter(|w| !w.is_empty())
        .take(MAX_WORDS)
        .map(str::to_string)
        .collect()
}

fn escape(s: &str) -> String {
    s.chars().flat_map(|c| (!c.is_alphanumeric()).then_some('\\').into_iter().chain([c])).collect()
}

/// The word as typed plus what it may be the Spanish plural of. Several candidates are kept where
/// the spelling alone cannot tell ("tomates" is "tomate", "panes" is "pan").
fn bases(word: &str) -> Vec<String> {
    let mut out = vec![word.to_string()];
    if word.chars().count() < 4 || !word.chars().all(char::is_alphabetic) {
        return out;
    }
    if let Some(stem) = word.strip_suffix('s') {
        out.push(stem.to_string());
    }
    if let Some(stem) = word.strip_suffix("es").filter(|s| s.ends_with(['d', 'j', 'l', 'n', 'r', 's', 'x', 'y'])) {
        out.push(stem.to_string());
    }
    if let Some(stem) = word.strip_suffix("ces").filter(|s| s.ends_with(['a', 'e', 'i', 'o', 'u'])) {
        out.push(format!("{stem}z"));
    }
    out
}

/// "nuez" becomes "nueces": the only Spanish plural that the singular is not a prefix of.
fn z_plural(word: &str) -> Option<String> {
    word.strip_suffix('z').map(|stem| format!("{stem}ces"))
}

fn whole_forms(base: &str) -> impl Iterator<Item = String> {
    [base.to_string(), format!("{base}s"), format!("{base}es")].into_iter().chain(z_plural(base))
}

pub(crate) fn synonyms_of(bases: &[String]) -> Vec<&'static str> {
    SYNONYMS
        .lines()
        .filter(|line| !line.starts_with('#'))
        .map(|line| line.split(',').map(str::trim).filter(|w| !w.is_empty()).collect::<Vec<_>>())
        .filter(|group| group.iter().any(|w| bases.iter().any(|b| b == w)))
        .flatten()
        .filter(|w| !bases.iter().any(|b| b == w))
        .collect()
}

fn alternation(items: impl IntoIterator<Item = String>) -> String {
    let unique: BTreeSet<String> = items.into_iter().collect();
    format!("(?:{})", unique.into_iter().collect::<Vec<_>>().join("|"))
}

/// Every spelling one swapped, missing, wrong or extra letter away.
fn typo_variants(word: &str) -> Vec<String> {
    let chars: Vec<char> = word.chars().collect();
    let part = |range: &[char]| escape(&range.iter().collect::<String>());
    let mut out = Vec::new();
    for i in 0..=chars.len() {
        let (head, tail) = chars.split_at(i);
        out.push(format!("{}[a-z]{}", part(head), part(tail)));
        let Some((first, rest)) = tail.split_first() else { continue };
        out.push(format!("{}{}", part(head), part(rest)));
        out.push(format!("{}[a-z]{}", part(head), part(rest)));
        if let Some((second, after)) = rest.split_first().filter(|(second, _)| *second != first) {
            out.push(format!("{}{}{}", part(head), part(&[*second, *first]), part(after)));
        }
    }
    out
}

fn term(word: String) -> Term {
    // "%" or "0,0%" style input has no word boundary to anchor to: look for it literally.
    if !word.starts_with(char::is_alphanumeric) {
        let literal = escape(&word);
        let start = format!("^{literal}");
        return Term {
            exact: literal.clone(),
            whole: literal,
            whole_start: start.clone(),
            prefix_start: start,
            typo: None,
            typo_start: None,
            word,
        };
    }
    let bases = bases(&word);
    let synonyms = synonyms_of(&bases);
    let prefixes = alternation(bases.iter().flat_map(|b| [Some(b.clone()), z_plural(b)]).flatten().map(|f| escape(&f)));
    let wholes = alternation(
        bases.iter().map(String::as_str).chain(synonyms.iter().copied()).flat_map(whole_forms).map(|f| escape(&f)),
    );
    let mut exact = format!(r"\m{prefixes}");
    if !synonyms.is_empty() {
        let others = alternation(synonyms.iter().flat_map(|s| whole_forms(s)).map(|f| escape(&f)));
        exact.push_str(&format!(r"|\m{others}\M"));
    }
    let guessable = (MIN_TYPO_LENGTH..=MAX_TYPO_LENGTH).contains(&word.chars().count()) && word.chars().all(char::is_alphabetic);
    let typos = guessable.then(|| {
        alternation(bases.iter().filter(|b| b.chars().count() >= MIN_TYPO_LENGTH).flat_map(|b| typo_variants(b)))
    });
    Term {
        exact,
        whole: format!(r"\m{wholes}\M"),
        whole_start: format!(r"^{wholes}\M"),
        prefix_start: format!("^{prefixes}"),
        typo: typos.as_ref().map(|t| format!(r"\m{t}(?:s|es)?\M")),
        typo_start: typos.map(|t| format!(r"^{t}(?:s|es)?\M")),
        word,
    }
}

/// One term per searched word, at most six.
pub fn terms(q: &str) -> Vec<Term> {
    words(q).into_iter().map(term).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Checks a pattern against a normalised name with the same word rules as Postgres.
    fn matches(pattern: &str, name: &str) -> bool {
        let pattern = pattern.replace(r"\m", r"\b").replace(r"\M", r"\b");
        regex::Regex::new(&pattern).unwrap().is_match(&normalize(name))
    }

    fn one(q: &str) -> Term {
        terms(q).remove(0)
    }

    #[test]
    fn splits_and_normalises_words() {
        assert_eq!(words("  Limón,  PIÑA coca-cola "), ["limon", "pina", "coca", "cola"]);
        assert_eq!(words("cerveza 0,0 100%"), ["cerveza", "0,0", "100%"]);
        assert_eq!(words("a b c d e f g h").len(), MAX_WORDS);
        assert!(words(" - . ").is_empty());
    }

    #[test]
    fn matches_only_from_the_start_of_a_word() {
        let pan = one("pan");
        assert!(matches(&pan.exact, "Pan de molde"));
        assert!(matches(&pan.exact, "Panceta curada"));
        assert!(!matches(&pan.exact, "Empanada de atún"));
        assert!(matches(&pan.whole_start, "Pan de molde"));
        assert!(matches(&pan.whole, "Molde de pan"));
        assert!(!matches(&pan.whole, "Panceta curada"));
    }

    #[test]
    fn handles_plurals_both_ways() {
        for (singular, plural) in [("tomate", "tomates"), ("limón", "limones"), ("pan", "panes"), ("nuez", "nueces")] {
            for q in [singular, plural] {
                for name in [singular, plural] {
                    assert!(matches(&one(q).exact, name), "{q} -> {name}");
                    assert!(matches(&one(q).whole, name), "{q} = {name}");
                }
            }
        }
        assert!(!matches(&one("tomates").exact, "Tomillo"));
        assert!(!matches(&one("dulces").exact, "Dulzaina"));
    }

    #[test]
    fn expands_synonyms_as_whole_words() {
        let patatas = one("patatas");
        assert!(matches(&patatas.exact, "Papas arrugadas"));
        assert!(matches(&patatas.whole, "Papas arrugadas"));
        assert!(!matches(&patatas.exact, "Papaya"));
        assert!(matches(&one("beicon").exact, "Bacon ahumado"));
        assert!(matches(&one("yogurt").exact, "Yogures naturales"));
    }

    #[test]
    fn tolerates_one_typing_mistake_in_longer_words() {
        for typo in ["lehce", "lece", "leceh", "lechhe", "lexhe", "lehces"] {
            assert!(matches(one(typo).typo.as_deref().unwrap_or("^$"), "Leche entera") || typo.len() < 5, "{typo}");
        }
        assert!(matches(one("lehce").typo_start.as_deref().unwrap(), "Leche entera"));
        assert!(!matches(one("lehce").typo.as_deref().unwrap(), "Lentejas"));
        assert!(one("pan").typo.is_none() && one("leeh").typo.is_none() && one("12345").typo.is_none());
        assert!(one(&"a".repeat(MAX_TYPO_LENGTH + 1)).typo.is_none());
    }

    #[test]
    fn searches_symbols_literally() {
        assert!(matches(&one("%").exact, "Zumo 100%"));
        assert!(matches(&one("100%").exact, "Zumo 100% naranja"));
    }

    #[test]
    fn synonym_file_holds_single_normalised_words() {
        for line in SYNONYMS.lines().filter(|l| !l.starts_with('#') && !l.is_empty()) {
            let group: Vec<&str> = line.split(',').map(str::trim).collect();
            assert!(group.len() >= 2, "{line}");
            assert!(group.iter().all(|w| !w.is_empty() && *w == normalize(w) && !w.contains(' ')), "{line}");
        }
    }
}
