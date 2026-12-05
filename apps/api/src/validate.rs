//! Input validation with the same rules the TypeScript API expressed with zod. Errors become
//! `400 { error: "invalid_input", issues: [...] }` with issues shaped like zod v4's.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::error::ApiError;

const EMAIL_PATTERN: &str = r"^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$";
const UUID_PATTERN: &str = r"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$";

static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[A-Za-z0-9_'+\-.]*[A-Za-z0-9_+\-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$").unwrap()
});
static UUID: LazyLock<Regex> = LazyLock::new(|| Regex::new(UUID_PATTERN).unwrap());

/// zod's email check (its regex uses look-aheads, which the regex crate lacks: done by hand).
pub fn is_email(s: &str) -> bool {
    !s.starts_with('.') && !s.contains("..") && EMAIL.is_match(s)
}

/// zod v4's strict UUID check (RFC 9562 version and variant bits, plus nil / max).
pub fn parse_uuid(s: &str) -> Option<Uuid> {
    if UUID.is_match(s) { Uuid::parse_str(s).ok() } else { None }
}

/// String length as JavaScript counts it (UTF-16 code units).
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `String.prototype.trim()`: Rust's trim plus the BOM, which JavaScript also treats as whitespace.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// zod v4 issue builders.
pub mod issue {
    use super::*;

    pub fn invalid_type(expected: &str, received: &str, path: &[&str]) -> Value {
        json!({ "expected": expected, "code": "invalid_type", "path": path,
                "message": format!("Invalid input: expected {expected}, received {received}") })
    }

    pub fn too_small(origin: &str, minimum: i64, path: &[&str]) -> Value {
        let message = match origin {
            "string" => format!("Too small: expected string to have >={minimum} characters"),
            _ => format!("Too small: expected {origin} to be >={minimum}"),
        };
        json!({ "origin": origin, "code": "too_small", "minimum": minimum, "inclusive": true, "path": path, "message": message })
    }

    pub fn too_big(origin: &str, maximum: i64, path: &[&str]) -> Value {
        let message = match origin {
            "string" => format!("Too big: expected string to have <={maximum} characters"),
            _ => format!("Too big: expected {origin} to be <={maximum}"),
        };
        json!({ "origin": origin, "code": "too_big", "maximum": maximum, "inclusive": true, "path": path, "message": message })
    }

    pub fn invalid_format(format: &str, path: &[&str]) -> Value {
        let (pattern, message) = match format {
            "email" => (EMAIL_PATTERN, "Invalid email address"),
            _ => (UUID_PATTERN, "Invalid UUID"),
        };
        json!({ "origin": "string", "code": "invalid_format", "format": format, "pattern": format!("/{pattern}/"),
                "path": path, "message": message })
    }

    pub fn invalid_value(values: &[&str], path: &[&str]) -> Value {
        let options = values.iter().map(|v| format!("\"{v}\"")).collect::<Vec<_>>().join("|");
        json!({ "code": "invalid_value", "values": values, "path": path, "message": format!("Invalid option: expected one of {options}") })
    }

    pub fn custom(message: &str) -> Value {
        json!({ "code": "custom", "path": [], "message": message })
    }
}

fn clamp(n: usize) -> i64 {
    i64::try_from(n).unwrap_or(i64::MAX)
}

/// Validates one JSON object body field by field, collecting every issue.
pub struct Fields<'a> {
    obj: Option<&'a Map<String, Value>>,
    issues: Vec<Value>,
}

#[derive(Clone, Copy)]
pub struct Str {
    pub trim: bool,
    pub min: usize,
    pub max: usize,
}

impl Str {
    pub const fn new(min: usize, max: usize) -> Self {
        Str { trim: false, min, max }
    }
    pub const fn trimmed(min: usize, max: usize) -> Self {
        Str { trim: true, min, max }
    }
}

impl<'a> Fields<'a> {
    pub fn new(body: &'a Option<Value>) -> Self {
        match body {
            Some(Value::Object(m)) => Fields { obj: Some(m), issues: vec![] },
            other => Fields { obj: None, issues: vec![issue::invalid_type("object", type_name(other.as_ref()), &[])] },
        }
    }

    fn get(&self, key: &str) -> Option<&'a Value> {
        self.obj.and_then(|m| m.get(key))
    }

    fn present(&self) -> bool {
        self.obj.is_some()
    }

    fn string(&mut self, key: &str, rule: Str, required: bool) -> Option<String> {
        if !self.present() {
            return None;
        }
        match self.get(key) {
            None if !required => None,
            Some(Value::String(s)) => {
                let s = if rule.trim { js_trim(s) } else { s.as_str() };
                let len = js_len(s);
                if len < rule.min {
                    self.issues.push(issue::too_small("string", clamp(rule.min), &[key]));
                    None
                } else if len > rule.max {
                    self.issues.push(issue::too_big("string", clamp(rule.max), &[key]));
                    None
                } else {
                    Some(s.to_string())
                }
            }
            other => {
                self.issues.push(issue::invalid_type("string", type_name(other), &[key]));
                None
            }
        }
    }

    pub fn req_str(&mut self, key: &str, rule: Str) -> Option<String> {
        self.string(key, rule, true)
    }

    pub fn opt_str(&mut self, key: &str, rule: Str) -> Option<String> {
        self.string(key, rule, false)
    }

    pub fn req_email(&mut self, key: &str, max: usize) -> Option<String> {
        let s = self.string(key, Str::new(0, max), true)?;
        if is_email(&s) {
            Some(s)
        } else {
            self.issues.push(issue::invalid_format("email", &[key]));
            None
        }
    }

    fn uuid(&mut self, key: &str, required: bool) -> Option<Uuid> {
        let s = self.string(key, Str::new(0, usize::MAX), required)?;
        let id = parse_uuid(&s);
        if id.is_none() {
            self.issues.push(issue::invalid_format("uuid", &[key]));
        }
        id
    }

    pub fn req_uuid(&mut self, key: &str) -> Option<Uuid> {
        self.uuid(key, true)
    }

    pub fn opt_uuid(&mut self, key: &str) -> Option<Uuid> {
        self.uuid(key, false)
    }

    /// An optional integer (`z.number().int().min().max()`).
    pub fn opt_int(&mut self, key: &str, min: i64, max: i64) -> Option<i64> {
        if !self.present() {
            return None;
        }
        match self.get(key) {
            None => None,
            Some(Value::Number(n)) => match check_int(n.as_f64().unwrap_or(f64::NAN), min, max, key) {
                Ok(v) => Some(v),
                Err(i) => {
                    self.issues.push(i);
                    None
                }
            },
            other => {
                self.issues.push(issue::invalid_type("number", type_name(other), &[key]));
                None
            }
        }
    }

    /// An optional number between `min` and `max`.
    pub fn opt_number(&mut self, key: &str, min: f64, max: f64) -> Option<f64> {
        if !self.present() {
            return None;
        }
        match self.get(key) {
            None => None,
            Some(Value::Number(n)) => {
                let v = n.as_f64().unwrap_or(f64::NAN);
                if v >= min && v <= max {
                    return Some(v);
                }
                self.custom(&format!("{key} must be between {min} and {max}"));
                None
            }
            other => {
                self.issues.push(issue::invalid_type("number", type_name(other), &[key]));
                None
            }
        }
    }

    /// An optional array of at most `max` elements.
    pub fn opt_array(&mut self, key: &str, max: usize) -> Option<&'a [Value]> {
        if !self.present() {
            return None;
        }
        match self.get(key) {
            None => None,
            Some(Value::Array(a)) if a.len() <= max => Some(a),
            Some(Value::Array(_)) => {
                self.issues.push(issue::too_big("array", clamp(max), &[key]));
                None
            }
            other => {
                self.issues.push(issue::invalid_type("array", type_name(other), &[key]));
                None
            }
        }
    }

    /// Takes over the issues of element `index` of the array `key`, prefixing their paths.
    pub fn absorb(&mut self, key: &str, index: usize, element: Fields<'_>) {
        for mut found in element.issues {
            if let Some(path) = found.get_mut("path").and_then(Value::as_array_mut) {
                path.splice(0..0, [json!(key), json!(index)]);
            }
            self.issues.push(found);
        }
    }

    /// `value` as one of the `allowed` strings.
    pub fn choice(&mut self, key: &str, value: &str, allowed: &[&'static str]) -> Option<&'static str> {
        let found = allowed.iter().find(|a| **a == value).copied();
        if found.is_none() {
            self.issues.push(issue::invalid_value(allowed, &[key]));
        }
        found
    }

    pub fn opt_bool(&mut self, key: &str) -> Option<bool> {
        if !self.present() {
            return None;
        }
        match self.get(key) {
            None => None,
            Some(Value::Bool(b)) => Some(*b),
            other => {
                self.issues.push(issue::invalid_type("boolean", type_name(other), &[key]));
                None
            }
        }
    }

    pub fn custom(&mut self, message: &str) {
        self.issues.push(issue::custom(message));
    }

    pub fn has_issues(&self) -> bool {
        !self.issues.is_empty()
    }

    pub fn finish(self) -> Result<(), ApiError> {
        if self.issues.is_empty() { Ok(()) } else { Err(ApiError::invalid_input(self.issues)) }
    }
}

/// `z.number().int().min(min).max(max)` on an already-numeric value.
pub fn check_int(f: f64, min: i64, max: i64, key: &str) -> Result<i64, Value> {
    if f.is_nan() {
        Err(issue::invalid_type("number", "NaN", &[key]))
    } else if !f.is_finite() || f.fract() != 0.0 {
        Err(issue::invalid_type("int", "number", &[key]))
    } else if f < min as f64 {
        Err(issue::too_small("number", min, &[key]))
    } else if f > max as f64 {
        Err(issue::too_big("number", max, &[key]))
    } else {
        Ok(f as i64)
    }
}

fn type_name(v: Option<&Value>) -> &'static str {
    match v {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

/// A single invalid path/query parameter.
pub fn invalid(issue: Value) -> ApiError {
    ApiError::invalid_input(vec![issue])
}

/// A `:id`-style path parameter that must be a UUID.
pub fn path_uuid(key: &str, raw: &str) -> Result<Uuid, ApiError> {
    parse_uuid(raw).ok_or_else(|| invalid(issue::invalid_format("uuid", &[key])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails() {
        assert!(is_email("ana@test.dev"));
        assert!(is_email("a.b+c@sub.example.com"));
        assert!(!is_email(".a@test.dev"));
        assert!(!is_email("a..b@test.dev"));
        assert!(!is_email("a@test"));
        assert!(!is_email("a@test.d"));
        assert!(!is_email("nope"));
    }

    #[test]
    fn uuids() {
        assert!(parse_uuid("5f0c6f3e-9a3b-4b8e-8f6e-1c2d3e4f5a6b").is_some());
        assert!(parse_uuid("00000000-0000-0000-0000-000000000000").is_some());
        assert!(parse_uuid("5f0c6f3e-9a3b-0b8e-8f6e-1c2d3e4f5a6b").is_none()); // version 0
        assert!(parse_uuid("5f0c6f3e-9a3b-4b8e-cf6e-1c2d3e4f5a6b").is_none()); // bad variant
        assert!(parse_uuid("x").is_none());
    }

    #[test]
    fn fields_collect_zod_shaped_issues() {
        let body = Some(json!({ "name": "  ", "size": 2.5, "ok": true, "n": 0 }));
        let mut f = Fields::new(&body);
        assert_eq!(f.opt_str("name", Str::trimmed(1, 80)), None);
        assert_eq!(f.opt_int("size", 1, 30), None);
        assert_eq!(f.opt_bool("ok"), Some(true));
        assert_eq!(f.opt_int("n", 1, 30), None);
        let err = f.finish().unwrap_err();
        assert_eq!(
            err.issues.unwrap()[2],
            json!({ "origin": "number", "code": "too_small", "minimum": 1, "inclusive": true, "path": ["n"],
                    "message": "Too small: expected number to be >=1" })
        );

        let none = None;
        assert_eq!(
            Fields::new(&none).finish().unwrap_err().issues.unwrap()[0],
            json!({ "expected": "object", "code": "invalid_type", "path": [],
                    "message": "Invalid input: expected object, received undefined" })
        );
    }

    #[test]
    fn counts_length_like_javascript() {
        assert_eq!(js_len("😀"), 2);
        assert_eq!(js_trim("\u{feff} a \n"), "a");
    }
}
