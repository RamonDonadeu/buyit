//! A small stand-in for `localeCompare(b, 'es')` (ICU's Spanish collation) for sorting category
//! names: accents and case only break ties, ñ is its own letter after n, punctuation and spaces
//! sort before digits, digits before letters.

use std::cmp::Ordering;

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

fn primary(s: &str) -> Vec<u32> {
    let mut out = Vec::with_capacity(s.len());
    for c in s.chars() {
        if c == 'ñ' || c == 'Ñ' {
            out.push(('n' as u32) * 4 + 3 + 0x1_0000);
            continue;
        }
        for d in c.to_lowercase().nfd().filter(|d| !is_combining_mark(*d)) {
            let class = if d.is_alphabetic() {
                0x1_0000
            } else if d.is_numeric() {
                0x8000
            } else {
                0
            };
            out.push((d as u32) * 4 + class);
        }
    }
    out
}

fn secondary(s: &str) -> Vec<char> {
    s.to_lowercase().nfd().collect()
}

pub fn es_cmp(a: &str, b: &str) -> Ordering {
    primary(a)
        .cmp(&primary(b))
        .then_with(|| secondary(a).cmp(&secondary(b)))
        // ICU puts lowercase before uppercase on a tie.
        .then_with(|| b.cmp(a))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sorted(mut v: Vec<&str>) -> Vec<&str> {
        v.sort_by(|a, b| es_cmp(a, b));
        v
    }

    #[test]
    fn sorts_like_spanish() {
        assert_eq!(sorted(vec!["Ñu", "Oso", "Nata"]), vec!["Nata", "Ñu", "Oso"]);
        assert_eq!(sorted(vec!["Bebé", "Bebida", "Bebe"]), vec!["Bebe", "Bebé", "Bebida"]);
        assert_eq!(
            sorted(vec!["Aceite, especias y salsas", "Aceite de oliva", "Agua"]),
            vec!["Aceite de oliva", "Aceite, especias y salsas", "Agua"]
        );
        assert_eq!(sorted(vec!["zumo", "Árbol", "agua"]), vec!["agua", "Árbol", "zumo"]);
    }
}
