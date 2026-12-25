use std::collections::HashMap;

use axum::extract::{Path, RawQuery, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use serde_json::json;
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::auth::MaybeUser;
use crate::collate::es_cmp;
use crate::error::{ApiError, ApiResult};
use crate::http::{no_content, query_map, AppState, JsonBody};
use crate::numfmt::js_number;
use crate::search::{self, Term};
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

const NAME: &str = "f_unaccent(lower(p.name))";
const STARTS_WITH_DIGIT: &str = "(p.name ~ '^[^[:alpha:]]')";
/// Trigram similarity from which a long word that is nowhere in the catalog is taken for a name's.
const SIMILAR_ENOUGH: f32 = 0.5;
const MIN_SIMILARITY_LENGTH: usize = 7;

struct Word {
    term: Term,
    /// False when no product at all matches the word as written: it is then taken for a typo.
    known: bool,
}

async fn look_up(db: &PgPool, q: &str) -> Result<Vec<Word>, sqlx::Error> {
    let mut words = Vec::new();
    for term in search::terms(q) {
        let known = sqlx::query_scalar("select exists(select 1 from products p where p.available and f_unaccent(lower(p.name)) ~ $1)")
            .bind(&term.exact)
            .fetch_one(db)
            .await?;
        words.push(Word { term, known });
    }
    Ok(words)
}

/// How far a product is from what was typed, lower first. For the first word: 0 the name starts
/// with it, 1 it is a whole word later, 2 the name starts with a longer word, 3 a longer word
/// later. Typo matches come after all of those.
fn push_relevance(qb: &mut QueryBuilder<Postgres>, words: &[Word]) {
    qb.push("0");
    for (i, Word { term, known }) in words.iter().enumerate() {
        if !known {
            match term.typo_start.as_ref().filter(|_| i == 0) {
                Some(start) => qb.push(format!(" + case when {NAME} ~ ")).push_bind(start.clone()).push(" then 10 else 11 end"),
                None => qb.push(" + 11"),
            };
            continue;
        }
        qb.push(" + case");
        if i == 0 {
            qb.push(format!(" when {NAME} ~ ")).push_bind(term.whole_start.clone()).push(" then 0");
        }
        qb.push(format!(" when {NAME} ~ ")).push_bind(term.whole.clone()).push(" then 1");
        if i == 0 {
            qb.push(format!(" when {NAME} ~ ")).push_bind(term.prefix_start.clone()).push(" then 2");
        }
        qb.push(" else 3 end");
    }
}

fn push_match(qb: &mut QueryBuilder<Postgres>, Word { term, known }: &Word) {
    let Some(typo) = term.typo.as_ref().filter(|_| !known) else {
        qb.push(format!(" and {NAME} ~ ")).push_bind(term.exact.clone());
        return;
    };
    qb.push(format!(" and ({NAME} ~ ")).push_bind(typo.clone());
    if term.word.chars().count() >= MIN_SIMILARITY_LENGTH {
        qb.push(" or word_similarity(").push_bind(term.word.clone()).push(format!(", {NAME}) >= ")).push_bind(SIMILAR_ENOUGH);
    }
    qb.push(")");
}

fn push_filters(qb: &mut QueryBuilder<Postgres>, p: &SearchQuery) {
    if !p.stores.is_empty() {
        qb.push(" and p.store_id = any(").push_bind(p.stores.clone()).push(")");
    }
    if let Some(c) = p.cat1.as_ref().filter(|c| !c.is_empty()) {
        qb.push(" and p.cat1 = ").push_bind(c.clone());
    }
    if let Some(c) = p.cat2.as_ref().filter(|c| !c.is_empty()) {
        qb.push(" and p.cat2 = ").push_bind(c.clone());
    }
    qb.push(diet_sql(p.diet));
}

/// The catalogue A→Z, favorites first. Favorites and the rest are read apart, each in the order of
/// `products_browse_idx`, so a page reads a few dozen products instead of sorting the catalogue.
fn browse_query(p: &SearchQuery, uid: Uuid) -> QueryBuilder<'static, Postgres> {
    let mut qb = QueryBuilder::<Postgres>::new("with page as (select * from (");
    for is_fav in [true, false] {
        let (union, exists) = if is_fav { ("", "exists") } else { (" union all ", "not exists") };
        qb.push(format!(
            "{union}(select p.id, {is_fav} as is_fav, {STARTS_WITH_DIGIT} as starts_with_digit, {NAME} collate \"C\" as sort_name
              from products p
              where p.available and {exists} (select 1 from favorites f where f.product_id = p.id and f.user_id = "
        ))
        .push_bind(uid)
        .push(")");
        push_filters(&mut qb, p);
        qb.push(" order by starts_with_digit, sort_name, id limit ").push_bind(p.offset + p.limit + 1).push(")");
    }
    qb.push(") m order by is_fav desc, starts_with_digit, sort_name, id limit ")
        .push_bind(p.limit + 1)
        .push(" offset ")
        .push_bind(p.offset)
        .push(
            ")
             select p.id, p.store_id, s.name as store_name, p.name, p.packaging, p.thumbnail, p.price::text as price,
                    (case when p.regular_price > p.price then p.regular_price end)::text as regular_price,
                    p.reference_price::text as reference_price, p.reference_format,
                    coalesce(p.category_path[2], p.category_path[1], 'Otros') as category, page.is_fav as is_favorite
             from page
             join products p on p.id = page.id
             join stores s on s.id = p.store_id
             order by page.is_fav desc, page.starts_with_digit, page.sort_name, page.id",
        );
    qb
}

fn search_query(p: &SearchQuery, words: &[Word], uid: Uuid) -> QueryBuilder<'static, Postgres> {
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
    push_relevance(&mut qb, words);
    qb.push(
        " as relevance
           from products p
           join stores s on s.id = p.store_id
           left join favorites f on f.product_id = p.id and f.user_id = ",
    )
    .push_bind(uid)
    .push(" where p.available");
    for w in words {
        push_match(&mut qb, w);
    }
    if p.favorites {
        qb.push(" and f.product_id is not null");
    }
    if p.offers {
        qb.push(" and p.regular_price > p.price");
    }
    push_filters(&mut qb, p);
    qb.push(
        ")
         select id, store_id, store_name, name, packaging, thumbnail, price::text as price,
                (case when regular_price > price then regular_price end)::text as regular_price,
                reference_price::text as reference_price, reference_format, category, is_fav as is_favorite
         from m order by ",
    );
    if p.offers {
        qb.push("store_name, relevance, discount desc, name, id");
    } else {
        qb.push("is_fav desc, relevance, starts_with_digit, sort_name, id");
    }
    qb.push(" limit ").push_bind(p.limit + 1).push(" offset ").push_bind(p.offset);
    qb
}

/// Accent- and case-insensitive search: every word must start a word of the name, allowing Spanish
/// plurals, the synonyms in `search/synonyms.txt` and, for words found nowhere, a typo.
/// With search text, results are ordered by relevance (see `push_relevance`); without it,
/// alphabetically (names starting with a number last). The user's matching favorites come first.
/// Offers are ordered by store, then relevance, then biggest discount.
/// Fetches limit+1 rows to tell the client whether there is another page.
pub async fn search(State(s): State<AppState>, user: MaybeUser, RawQuery(raw): RawQuery) -> ApiResult<Response> {
    let uid = user.require()?;
    let p = parse_search(&query_map(raw.as_deref()))?;
    let words = look_up(&s.db, &p.q).await?;

    // Without search text every relevance is 0, which leaves A→Z.
    let browsing = words.is_empty() && !p.offers && !p.favorites;
    let mut qb = if browsing { browse_query(&p, uid) } else { search_query(&p, &words, uid) };
    // A cached plan is made for an average user and an unknown page: far slower on the others.
    let query = qb.build_query_as().persistent(!browsing);

    let mut items: Vec<ProductHit> = query.fetch_all(&s.db).await?;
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
    tracing::debug!(user_id = %uid, product_id = %product_id, "favorite added");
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
    tracing::debug!(user_id = %uid, product_id = %product_id, "favorite removed");
    Ok(no_content())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    /// Postgres ignores the index as soon as the expressions differ.
    #[test]
    fn browse_order_is_the_one_indexed() {
        let index = include_str!("../../migrations/0014_product_browse_index.sql");
        let columns = format!("({STARTS_WITH_DIGIT}, ({NAME} COLLATE \"C\"), id) WHERE available").replace("p.name", "name");
        assert!(index.contains(&columns), "{columns}");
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
}
