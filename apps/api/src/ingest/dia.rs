//! Dia server-renders its shop and embeds each page's view model as JSON in a
//! `vike_pageContext` script tag; there is no listing API it allows robots to use (its robots.txt
//! disallows the search API). Category pages carry 20 products each. Unofficial: keep request
//! volume low and be ready for the shape to change.

use std::collections::{HashSet, VecDeque};
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{bail, Context};
use regex::Regex;
use serde_json::Value;

use super::types::{fetch_each, http_client, str_field, BoxFut, NormalizedProduct, StoreSource};
use crate::numfmt::{js_string, to_fixed};

const BASE: &str = "https://www.dia.es";

/// Any category page carries the whole category tree in its header; the home page does not.
const SEED_CATEGORY: &str = "/conservas-caldos-y-cremas/conservas-de-fruta/c/L2298";

/// robots.txt only allows `pag-1` to `pag-5`, so a category lists at most 100 products.
const MAX_PAGE: u32 = 5;

/// Seasonal and curated groups that repeat products from the regular aisles. They are walked
/// last so a product keeps its regular aisle as category; only products sold nowhere else
/// end up under them.
const CURATED_GROUPS: [&str; 2] = ["L124", "L128"]; // Navidad, Novedades y recomendados

static PAGE_CONTEXT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?s)<script id="vike_pageContext" type="application/json">(.*?)</script>"#).unwrap());

/// The JSON view model embedded in a Dia page.
pub fn page_context(html: &str) -> anyhow::Result<Value> {
    let json = PAGE_CONTEXT.captures(html).context("no vike_pageContext payload")?;
    Ok(serde_json::from_str(&json[1])?)
}

/// A leaf category to list: (group name, category name, link).
#[derive(Debug, Clone, PartialEq)]
pub struct Leaf {
    pub group: String,
    pub name: String,
    pub link: String,
}

/// Leaf categories from the header tree, curated groups last. Each group's "Todo …" entry links
/// to the group itself and would repeat all its children, so it is skipped.
pub fn leaf_categories(context: &Value) -> Vec<Leaf> {
    let tree = context
        .pointer("/INITIAL_STATE/header/categoriesData/categories")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let (curated, regular): (Vec<&Value>, Vec<&Value>) =
        tree.iter().partition(|g| g.get("id").and_then(Value::as_str).is_some_and(|id| CURATED_GROUPS.contains(&id)));
    let mut seen = HashSet::new();
    let mut leaves = Vec::new();
    for group in regular.into_iter().chain(curated) {
        let group_name = str_field(group, "name").unwrap_or_default();
        let group_id = group.get("id");
        let children = group.get("children").and_then(Value::as_array).filter(|c| !c.is_empty());
        let entries: Vec<&Value> = match children {
            Some(c) => c.iter().filter(|c| c.get("id") != group_id).collect(),
            None => vec![group],
        };
        for leaf in entries {
            let Some(link) = str_field(leaf, "link") else { continue };
            if seen.insert(link.clone()) {
                leaves.push(Leaf { group: group_name.clone(), name: str_field(leaf, "name").unwrap_or_default(), link });
            }
        }
    }
    leaves
}

/// `/a/b/c/L1` → `/a/b/pag-2/c/L1`: Dia wants the page before the `/c/` segment, and that is
/// also the form robots.txt allows.
pub fn page_url(link: &str, page: u32) -> String {
    if page <= 1 {
        return link.to_string();
    }
    match link.rsplit_once("/c/") {
        Some((head, tail)) => format!("{head}/pag-{page}/c/{tail}"),
        None => format!("{link}/pag-{page}"),
    }
}

fn reference_format(measure_unit: Option<&str>) -> Option<&'static str> {
    match measure_unit? {
        "KILO" => Some("kg"),
        "LITRO" => Some("L"),
        "UNIDAD" => Some("ud"),
        _ => None,
    }
}

fn absolute(path: Option<String>) -> Option<String> {
    path.filter(|p| !p.is_empty()).map(|p| if p.starts_with('/') { format!("{BASE}{p}") } else { p })
}

/// A product from a category listing (`l2.plp_items`) or a product page, which share `prices`.
pub fn normalize_dia(p: Value, category_path: &[String]) -> NormalizedProduct {
    let null = Value::Null;
    let prices = p.get("prices").unwrap_or(&null);
    let price = prices.get("price").and_then(Value::as_f64);
    let strikethrough = prices.get("strikethrough_price").and_then(Value::as_f64);
    let regular_price = match (price, strikethrough) {
        (Some(p), Some(s)) if s > p => Some(to_fixed(s, 2)),
        _ => None,
    };
    let reference = reference_format(prices.get("measure_unit").and_then(Value::as_str));
    NormalizedProduct {
        external_id: str_field(&p, "sku_id").unwrap_or_default(),
        name: str_field(&p, "display_name").unwrap_or_default(),
        // The pack size is only part of the name ("… 3 x 137 g").
        packaging: None,
        thumbnail: absolute(str_field(&p, "image")),
        url: absolute(str_field(&p, "url")),
        // Dia exposes no barcode.
        ean: None,
        category_path: category_path.to_vec(),
        price: price.map(|p| to_fixed(p, 2)),
        regular_price,
        reference_price: reference.and(prices.get("price_per_unit").and_then(Value::as_f64)).map(js_string),
        reference_format: reference.map(str::to_string),
        unit_size: None,
        size_format: None,
        available: p.get("units_in_stock").and_then(Value::as_f64) != Some(0.0),
        raw: p,
    }
}

/// Products listed on one category page, skipping layout markers mixed into `plp_items`.
pub fn page_products(context: &mut Value) -> Vec<Value> {
    match context.pointer_mut("/INITIAL_STATE/l2/plp_items").map(Value::take) {
        Some(Value::Array(items)) => items.into_iter().filter(|i| i.get("sku_id").is_some() && i.get("prices").is_some()).collect(),
        _ => Vec::new(),
    }
}

fn total_pages(context: &Value) -> u32 {
    context.pointer("/INITIAL_STATE/pagination/pagination/total_pages").and_then(Value::as_u64).unwrap_or(1) as u32
}

/// Streams the catalog one category page at a time. Prices are Dia's anonymous national ones.
pub struct Dia {
    http: reqwest::Client,
    delay: Duration,
    queue: Option<VecDeque<Leaf>>,
    current: Option<(Leaf, u32)>,
    seen: HashSet<String>,
    truncated: Vec<String>,
}

impl Dia {
    pub fn new() -> Self {
        Dia {
            http: http_client(),
            delay: Duration::from_millis(600),
            queue: None,
            current: None,
            seen: HashSet::new(),
            truncated: Vec::new(),
        }
    }

    async fn get_text(&self, path: &str) -> anyhow::Result<String> {
        tokio::time::sleep(self.delay).await;
        let res = self.http.get(format!("{BASE}{path}")).send().await?;
        if !res.status().is_success() {
            bail!("Dia {path} -> HTTP {}", res.status().as_u16());
        }
        Ok(res.text().await?)
    }

    async fn next(&mut self) -> anyhow::Result<Option<Vec<NormalizedProduct>>> {
        if self.queue.is_none() {
            let context = page_context(&self.get_text(SEED_CATEGORY).await?)?;
            let leaves = leaf_categories(&context);
            if leaves.is_empty() {
                bail!("Dia: no category tree at {SEED_CATEGORY}");
            }
            self.queue = Some(leaves.into());
        }
        loop {
            let (leaf, page) = match self.current.take() {
                Some(c) => c,
                None => match self.queue.as_mut().and_then(VecDeque::pop_front) {
                    Some(leaf) => (leaf, 1),
                    None => {
                        if !self.truncated.is_empty() {
                            tracing::warn!(
                                categories = self.truncated.len(),
                                first = %self.truncated[0],
                                "dia categories longer than the 5 pages robots.txt allows were cut short"
                            );
                        }
                        return Ok(None);
                    }
                },
            };
            let mut context = page_context(&self.get_text(&page_url(&leaf.link, page)).await?)
                .with_context(|| format!("Dia {}", page_url(&leaf.link, page)))?;
            let pages = total_pages(&context);
            let items = page_products(&mut context);
            if !items.is_empty() && page < pages.min(MAX_PAGE) {
                self.current = Some((leaf.clone(), page + 1));
            } else if pages > MAX_PAGE && page == MAX_PAGE {
                self.truncated.push(leaf.link.clone());
            }
            let path = [leaf.group.clone(), leaf.name.clone()];
            let batch: Vec<NormalizedProduct> = items
                .into_iter()
                .map(|p| normalize_dia(p, &path))
                .filter(|p| !p.external_id.is_empty() && self.seen.insert(p.external_id.clone()))
                .collect();
            if !batch.is_empty() {
                return Ok(Some(batch));
            }
        }
    }
}

impl Default for Dia {
    fn default() -> Self {
        Self::new()
    }
}

impl StoreSource for Dia {
    fn id(&self) -> &str {
        "dia"
    }
    fn name(&self) -> &str {
        "Dia"
    }
    fn next_batch(&mut self) -> BoxFut<'_, anyhow::Result<Option<Vec<NormalizedProduct>>>> {
        Box::pin(self.next())
    }
    fn fetch_products<'a>(&'a mut self, external_ids: &'a [String]) -> BoxFut<'a, anyhow::Result<Vec<NormalizedProduct>>> {
        Box::pin(async move {
            let docs =
                fetch_each(&self.http, "dia", external_ids, self.delay, |id| format!("{BASE}/api/v1/pdp-back/{id}")).await?;
            Ok(docs.into_iter().filter_map(detail_to_item).map(|p| normalize_dia(p, &[])).collect())
        })
    }
}

/// A product page document (`/api/v1/pdp-back/<sku>`) in the shape of a listing item.
pub fn detail_to_item(mut doc: Value) -> Option<Value> {
    let mut p = doc.get_mut("product").map(Value::take).filter(Value::is_object)?;
    let title = p.pointer("/primary_info/title").cloned().unwrap_or(Value::Null);
    let image = p.pointer("/images/0").cloned().unwrap_or(Value::Null);
    p["display_name"] = title;
    p["image"] = image;
    Some(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item() -> Value {
        json!({
            "brand": "Dia Fruticampo",
            "display_name": "Piña en su jugo en rodajas Dia Fruticampo 3 x 137 g",
            "image": "/product_images/1807/1807_ISO_0_ES.jpg",
            "prices": {
                "currency": "EUR", "discount_percentage": 0, "measure_unit": "KILO",
                "price": 2.06, "price_per_unit": 5.01, "strikethrough_price": 2.06
            },
            "sku_id": "1807",
            "units_in_stock": 211,
            "url": "/conservas-caldos-y-cremas/conservas-de-fruta/p/1807"
        })
    }

    #[test]
    fn normalizes_a_listing_item() {
        let p = normalize_dia(item(), &["Conservas, caldos y cremas".into(), "Conservas de fruta".into()]);
        assert_eq!(p.external_id, "1807");
        assert_eq!(p.name, "Piña en su jugo en rodajas Dia Fruticampo 3 x 137 g");
        assert_eq!(p.price.as_deref(), Some("2.06"));
        assert_eq!(p.regular_price, None);
        assert_eq!(p.reference_price.as_deref(), Some("5.01"));
        assert_eq!(p.reference_format.as_deref(), Some("kg"));
        assert_eq!(p.thumbnail.as_deref(), Some("https://www.dia.es/product_images/1807/1807_ISO_0_ES.jpg"));
        assert_eq!(p.url.as_deref(), Some("https://www.dia.es/conservas-caldos-y-cremas/conservas-de-fruta/p/1807"));
        assert_eq!(p.ean, None);
        assert_eq!(p.category_path, vec!["Conservas, caldos y cremas", "Conservas de fruta"]);
        assert!(p.available);
    }

    #[test]
    fn a_higher_strikethrough_price_is_the_regular_price() {
        let mut v = item();
        v["prices"]["price"] = json!(1.5);
        assert_eq!(normalize_dia(v, &[]).regular_price.as_deref(), Some("2.06"));
    }

    #[test]
    fn out_of_stock_products_are_unavailable_and_unknown_units_have_no_reference_price() {
        let mut v = item();
        v["units_in_stock"] = json!(0);
        v["prices"]["measure_unit"] = json!("LAVADO");
        let p = normalize_dia(v, &[]);
        assert!(!p.available);
        assert_eq!(p.reference_price, None);
        assert_eq!(p.reference_format, None);
    }

    #[test]
    fn reads_the_embedded_page_context_and_skips_layout_markers() {
        let html = r#"<html><script id="vike_pageContext" type="application/json">{"INITIAL_STATE":{
            "l2":{"plp_items":[{"type":"PaginationDivider"},{"sku_id":"1","prices":{"price":1}}]},
            "pagination":{"pagination":{"total_pages":3}}}}</script></html>"#;
        let mut ctx = page_context(html).unwrap();
        assert_eq!(total_pages(&ctx), 3);
        let items = page_products(&mut ctx);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["sku_id"], "1");
        assert!(page_context("<html></html>").is_err());
    }

    #[test]
    fn lists_leaves_without_the_todo_entry_and_curated_groups_last() {
        let ctx = json!({ "INITIAL_STATE": { "header": { "categoriesData": { "categories": [
            { "id": "L124", "name": "Navidad", "link": "/navidad/c/L124", "children": [
                { "id": "L124", "name": "Todo navidad", "link": "/navidad/c/L124" },
                { "id": "L2225", "name": "Entrantes", "link": "/navidad/entrantes/c/L2225" }
            ]},
            { "id": "L105", "name": "Frutas", "link": "/frutas/c/L105", "children": [
                { "id": "L105", "name": "Todo frutas", "link": "/frutas/c/L105" },
                { "id": "L2001", "name": "Plátanos", "link": "/frutas/platanos/c/L2001" }
            ]},
            { "id": "L999", "name": "Sin hijos", "link": "/sin-hijos/c/L999" }
        ]}}}});
        let links: Vec<String> = leaf_categories(&ctx).into_iter().map(|l| format!("{}>{}", l.group, l.name)).collect();
        assert_eq!(links, vec!["Frutas>Plátanos", "Sin hijos>Sin hijos", "Navidad>Entrantes"]);
    }

    #[test]
    fn reads_a_product_page_like_a_listing_item() {
        let doc = json!({ "cart": {}, "product": {
            "sku_id": "1807",
            "primary_info": { "title": "Piña en su jugo" },
            "images": ["/product_images/1807/1807_ISO_0_ES.jpg", "/product_images/1807/1807_FRO_0_ES.jpg"],
            "prices": { "measure_unit": "KILO", "price": 1.9, "price_per_unit": 4.62, "strikethrough_price": 2.06 },
            "units_in_stock": 3
        }});
        let p = normalize_dia(detail_to_item(doc).unwrap(), &[]);
        assert_eq!(p.external_id, "1807");
        assert_eq!(p.name, "Piña en su jugo");
        assert_eq!(p.thumbnail.as_deref(), Some("https://www.dia.es/product_images/1807/1807_ISO_0_ES.jpg"));
        assert_eq!(p.price.as_deref(), Some("1.90"));
        assert_eq!(p.regular_price.as_deref(), Some("2.06"));
        assert!(detail_to_item(json!({ "error": "not found" })).is_none());
    }

    #[test]
    fn puts_the_page_before_the_category_code() {
        assert_eq!(page_url("/frutas/platanos/c/L2001", 1), "/frutas/platanos/c/L2001");
        assert_eq!(page_url("/frutas/platanos/c/L2001", 3), "/frutas/platanos/pag-3/c/L2001");
    }
}
