//! Consum's web shop serves its catalog from a public JSON API (undocumented, unofficial):
//! keep request volume low and be ready for the shape to change.

use std::time::Duration;

use anyhow::bail;
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

use super::types::{fetch_each, http_client, str_field, BoxFut, NormalizedProduct, StoreSource};
use crate::numfmt::{js_number, to_fixed};

const BASE: &str = "https://tienda.consum.es/api/rest/V1.0";
const PAGE_SIZE: usize = 100; // the API caps pages at 100

static UNIT_LABEL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([\d.,]+)\s*([a-zA-Z]+)$").unwrap());

/// Every word's first letter uppercase, the rest lowercase.
fn title_case(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut at_start = true;
    for c in s.to_lowercase().chars() {
        if at_start && c.is_alphabetic() {
            out.extend(c.to_uppercase());
        } else {
            out.push(c);
        }
        at_start = c.is_whitespace();
    }
    out
}

/// Unit price label like "1 Kg", "100 Gr", "1 L", "100 Ml", "1 U" → multiplier to get €/kg, €/L or €/ud.
pub fn reference_unit(label: Option<&str>) -> Option<(&'static str, f64)> {
    let caps = UNIT_LABEL.captures(label?.trim())?;
    let qty = js_number(&caps[1].replacen(',', ".", 1));
    if qty == 0.0 || qty.is_nan() {
        return None;
    }
    match caps[2].to_lowercase().as_str() {
        "kg" => Some(("kg", 1.0 / qty)),
        "gr" | "g" => Some(("kg", 1000.0 / qty)),
        "l" => Some(("L", 1.0 / qty)),
        "ml" => Some(("L", 1000.0 / qty)),
        "cl" => Some(("L", 100.0 / qty)),
        "u" | "ud" => Some(("ud", 1.0 / qty)),
        _ => None,
    }
}

/// productData.imageURL points at "<code>.jpg", which the Consum CDN answers with 404 for most
/// products; the gallery in `media` ("<code>_001.jpg"...) is what their shop actually shows.
pub fn pick_image(p: &Value) -> Option<String> {
    let mut gallery: Vec<&Value> = p
        .get("media")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|m| {
            let has_url = m.get("url").and_then(Value::as_str).is_some_and(|u| !u.is_empty());
            let kind = m.get("type").and_then(Value::as_str).unwrap_or("");
            has_url && (kind.is_empty() || kind == "P")
        })
        .collect();
    gallery.sort_by(|a, b| {
        let order = |m: &Value| m.get("order").and_then(Value::as_f64).unwrap_or(99.0);
        order(a).total_cmp(&order(b))
    });
    gallery
        .first()
        .and_then(|m| str_field(m, "url"))
        .or_else(|| p.get("productData").and_then(|d| str_field(d, "imageURL")))
}

/// `new Date(s)` for the formats the API uses; `None` when JavaScript would get an Invalid Date.
fn parse_date(s: &str) -> Option<DateTime<Utc>> {
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some(d.with_timezone(&Utc));
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f%z", "%Y-%m-%dT%H:%M:%S%z"] {
        if let Ok(d) = DateTime::parse_from_str(s, fmt) {
            return Some(d.with_timezone(&Utc));
        }
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M"] {
        if let Ok(d) = NaiveDateTime::parse_from_str(s, fmt) {
            return Some(d.and_utc());
        }
    }
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok().map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc())
}

fn cents(price: &Value, key: &str) -> f64 {
    price.get("value").and_then(|v| v.get(key)).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

pub fn normalize_consum(p: Value, now: DateTime<Utc>) -> NormalizedProduct {
    let null = Value::Null;
    let d = p.get("productData").unwrap_or(&null);
    // Use the active offer price when there is one.
    let prices = p.get("priceData").and_then(|x| x.get("prices")).and_then(Value::as_array);
    let active: Vec<&Value> = prices
        .into_iter()
        .flatten()
        .filter(|x| match x.get("toDate") {
            None | Some(Value::Null) => true,
            Some(Value::String(s)) if s.is_empty() => true,
            Some(Value::String(s)) => parse_date(s).is_some_and(|t| t >= now),
            Some(_) => false,
        })
        .collect();
    let kind = |x: &Value| x.get("id").and_then(Value::as_str).map(str::to_string);
    let regular = active.iter().copied().find(|x| kind(x).as_deref() == Some("PRICE"));
    let chosen = active.iter().copied().find(|x| kind(x).as_deref() == Some("OFFER_PRICE")).or(regular).or(active.first().copied());
    let unit_label = p.get("priceData").and_then(|x| x.get("unitPriceUnitType")).and_then(Value::as_str);
    let reference = reference_unit(unit_label);

    let base_name = str_field(d, "name").unwrap_or_default();
    // Mercadona names include the brand ("… Hacendado"); do the same so both stores search alike.
    let brand = d
        .get("brand")
        .and_then(|b| b.get("name"))
        .and_then(Value::as_str)
        .filter(|b| !b.is_empty())
        .map(title_case);
    let name = match &brand {
        Some(b) if !base_name.to_lowercase().contains(&b.to_lowercase()) => format!("{base_name} {b}"),
        _ => base_name.clone(),
    };
    // The description is the name plus the pack size ("Té Negro 25 Bolsitas 25 U").
    let size = d
        .get("description")
        .and_then(Value::as_str)
        .and_then(|desc| desc.strip_prefix(base_name.as_str()))
        .map(|rest| crate::validate::js_trim(rest).to_string())
        .unwrap_or_default();

    let regular_price = match (chosen, regular) {
        (Some(c), Some(r)) if kind(c).as_deref() == Some("OFFER_PRICE") && cents(r, "centAmount") > cents(c, "centAmount") => {
            Some(to_fixed(cents(r, "centAmount"), 2))
        }
        _ => None,
    };
    let ean = match p.get("ean") {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    };
    let available = d.get("availability").and_then(Value::as_str) != Some("0")
        && !d.get("temporaryOutOfStock").and_then(Value::as_bool).unwrap_or(false);

    NormalizedProduct {
        external_id: match p.get("id") {
            Some(Value::String(s)) => s.clone(),
            Some(v) => v.as_f64().map(crate::numfmt::js_string).unwrap_or_else(|| v.to_string()),
            None => "undefined".into(),
        },
        name,
        packaging: if size.is_empty() { None } else { Some(size) },
        thumbnail: pick_image(&p),
        url: str_field(d, "url"),
        ean: Some(ean),
        category_path: p
            .get("categories")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|c| str_field(c, "name").unwrap_or_default())
            .collect(),
        price: chosen.map(|c| to_fixed(cents(c, "centAmount"), 2)),
        regular_price,
        reference_price: match (chosen, reference) {
            (Some(c), Some((_, factor))) => Some(to_fixed(cents(c, "centUnitAmount") * factor, 3)),
            _ => None,
        },
        reference_format: reference.map(|(f, _)| f.to_string()),
        unit_size: None,
        size_format: None,
        available,
        raw: p,
    }
}

pub struct Consum {
    http: reqwest::Client,
    delay: Duration,
    offset: usize,
    done: bool,
}

impl Consum {
    pub fn new() -> Self {
        Consum { http: http_client(), delay: Duration::from_millis(300), offset: 0, done: false }
    }

    async fn next(&mut self) -> anyhow::Result<Option<Vec<NormalizedProduct>>> {
        if self.done {
            return Ok(None);
        }
        if self.offset > 0 {
            tokio::time::sleep(self.delay).await;
        }
        let offset = self.offset;
        let res = self
            .http
            .get(format!("{BASE}/catalog/product?limit={PAGE_SIZE}&offset={offset}"))
            .header("accept", "application/json")
            .send()
            .await?;
        if !res.status().is_success() {
            bail!("Consum offset {offset} -> HTTP {}", res.status().as_u16());
        }
        let mut page: Value = serde_json::from_slice(&res.bytes().await?)?;
        let has_more = page.get("hasMore").and_then(Value::as_bool).unwrap_or(false);
        let products = match page.get_mut("products").map(Value::take) {
            Some(Value::Array(a)) => a,
            _ => bail!("Consum offset {offset}: unexpected response"),
        };
        if !has_more || products.is_empty() {
            self.done = true;
        }
        self.offset += PAGE_SIZE;
        let now = Utc::now();
        Ok(Some(products.into_iter().map(|p| normalize_consum(p, now)).collect()))
    }
}

impl Default for Consum {
    fn default() -> Self {
        Self::new()
    }
}

impl StoreSource for Consum {
    fn id(&self) -> &str {
        "consum"
    }
    fn name(&self) -> &str {
        "Consum"
    }
    fn next_batch(&mut self) -> BoxFut<'_, anyhow::Result<Option<Vec<NormalizedProduct>>>> {
        Box::pin(self.next())
    }
    fn fetch_products<'a>(&'a mut self, external_ids: &'a [String]) -> BoxFut<'a, anyhow::Result<Vec<NormalizedProduct>>> {
        Box::pin(async move {
            let docs = fetch_each(&self.http, "consum", external_ids, self.delay, |id| format!("{BASE}/catalog/product/{id}")).await?;
            let now = Utc::now();
            Ok(docs.into_iter().map(|p| normalize_consum(p, now)).collect())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base() -> Value {
        json!({
            "id": 5540,
            "code": "7034754",
            "ean": "8412900713218",
            "productData": {
                "name": "Té NEGRO BREAKFAST 25 Bolsitas",
                "brand": { "name": "POMPADOUR" },
                "url": "https://tienda.consum.es/es/p/te/7034754",
                "imageURL": "https://cdn/7034754.jpg",
                "description": "Té NEGRO BREAKFAST 25 Bolsitas 25 U",
                "availability": "1",
                "temporaryOutOfStock": false
            },
            "priceData": {
                "prices": [{ "id": "PRICE", "toDate": "2099-12-31T22:59:59Z", "value": { "centAmount": 2.29, "centUnitAmount": 0.09 } }],
                "unitPriceUnitType": "1 U"
            },
            "categories": [{ "id": 1933, "name": "Té" }]
        })
    }

    fn now() -> DateTime<Utc> {
        Utc::now()
    }

    #[test]
    fn maps_name_brand_size_ean_price_and_category() {
        let p = normalize_consum(base(), now());
        assert_eq!(p.external_id, "5540");
        assert_eq!(p.name, "Té NEGRO BREAKFAST 25 Bolsitas Pompadour");
        assert_eq!(p.packaging.as_deref(), Some("25 U"));
        assert_eq!(p.ean, Some(Some("8412900713218".into())));
        assert_eq!(p.price.as_deref(), Some("2.29"));
        assert_eq!(p.reference_price.as_deref(), Some("0.090"));
        assert_eq!(p.reference_format.as_deref(), Some("ud"));
        assert_eq!(p.category_path, vec!["Té"]);
        assert!(p.available);
    }

    #[test]
    fn prefers_an_active_offer_price_and_normalizes_per_100g_prices_to_kg() {
        let mut v = base();
        v["priceData"] = json!({
            "prices": [
                { "id": "PRICE", "value": { "centAmount": 3, "centUnitAmount": 1.5 } },
                { "id": "OFFER_PRICE", "toDate": "2099-01-01T00:00:00Z", "value": { "centAmount": 2.5, "centUnitAmount": 1.25 } }
            ],
            "unitPriceUnitType": "100 Gr"
        });
        let p = normalize_consum(v, now());
        assert_eq!(p.price.as_deref(), Some("2.50"));
        assert_eq!(p.regular_price.as_deref(), Some("3.00"));
        assert_eq!(p.reference_price.as_deref(), Some("12.500"));
        assert_eq!(p.reference_format.as_deref(), Some("kg"));
    }

    #[test]
    fn ignores_expired_offers_and_marks_out_of_stock_products_unavailable() {
        let mut v = base();
        v["productData"]["temporaryOutOfStock"] = json!(true);
        v["priceData"] = json!({
            "prices": [
                { "id": "PRICE", "value": { "centAmount": 3, "centUnitAmount": 3 } },
                { "id": "OFFER_PRICE", "toDate": "2020-01-01T00:00:00Z", "value": { "centAmount": 1, "centUnitAmount": 1 } }
            ],
            "unitPriceUnitType": "1 Kg"
        });
        let p = normalize_consum(v, "2026-11-07T00:00:00Z".parse().unwrap());
        assert_eq!(p.price.as_deref(), Some("3.00"));
        assert_eq!(p.regular_price, None); // the offer expired
        assert!(!p.available);
    }

    #[test]
    fn uses_the_first_gallery_image_not_the_broken_image_url() {
        let mut v = base();
        v["media"] = json!([
            { "url": "https://cdn/7034754_002.jpg", "order": 2, "type": "P" },
            { "url": "https://cdn/7034754_001.jpg", "order": 1, "type": "P" }
        ]);
        assert_eq!(normalize_consum(v, now()).thumbnail.as_deref(), Some("https://cdn/7034754_001.jpg"));
    }

    #[test]
    fn falls_back_to_image_url_when_there_is_no_gallery() {
        assert_eq!(normalize_consum(base(), now()).thumbnail.as_deref(), Some("https://cdn/7034754.jpg"));
    }

    #[test]
    fn reference_units() {
        for (label, format, factor) in
            [("1 Kg", "kg", 1.0), ("100 Gr", "kg", 10.0), ("1 L", "L", 1.0), ("100 Ml", "L", 10.0), ("1 U", "ud", 1.0)]
        {
            assert_eq!(reference_unit(Some(label)), Some((format, factor)), "{label}");
        }
        assert_eq!(reference_unit(Some("")), None);
        assert_eq!(reference_unit(None), None);
    }

    #[test]
    fn title_cases_brands() {
        assert_eq!(title_case("POMPADOUR"), "Pompadour");
        assert_eq!(title_case("LA ÚNICA marca"), "La Única Marca");
    }
}
