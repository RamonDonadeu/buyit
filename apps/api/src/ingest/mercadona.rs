//! Mercadona exposes the JSON API its own web shop uses. It is undocumented and unofficial:
//! keep request volume low and be ready for the shape to change.

use std::collections::VecDeque;
use std::time::Duration;

use anyhow::bail;
use serde_json::Value;

use super::types::{fetch_each, http_client, str_field, BoxFut, NormalizedProduct, StoreSource};
use crate::numfmt::{js_number, js_string, to_fixed};

const BASE: &str = "https://tienda.mercadona.es/api";

fn as_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => Some(js_number(s)),
        Value::Null => None,
        _ => Some(f64::NAN),
    }
}

/// `v == null || v === '' ? null : String(Number(v))`
fn num(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(v) => as_number(v).map(js_string),
    }
}

fn id_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.as_f64().map(js_string).unwrap_or_else(|| n.to_string()),
        Some(other) => other.to_string(),
        None => "undefined".into(),
    }
}

pub fn normalize_product(p: Value, category_path: &[String]) -> NormalizedProduct {
    let null = Value::Null;
    let pi = p.get("price_instructions").unwrap_or(&null);
    // Mercadona has no promotions, but shows the previous price when a price drops: treat that as the offer.
    let price = pi.get("unit_price").filter(|v| !v.is_null()).and_then(as_number);
    let previous = match pi.get("previous_unit_price") {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(js_number(s)),
        Some(Value::Number(n)) => n.as_f64(),
        _ => None,
    };
    let dropped = matches!((price, previous), (Some(p), Some(prev)) if prev > p);
    NormalizedProduct {
        external_id: id_string(p.get("id")),
        name: str_field(&p, "display_name").unwrap_or_default(),
        packaging: str_field(&p, "packaging").filter(|s| !s.is_empty()),
        thumbnail: str_field(&p, "thumbnail"),
        url: str_field(&p, "share_url"),
        ean: None,
        category_path: category_path.to_vec(),
        price: price.map(|p| to_fixed(p, 2)),
        regular_price: if dropped { previous.map(|p| to_fixed(p, 2)) } else { None },
        reference_price: num(pi.get("reference_price")),
        reference_format: str_field(pi, "reference_format"),
        unit_size: num(pi.get("unit_size")),
        size_format: str_field(pi, "size_format"),
        available: p.get("published") != Some(&Value::Bool(false)),
        raw: p,
    }
}

/// Flattens a category tree (as returned by /categories/{id}/) into products with their path.
pub fn collect_products(mut cat: Value, path: &[String]) -> Vec<NormalizedProduct> {
    let mut here = path.to_vec();
    here.push(str_field(&cat, "name").unwrap_or_default());
    let mut out = Vec::new();
    if let Some(Value::Array(products)) = cat.get_mut("products").map(Value::take) {
        out.extend(products.into_iter().map(|p| normalize_product(p, &here)));
    }
    if let Some(Value::Array(subs)) = cat.get_mut("categories").map(Value::take) {
        for sub in subs {
            out.extend(collect_products(sub, &here));
        }
    }
    out
}

/// Streams products category by category. `warehouse` selects the price zone (mad1, bcn1,
/// vlc1...); prices can differ between zones.
pub struct Mercadona {
    http: reqwest::Client,
    warehouse: String,
    delay: Duration,
    /// (top-level group name, subcategory id), loaded on the first batch.
    queue: Option<VecDeque<(String, Value)>>,
}

impl Mercadona {
    pub fn new(warehouse: &str) -> Self {
        Mercadona { http: http_client(), warehouse: warehouse.to_string(), delay: Duration::from_millis(250), queue: None }
    }

    async fn get_json(&self, path: &str) -> anyhow::Result<Value> {
        let sep = if path.contains('?') { '&' } else { '?' };
        let url = format!("{BASE}{path}{sep}lang=es&wh={}", self.warehouse);
        let res = self.http.get(url).send().await?;
        if !res.status().is_success() {
            bail!("Mercadona {path} -> HTTP {}", res.status().as_u16());
        }
        Ok(serde_json::from_slice(&res.bytes().await?)?)
    }

    async fn next(&mut self) -> anyhow::Result<Option<Vec<NormalizedProduct>>> {
        if self.queue.is_none() {
            let top = self.get_json("/categories/").await?;
            let mut queue = VecDeque::new();
            for group in top.get("results").and_then(Value::as_array).into_iter().flatten() {
                let name = str_field(group, "name").unwrap_or_default();
                for sub in group.get("categories").and_then(Value::as_array).into_iter().flatten() {
                    queue.push_back((name.clone(), sub.get("id").cloned().unwrap_or(Value::Null)));
                }
            }
            self.queue = Some(queue);
        }
        let Some((group, id)) = self.queue.as_mut().and_then(VecDeque::pop_front) else { return Ok(None) };
        tokio::time::sleep(self.delay).await;
        let detail = self.get_json(&format!("/categories/{}/", id_string(Some(&id)))).await?;
        Ok(Some(collect_products(detail, &[group])))
    }
}

impl StoreSource for Mercadona {
    fn id(&self) -> &str {
        "mercadona"
    }
    fn name(&self) -> &str {
        "Mercadona"
    }
    fn next_batch(&mut self) -> BoxFut<'_, anyhow::Result<Option<Vec<NormalizedProduct>>>> {
        Box::pin(self.next())
    }
    fn fetch_products<'a>(&'a mut self, external_ids: &'a [String]) -> BoxFut<'a, anyhow::Result<Vec<NormalizedProduct>>> {
        Box::pin(async move {
            let wh = &self.warehouse;
            let docs = fetch_each(&self.http, "mercadona", external_ids, self.delay, |id| {
                format!("{BASE}/products/{id}/?lang=es&wh={wh}")
            })
            .await?;
            Ok(docs.into_iter().map(|p| normalize_product(p, &[])).collect())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn flattens_nested_categories_and_normalizes_prices() {
        let tree = json!({
            "id": 112,
            "name": "Aceite, vinagre y sal",
            "categories": [{
                "id": 420,
                "name": "Aceite de oliva",
                "products": [{
                    "id": "4241",
                    "display_name": "Aceite de oliva 0,4º Hacendado",
                    "packaging": "Garrafa",
                    "share_url": "https://tienda.mercadona.es/product/4241",
                    "price_instructions": {
                        "unit_price": "16.75",
                        "reference_price": "3.350",
                        "reference_format": "L",
                        "unit_size": 5.0,
                        "size_format": "l"
                    }
                }]
            }]
        });
        let products = collect_products(tree, &["Aceite, especias y salsas".to_string()]);
        let p = &products[0];
        assert_eq!(p.external_id, "4241");
        assert_eq!(p.price.as_deref(), Some("16.75"));
        assert_eq!(p.reference_price.as_deref(), Some("3.35"));
        assert_eq!(p.reference_format.as_deref(), Some("L"));
        assert_eq!(p.unit_size.as_deref(), Some("5"));
        assert_eq!(p.category_path, vec!["Aceite, especias y salsas", "Aceite, vinagre y sal", "Aceite de oliva"]);
        assert_eq!(p.url.as_deref(), Some("https://tienda.mercadona.es/product/4241"));
        assert!(p.available);
        assert_eq!(p.raw["id"], "4241");
    }

    #[test]
    fn treats_a_lower_price_than_previous_unit_price_as_a_price_drop() {
        let product = |unit: &str, previous: Value| {
            let cat = json!({ "id": 1, "name": "C", "products": [{
                "id": "1", "display_name": "X",
                "price_instructions": { "unit_price": unit, "previous_unit_price": previous }
            }]});
            collect_products(cat, &[]).remove(0)
        };
        assert_eq!(product("16.75", json!("       17.25")).regular_price.as_deref(), Some("17.25"));
        assert_eq!(product("16.75", Value::Null).regular_price, None);
        assert_eq!(product("18.00", json!("17.25")).regular_price, None);
    }

    #[test]
    fn unpublished_products_are_unavailable() {
        let p = normalize_product(json!({ "id": 7, "display_name": "Y", "published": false, "packaging": "" }), &[]);
        assert_eq!(p.external_id, "7");
        assert!(!p.available);
        assert_eq!(p.packaging, None);
        assert_eq!(p.price, None);
    }
}
