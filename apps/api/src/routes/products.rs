use std::collections::HashMap;

use axum::extract::{Path, RawQuery, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use serde_json::json;
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

use crate::auth::MaybeUser;
use crate::collate::es_cmp;
use crate::error::{ApiError, ApiResult};
use crate::http::{no_content, query_map, AppState, JsonBody};
use crate::numfmt::js_number;
use crate::validate::{check_int, invalid, issue, js_len, js_trim, path_uuid};

#[derive(Clone, Copy, PartialEq)]
enum Diet {
    Vegetarian,
    Vegan,
}

struct SearchQuery {
    q: String,
    stores: Vec<String>,
    favorites: bool,
    offers: bool,
    diet: Option<Diet>,
    cat1: Option<String>,
    cat2: Option<String>,
    limit: i64,
    offset: i64,
}

fn stores_param(m: &HashMap<String, String>) -> Vec<String> {
    m.get("stores")
        .map(|v| v.split(',').map(|s| js_trim(s).to_string()).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default()
}

fn diet_param(m: &HashMap<String, String>) -> ApiResult<Option<Diet>> {
    match m.get("diet").map(String::as_str) {
        None => Ok(None),
        Some("vegetarian") => Ok(Some(Diet::Vegetarian)),
        Some("vegan") => Ok(Some(Diet::Vegan)),
        Some(_) => Err(invalid(issue::invalid_value(&["vegetarian", "vegan"], &["diet"]))),
    }
}

fn flag_param(m: &HashMap<String, String>, key: &str) -> ApiResult<bool> {
    match m.get(key).map(String::as_str) {
        None | Some("0") | Some("false") => Ok(false),
        Some("1") | Some("true") => Ok(true),
        Some(_) => Err(invalid(issue::invalid_value(&["0", "1", "true", "false"], &[key]))),
    }
}

fn text_param(m: &HashMap<String, String>, key: &str, max: usize) -> ApiResult<Option<String>> {
    match m.get(key) {
        None => Ok(None),
        Some(v) => {
            let v = js_trim(v);
            if js_len(v) > max {
                return Err(invalid(issue::too_big("string", max as i64, &[key])));
            }
            Ok(Some(v.to_string()))
        }
    }
}

/// `z.coerce.number().int().min().max().default()`.
fn int_param(m: &HashMap<String, String>, key: &str, min: i64, max: i64, default: i64) -> ApiResult<i64> {
    let Some(raw) = m.get(key) else { return Ok(default) };
    check_int(js_number(raw), min, max, key).map_err(invalid)
}

fn parse_search(m: &HashMap<String, String>) -> ApiResult<SearchQuery> {
    Ok(SearchQuery {
        q: text_param(m, "q", 100)?.unwrap_or_default(),
        stores: stores_param(m),
        favorites: flag_param(m, "favorites")?,
        offers: flag_param(m, "offers")?,
        diet: diet_param(m)?,
        cat1: text_param(m, "cat1", 120)?,
        cat2: text_param(m, "cat2", 120)?,
        limit: int_param(m, "limit", 1, 60, 30)?,
        offset: int_param(m, "offset", 0, 10_000, 0)?,
    })
}

fn diet_sql(diet: Option<Diet>) -> &'static str {
    match diet {
        Some(Diet::Vegan) => " and not p.not_vegan",
        Some(Diet::Vegetarian) => " and not p.not_vegetarian",
        None => "",
    }
}

/// Escape LIKE wildcards in user input.
fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct StoreRow {
    id: String,
    name: String,
    product_count: i32,
}

pub async fn stores(State(s): State<AppState>, user: MaybeUser) -> ApiResult<Json<Vec<StoreRow>>> {
    user.require()?;
    let rows = sqlx::query_as::<_, StoreRow>(
        "select s.id, s.name, count(p.id)::int as product_count
         from stores s left join products p on p.store_id = s.id and p.available
         group by s.id, s.name
         order by s.name",
    )
    .fetch_all(&s.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Serialize)]
struct Sub {
    name: String,
    count: i64,
}

#[derive(Serialize)]
struct CategoryNode {
    name: String,
    count: i64,
    subs: Vec<Sub>,
}

/// The shared category tree with product counts, for the chosen stores (all when empty).
pub async fn categories(State(s): State<AppState>, user: MaybeUser, RawQuery(raw): RawQuery) -> ApiResult<Response> {
    user.require()?;
    let m = query_map(raw.as_deref());
    let stores = stores_param(&m);
    let diet = diet_param(&m)?;
    let mut qb = QueryBuilder::<Postgres>::new(
        "select cat1, cat2, count(*)::int from products p where p.available and p.cat1 is not null",
    );
    if !stores.is_empty() {
        qb.push(" and p.store_id = any(").push_bind(stores).push(")");
    }
    qb.push(diet_sql(diet));
    qb.push(" group by cat1, cat2");
    let rows: Vec<(String, Option<String>, i32)> = qb.build_query_as().fetch_all(&s.db).await?;

    let mut tree: Vec<CategoryNode> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for (cat1, cat2, n) in rows {
        let i = *index.entry(cat1.clone()).or_insert_with(|| {
            tree.push(CategoryNode { name: cat1, count: 0, subs: vec![] });
            tree.len() - 1
        });
        let node = &mut tree[i];
        node.count += n as i64;
        if let Some(cat2) = cat2.filter(|c| !c.is_empty()) {
            node.subs.push(Sub { name: cat2, count: n as i64 });
        }
    }
    tree.sort_by(|a, b| es_cmp(&a.name, &b.name));
    for node in &mut tree {
        node.subs.sort_by(|a, b| es_cmp(&a.name, &b.name));
    }
    Ok(Json(tree).into_response())
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ProductHit {
    id: Uuid,
    store_id: String,
    store_name: String,
    name: String,
    packaging: Option<String>,
    thumbnail: Option<String>,
    price: Option<String>,
    regular_price: Option<String>,
    reference_price: Option<String>,
    reference_format: Option<String>,
    category: String,
    is_favorite: bool,
}

/// Accent- and case-insensitive search (every word must appear in the name, trigram-indexed).
/// Ordering: alphabetical (accent-insensitive), names starting with a number last, with the
/// user's (matching) favorites first. Offers are ordered by store, then biggest discount.
/// Fetches limit+1 rows to tell the client whether there is another page.
pub async fn search(State(s): State<AppState>, user: MaybeUser, RawQuery(raw): RawQuery) -> ApiResult<Response> {
    let uid = user.require()?;
    let p = parse_search(&query_map(raw.as_deref()))?;
    let words: Vec<&str> = p.q.split_whitespace().take(6).collect();

    let mut qb = QueryBuilder::<Postgres>::new(
        "with m as (
           select p.id, p.store_id, s.name as store_name, p.name, p.packaging, p.thumbnail, p.price,
                  p.regular_price, p.reference_price, p.reference_format,
                  coalesce((p.regular_price - p.price) / nullif(p.regular_price, 0), 0) as discount,
                  f_unaccent(lower(p.name)) collate \"C\" as sort_name,
                  (p.name ~ '^[^[:alpha:]]') as starts_with_digit,
                  coalesce(p.category_path[2], p.category_path[1], 'Otros') as category,
                  (f.product_id is not null) as is_fav,
                  ",
    );
    if let Some(first) = words.first() {
        qb.push("((f_unaccent(lower(p.name)) like f_unaccent(lower(")
            .push_bind(format!("{}%", escape_like(first)))
            .push(")))::int + similarity(f_unaccent(lower(p.name)), f_unaccent(lower(")
            .push_bind(p.q.clone())
            .push("))))");
    } else {
        qb.push("0");
    }
    qb.push(
        " as score
           from products p
           join stores s on s.id = p.store_id
           left join favorites f on f.product_id = p.id and f.user_id = ",
    )
    .push_bind(uid)
    .push(" where p.available");
    for w in &words {
        qb.push(" and f_unaccent(lower(p.name)) like f_unaccent(lower(").push_bind(format!("%{}%", escape_like(w))).push("))");
    }
    if !p.stores.is_empty() {
        qb.push(" and p.store_id = any(").push_bind(p.stores.clone()).push(")");
    }
    if p.favorites {
        qb.push(" and f.product_id is not null");
    }
    if p.offers {
        qb.push(" and p.regular_price > p.price");
    }
    if let Some(c) = p.cat1.as_ref().filter(|c| !c.is_empty()) {
        qb.push(" and p.cat1 = ").push_bind(c.clone());
    }
    if let Some(c) = p.cat2.as_ref().filter(|c| !c.is_empty()) {
        qb.push(" and p.cat2 = ").push_bind(c.clone());
    }
    qb.push(diet_sql(p.diet));
    qb.push(
        ")
         select id, store_id, store_name, name, packaging, thumbnail, price::text as price,
                (case when regular_price > price then regular_price end)::text as regular_price,
                reference_price::text as reference_price, reference_format, category, is_fav as is_favorite
         from m order by ",
    );
    if p.offers {
        qb.push(if words.is_empty() { "store_name, discount desc, name, id" } else { "store_name, score desc, discount desc, name, id" });
    } else {
        qb.push("is_fav desc, starts_with_digit, sort_name, id"); // favorites first, then A→Z
    }
    qb.push(" limit ").push_bind(p.limit + 1).push(" offset ").push_bind(p.offset);

    let mut items: Vec<ProductHit> = qb.build_query_as().fetch_all(&s.db).await?;
    let has_more = items.len() as i64 > p.limit;
    items.truncate(p.limit as usize);
    let next = if has_more { Some(p.offset + p.limit) } else { None };
    Ok(Json(json!({ "items": items, "nextOffset": next })).into_response())
}

pub async fn favorite_ids(State(s): State<AppState>, user: MaybeUser) -> ApiResult<Json<Vec<Uuid>>> {
    let uid = user.require()?;
    let ids = sqlx::query_scalar("select product_id from favorites where user_id = $1 order by created_at, product_id")
        .bind(uid)
        .fetch_all(&s.db)
        .await?;
    Ok(Json(ids))
}

pub async fn add_favorite(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(product_id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let product_id = path_uuid("productId", &product_id)?;
    let exists: bool = sqlx::query_scalar("select exists(select 1 from products where id = $1)")
        .bind(product_id)
        .fetch_one(&s.db)
        .await?;
    if !exists {
        return Err(ApiError::new(404, "product_not_found"));
    }
    sqlx::query("insert into favorites (user_id, product_id) values ($1, $2) on conflict do nothing")
        .bind(uid)
        .bind(product_id)
        .execute(&s.db)
        .await?;
    Ok(no_content())
}

pub async fn remove_favorite(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(product_id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let product_id = path_uuid("productId", &product_id)?;
    sqlx::query("delete from favorites where user_id = $1 and product_id = $2")
        .bind(uid)
        .bind(product_id)
        .execute(&s.db)
        .await?;
    Ok(no_content())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn parses_search_parameters_like_zod() {
        let p = parse_search(&q(&[("q", "  leche "), ("stores", "mercadona, ,consum"), ("offers", "1")])).unwrap();
        assert_eq!(p.q, "leche");
        assert_eq!(p.stores, vec!["mercadona", "consum"]);
        assert!(p.offers && !p.favorites);
        assert_eq!((p.limit, p.offset), (30, 0));
        assert!(parse_search(&q(&[("limit", "61")])).is_err());
        assert!(parse_search(&q(&[("limit", "")])).is_err());
        assert!(parse_search(&q(&[("offset", "1.5")])).is_err());
        assert!(parse_search(&q(&[("favorites", "yes")])).is_err());
        assert!(parse_search(&q(&[("diet", "keto")])).is_err());
        assert_eq!(parse_search(&q(&[("limit", " 60 ")])).unwrap().limit, 60);
    }

    #[test]
    fn escapes_like_wildcards() {
        assert_eq!(escape_like(r"50%_a\b"), r"50\%\_a\\b");
    }
}
