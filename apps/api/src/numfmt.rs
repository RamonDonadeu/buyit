//! Number formatting exactly as the JavaScript API produced it, so prices stored and returned
//! keep the same strings.

/// `Number.prototype.toFixed(digits)`: rounds the exact binary value half away from zero
/// (Rust's `{:.N}` rounds exact ties to even, e.g. 0.125 → "0.12" where JS gives "0.13").
pub fn to_fixed(x: f64, digits: usize) -> String {
    if !x.is_finite() {
        return if x.is_nan() { "NaN".into() } else if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x.abs() >= 1e21 {
        return js_string(x);
    }
    // Enough extra digits to see the exact binary value past the rounding position.
    let exact = format!("{:.*}", digits + 30, x.abs());
    let (int_part, frac_part) = exact.split_once('.').unwrap_or((&exact, ""));
    let mut kept: Vec<u8> = int_part.bytes().chain(frac_part.bytes().take(digits)).collect();
    let round_up = frac_part.as_bytes().get(digits).is_some_and(|d| *d >= b'5');
    if round_up {
        let mut i = kept.len();
        loop {
            if i == 0 {
                kept.insert(0, b'1');
                break;
            }
            i -= 1;
            if kept[i] == b'9' {
                kept[i] = b'0';
            } else {
                kept[i] += 1;
                break;
            }
        }
    }
    let int_len = kept.len() - digits;
    let mut out = String::with_capacity(kept.len() + 2);
    if x < 0.0 {
        out.push('-');
    }
    out.push_str(std::str::from_utf8(&kept[..int_len]).unwrap());
    if digits > 0 {
        out.push('.');
        out.push_str(std::str::from_utf8(&kept[int_len..]).unwrap());
    }
    out
}

/// `String(number)` for the plain values prices take (shortest round-trip representation).
pub fn js_string(x: f64) -> String {
    if x == 0.0 {
        return "0".into();
    }
    if !x.is_finite() {
        return to_fixed(x, 0);
    }
    let abs = x.abs();
    if (1e-7..1e21).contains(&abs) {
        return format!("{x}");
    }
    // Exponential form like JavaScript: "1e+21", "1.5e-7".
    let s = format!("{x:e}");
    match s.split_once('e') {
        Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
        _ => s,
    }
}

/// `Number(string)` for the inputs the stores send: trimmed decimal text, empty → 0.
pub fn js_number(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    if t.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E')) {
        t.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_fixed_matches_javascript() {
        assert_eq!(to_fixed(16.75, 2), "16.75");
        assert_eq!(to_fixed(3.0, 2), "3.00");
        assert_eq!(to_fixed(2.5, 2), "2.50");
        assert_eq!(to_fixed(0.125, 2), "0.13");
        assert_eq!(to_fixed(1.005, 2), "1.00"); // 1.005 is really 1.00499999...
        assert_eq!(to_fixed(9.995, 2), "9.99");
        assert_eq!(to_fixed(9.9951, 2), "10.00");
        assert_eq!(to_fixed(0.09, 3), "0.090");
        assert_eq!(to_fixed(12.5, 3), "12.500");
        assert_eq!(to_fixed(0.0, 2), "0.00");
        assert_eq!(to_fixed(-0.001, 2), "-0.00");
        assert_eq!(to_fixed(-1.5, 0), "-2");
        assert_eq!(to_fixed(0.1 + 0.2, 2), "0.30");
    }

    #[test]
    fn js_string_matches_javascript() {
        assert_eq!(js_string(3.35), "3.35");
        assert_eq!(js_string(5.0), "5");
        assert_eq!(js_string(0.1 + 0.2), "0.30000000000000004");
        assert_eq!(js_string(js_number("3.350")), "3.35");
        assert_eq!(js_string(js_number("       17.25")), "17.25");
    }
}
