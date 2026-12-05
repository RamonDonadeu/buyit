//! Generic ingredients turned into catalog products for one household: what to suggest, what the
//! household chose before ("remember this product", "add it as text", "we always have it") and
//! adding the reviewed result to a list.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::households::{is_member, preferred_store};
use super::recipes::{TO_TASTE, UNITS};
use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{no_content, AppState, JsonBody};
use crate::matching::packages::{packages, packs_used};
use crate::matching::{ingredient_key, products_by_id, Catalog, Match, Product, Query};
use crate::validate::{Fields, Str};

/// The ingredients of a week of full menus stay below this.
const MAX_INGREDIENTS: usize = 1000;
const ALTERNATIVES: usize = 8;

#[derive(Debug)]
pub struct Wanted {
    pub name: String,
    pub quantity: Option<f64>,
    pub unit: String,
    /// A product the user is looking at, to be priced for this amount.
    pub product_id: Option<Uuid>,
    /// Where it comes from (a recipe name), shown in the review.
    pub source: Option<String>,
}

/// One line of the answer: an ingredient, possibly the sum of several of the request.
#[derive(Debug)]
pub struct Line {
    pub wanted: Wanted,
    /// Positions in the request of the ingredients it stands for.
    pub inputs: Vec<usize>,
    pub sources: Vec<String>,
}

impl Line {
    pub fn new(index: usize, mut wanted: Wanted) -> Self {
        let sources = wanted.source.take().into_iter().collect();
        Line { wanted, inputs: vec![index], sources }
    }

    fn absorb(&mut self, other: Line) {
        self.wanted.product_id = self.wanted.product_id.or(other.wanted.product_id);
        self.inputs.extend(other.inputs);
        for source in other.sources {
            if !self.sources.contains(&source) {
                self.sources.push(source);
            }
        }
    }
}

/// The unit quantities are added up in, and the factor to it. None: there is nothing to add.
fn measure(wanted: &Wanted) -> Option<(&str, f64)> {
    wanted.quantity?;
    match wanted.unit.as_str() {
        "kg" => Some(("g", 1000.0)),
        "l" => Some(("ml", 1000.0)),
        TO_TASTE => None,
        unit => Some((unit, 1.0)),
    }
}

/// One line per ingredient and kind of unit: grams add up with kilos but not with pieces. Entries
/// without a quantity join a line of the same ingredient, if there is one.
pub fn merge(wanted: Vec<Wanted>) -> Vec<Line> {
    let mut lines: Vec<(String, Option<String>, Line)> = Vec::new();
    let mut loose: Vec<(String, Line)> = Vec::new();
    for (index, mut item) in wanted.into_iter().enumerate() {
        let key = ingredient_key(&item.name);
        let Some((unit, factor)) = measure(&item).map(|(u, f)| (u.to_string(), f)) else {
            item.quantity = None;
            loose.push((key, Line::new(index, item)));
            continue;
        };
        item.quantity = item.quantity.map(|q| q * factor);
        item.unit.clone_from(&unit);
        let line = Line::new(index, item);
        match lines.iter_mut().find(|(k, u, _)| *k == key && u.as_deref() == Some(&unit)) {
            Some((_, _, into)) => {
                into.wanted.quantity = into.wanted.quantity.zip(line.wanted.quantity).map(|(a, b)| a + b);
                into.absorb(line);
            }
            None => lines.push((key, Some(unit), line)),
        }
    }
    for (key, line) in loose {
        match lines.iter_mut().find(|(k, _, _)| *k == key) {
            Some((_, _, into)) => into.absorb(line),
            None => lines.push((key, None, line)),
        }
    }
    let mut merged: Vec<Line> = lines.into_iter().map(|(_, _, line)| line).collect();
    for line in &mut merged {
        line.inputs.sort_unstable();
        let wanted = &mut line.wanted;
        // Thousands read better in the larger unit.
        if let Some(q) = wanted.quantity.filter(|q| *q >= 1000.0)
            && let Some(larger) = match wanted.unit.as_str() {
                "g" => Some("kg"),
                "ml" => Some("l"),
                _ => None,
            }
        {
            (wanted.quantity, wanted.unit) = (Some(q / 1000.0), larger.to_string());
        }
        wanted.quantity = wanted.quantity.map(|q| (q * 1000.0).round() / 1000.0);
    }
    merged.sort_by_key(|line| line.inputs[0]);
    merged
}

/// A product as an option for one ingredient: how many packs of it the amount needs.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    id: Uuid,
    store_id: String,
    store_name: String,
    name: String,
    packaging: Option<String>,
    thumbnail: Option<String>,
    pub price: Option<String>,
    packages: u32,
    /// False when the amount cannot be compared with the pack and `packages` is just one.
    calculated: bool,
    /// The exact share of packs the amount takes up, for costs.
    #[serde(skip)]
    pub packs_used: Option<f64>,
}

impl Candidate {
    fn new(p: &Product, wanted: &Wanted) -> Self {
        let (packages, calculated) = packages(wanted.quantity, &wanted.unit, p);
        Candidate {
            id: p.id,
            store_id: p.store_id.clone(),
            store_name: p.store_name.clone(),
            name: p.name.clone(),
            packaging: p.packaging.clone(),
            thumbnail: p.thumbnail.clone(),
            price: p.price_text.clone(),
            packages,
            calculated,
            packs_used: packs_used(wanted.quantity, &wanted.unit, p),
        }
    }
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// The product asked for in the request.
    Picked,
    Remembered,
    Favorite,
    Search,
    /// The household adds this one as plain text.
    TextOnly,
    NotFound,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    name: String,
    /// The amount the packages were counted for.
    pub quantity: Option<f64>,
    pub unit: String,
    inputs: Vec<usize>,
    sources: Vec<String>,
    /// How the ingredient is remembered: equal for any case, accents or number.
    key: String,
    pub pantry: bool,
    pub source: Source,
    /// False when the suggestion deserves a second look.
    confident: bool,
    pub product: Option<Candidate>,
    alternatives: Vec<Candidate>,
}

#[derive(Default)]
struct Memory {
    pantry: HashSet<String>,
    text_only: HashSet<String>,
    /// Key to the product chosen while shopping at the preferred store.
    choices: HashMap<String, Uuid>,
    /// Products any member of the household marked as favorite.
    favorites: HashSet<Uuid>,
}

async fn memory(db: &PgPool, household: Uuid, store: &str, keys: &[String]) -> Result<Memory, sqlx::Error> {
    let prefs: Vec<(String, bool, bool)> = sqlx::query_as(
        "select ingredient_key, pantry, text_only from ingredient_prefs
         where household_id = $1 and ingredient_key = any($2)",
    )
    .bind(household)
    .bind(keys)
    .fetch_all(db)
    .await?;
    let choices: Vec<(String, Uuid)> = sqlx::query_as(
        "select ingredient_key, product_id from ingredient_choices
         where household_id = $1 and store_id = $2 and ingredient_key = any($3)",
    )
    .bind(household)
    .bind(store)
    .bind(keys)
    .fetch_all(db)
    .await?;
    let favorites: Vec<Uuid> = sqlx::query_scalar(
        "select f.product_id from favorites f
         join household_members hm on hm.user_id = f.user_id and hm.household_id = $1",
    )
    .bind(household)
    .fetch_all(db)
    .await?;
    let mut m = Memory { choices: choices.into_iter().collect(), favorites: favorites.into_iter().collect(), ..Memory::default() };
    for (key, pantry, text_only) in prefs {
        if pantry {
            m.pantry.insert(key.clone());
        }
        if text_only {
            m.text_only.insert(key);
        }
    }
    Ok(m)
}

/// The suggested product of each ingredient, best first from: what the request picked, what the
/// household chose before, a member's favorite and the ranking of the preferred store.
pub async fn suggest(db: &PgPool, household: Uuid, lines: Vec<Line>) -> ApiResult<(String, Vec<Suggestion>)> {
    let store = preferred_store(db, household).await?;
    let keys: Vec<String> = lines.iter().map(|l| ingredient_key(&l.wanted.name)).collect();
    let memory = memory(db, household, &store, &keys).await?;
    let ids: Vec<Uuid> = lines.iter().filter_map(|l| l.wanted.product_id).chain(memory.choices.values().copied()).collect();
    // Only the available ones come back: a remembered product that is gone is simply not there.
    let known: HashMap<Uuid, Product> = products_by_id(db, &ids).await?.into_iter().map(|p| (p.id, p)).collect();
    let catalog = Catalog::load(db, &store).await?;

    // Many recipes share ingredients: each is ranked once. Only counting in pieces changes the order.
    let mut rankings: HashMap<(String, bool), Vec<Match>> = HashMap::new();
    let suggestions = lines
        .into_iter()
        .zip(keys)
        .map(|(line, key)| {
            let wanted = &line.wanted;
            let ranked = rankings
                .entry((wanted.name.clone(), wanted.unit == "ud"))
                .or_insert_with(|| catalog.rank(Query::new(&wanted.name, &wanted.unit)));
            let picked = wanted.product_id.and_then(|id| known.get(&id));
            let remembered = memory.choices.get(&key).and_then(|id| known.get(id));
            let favorite = Catalog::favorite(ranked, &memory.favorites);
            let best = ranked.first().filter(|m| m.suggestible());
            let (source, product, confident) = if let Some(p) = picked {
                (Source::Picked, Some(p), true)
            } else if memory.text_only.contains(&key) {
                (Source::TextOnly, None, true)
            } else if let Some(p) = remembered {
                (Source::Remembered, Some(p), true)
            } else if let Some(m) = favorite {
                (Source::Favorite, Some(m.product), m.confident())
            } else if let Some(m) = best {
                (Source::Search, Some(m.product), m.confident())
            } else {
                (Source::NotFound, None, false)
            };
            let chosen = product.map(|p| p.id);
            let alternatives = ranked
                .iter()
                .map(|m: &Match| m.product)
                .filter(|p| Some(p.id) != chosen)
                .take(ALTERNATIVES)
                .map(|p| Candidate::new(p, wanted))
                .collect();
            let product = product.map(|p| Candidate::new(p, wanted));
            Suggestion {
                name: line.wanted.name,
                quantity: line.wanted.quantity,
                unit: line.wanted.unit,
                inputs: line.inputs,
                sources: line.sources,
                pantry: memory.pantry.contains(&key),
                key,
                source,
                confident,
                product,
                alternatives,
            }
        })
        .collect();
    Ok((store, suggestions))
}

fn array<'a>(body: &'a Option<Value>, key: &str) -> ApiResult<&'a [Value]> {
    let mut f = Fields::new(body);
    let items = f.opt_array(key, MAX_INGREDIENTS);
    if items.is_none() && !f.has_issues() {
        f.custom(&format!("{key} required"));
    }
    f.finish()?;
    Ok(items.unwrap_or_default())
}

fn wanted(body: &Option<Value>) -> ApiResult<Vec<Wanted>> {
    let items = array(body, "ingredients")?;
    let mut f = Fields::new(body);
    let parsed = items
        .iter()
        .enumerate()
        .filter_map(|(i, value)| {
            let value = Some(value.clone());
            let mut item = Fields::new(&value);
            let name = item.req_str("name", Str::trimmed(1, 80));
            let unit = item.req_str("unit", Str::new(1, 20)).and_then(|u| item.choice("unit", &u, &UNITS));
            // Summed over many meals, so well above what one recipe may hold.
            let quantity = item.opt_number("quantity", 0.001, 10_000_000.0);
            let product_id = item.opt_uuid("productId");
            let source = item.opt_str("source", Str::trimmed(1, 120));
            f.absorb("ingredients", i, item);
            Some(Wanted { name: name?, unit: unit?.to_string(), quantity, product_id, source })
        })
        .collect();
    f.finish()?;
    Ok(parsed)
}

pub async fn match_all(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = crate::validate::path_uuid("id", &id)?;
    if !is_member(&s.db, uid, household).await? {
        return Err(ApiError::not_found());
    }
    let wanted = wanted(&body)?;
    let mut f = Fields::new(&body);
    let merged = f.opt_bool("merge").unwrap_or(false);
    f.finish()?;
    let lines = if merged { merge(wanted) } else { wanted.into_iter().enumerate().map(|(i, w)| Line::new(i, w)).collect() };
    let started = Instant::now();
    let (store, items) = suggest(&s.db, household, lines).await?;
    tracing::debug!(
        ingredients = items.len(),
        not_found = items.iter().filter(|i| i.source == Source::NotFound).count(),
        duration_ms = started.elapsed().as_millis() as u64,
        "ingredients matched"
    );
    Ok(Json(json!({ "storeId": store, "items": items })).into_response())
}

/// What the user decided about an ingredient. Absent parts are left as they were.
#[derive(Debug, Default)]
pub struct Choice {
    pub name: String,
    pub product_id: Option<Uuid>,
    pub text_only: Option<bool>,
    pub pantry: Option<bool>,
}

pub fn choice(f: &mut Fields, index: usize, key: &str, value: &Value) -> Option<Choice> {
    let value = Some(value.clone());
    let mut item = Fields::new(&value);
    let name = item.req_str("name", Str::trimmed(1, 80));
    let product_id = item.opt_uuid("productId");
    let text_only = item.opt_bool("textOnly");
    let pantry = item.opt_bool("pantry");
    if product_id.is_some() && text_only == Some(true) {
        item.custom("productId and textOnly exclude each other");
    }
    f.absorb(key, index, item);
    Some(Choice { name: name?, product_id, text_only, pantry })
}

/// Records the household's decisions. Choosing a product (remembered for the preferred store)
/// lifts "as text", and the other way round.
pub async fn remember(tx: &mut PgConnection, household: Uuid, store: &str, choices: &[Choice]) -> ApiResult<()> {
    for c in choices {
        let key = ingredient_key(&c.name);
        if let Some(product) = c.product_id {
            let saved = sqlx::query(
                "insert into ingredient_choices (household_id, ingredient_key, store_id, product_id)
                 select $1, $2, $3, p.id from products p where p.id = $4
                 on conflict (household_id, ingredient_key, store_id) do update set product_id = excluded.product_id",
            )
            .bind(household)
            .bind(&key)
            .bind(store)
            .bind(product)
            .execute(&mut *tx)
            .await?;
            if saved.rows_affected() == 0 {
                return Err(ApiError::new(404, "product_not_found"));
            }
        }
        let text_only = c.text_only.or(c.product_id.map(|_| false));
        if text_only.is_none() && c.pantry.is_none() {
            continue;
        }
        sqlx::query(
            "insert into ingredient_prefs (household_id, ingredient_key, pantry, text_only)
             values ($1, $2, coalesce($3, false), coalesce($4, false))
             on conflict (household_id, ingredient_key) do update
             set pantry = coalesce($3, ingredient_prefs.pantry), text_only = coalesce($4, ingredient_prefs.text_only)",
        )
        .bind(household)
        .bind(&key)
        .bind(c.pantry)
        .bind(text_only)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

pub async fn save_choices(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = crate::validate::path_uuid("id", &id)?;
    if !is_member(&s.db, uid, household).await? {
        return Err(ApiError::not_found());
    }
    let items = array(&body, "choices")?;
    let mut f = Fields::new(&body);
    let choices: Vec<Choice> = items.iter().enumerate().filter_map(|(i, v)| choice(&mut f, i, "choices", v)).collect();
    f.finish()?;
    let store = preferred_store(&s.db, household).await?;
    let mut tx = s.db.begin().await?;
    remember(&mut tx, household, &store, &choices).await?;
    tx.commit().await?;
    tracing::info!(choices = choices.len(), "ingredient choices saved");
    Ok(no_content())
}

/// A reviewed line to add to the list: a product, or just a name.
struct Addition {
    product_id: Option<Uuid>,
    name: Option<String>,
    quantity: i32,
}

fn addition(f: &mut Fields, index: usize, value: &Value) -> Option<Addition> {
    let value = Some(value.clone());
    let mut item = Fields::new(&value);
    let product_id = item.opt_uuid("productId");
    let name = item.opt_str("name", Str::trimmed(1, 200));
    let quantity = item.opt_int("quantity", 1, 999).unwrap_or(1) as i32;
    if !item.has_issues() && product_id.is_none() && name.is_none() {
        item.custom("productId or name required");
    }
    f.absorb("items", index, item);
    Some(Addition { product_id, name, quantity })
}

/// Adds a product on top of what is pending of it. One already bought comes back with just the
/// new quantity.
async fn add(tx: &mut PgConnection, list: Uuid, user: Uuid, item: &Addition) -> ApiResult<()> {
    let name = match item.product_id {
        None => item.name.clone().unwrap_or_default(),
        Some(product) => {
            let merged = sqlx::query(
                "update list_items
                 set quantity = case when checked then $3 else least(999, quantity + $3) end, checked = false
                 where id = (select id from list_items where list_id = $1 and product_id = $2 order by checked limit 1)",
            )
            .bind(list)
            .bind(product)
            .bind(item.quantity)
            .execute(&mut *tx)
            .await?;
            if merged.rows_affected() > 0 {
                return Ok(());
            }
            sqlx::query_scalar::<_, String>("select name from products where id = $1")
                .bind(product)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| ApiError::new(404, "product_not_found"))?
        }
    };
    sqlx::query("insert into list_items (list_id, product_id, name, quantity, added_by) values ($1, $2, $3, $4, $5)")
        .bind(list)
        .bind(item.product_id)
        .bind(name)
        .bind(item.quantity)
        .bind(user)
        .execute(tx)
        .await?;
    Ok(())
}

/// Adds the reviewed ingredients to a list of the household and remembers the decisions, all or
/// nothing. A repeated `batchId` changes nothing.
pub async fn send(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = crate::validate::path_uuid("id", &id)?;
    if !is_member(&s.db, uid, household).await? {
        return Err(ApiError::not_found());
    }
    let items = array(&body, "items")?;
    let mut f = Fields::new(&body);
    let list = f.req_uuid("listId");
    let batch = f.req_uuid("batchId");
    let additions: Vec<Addition> = items.iter().enumerate().filter_map(|(i, v)| addition(&mut f, i, v)).collect();
    let choices: Vec<Choice> = f
        .opt_array("choices", MAX_INGREDIENTS)
        .unwrap_or_default()
        .iter()
        .enumerate()
        .filter_map(|(i, v)| choice(&mut f, i, "choices", v))
        .collect();
    f.finish()?;
    let (list, batch) = (list.unwrap(), batch.unwrap());
    let store = preferred_store(&s.db, household).await?;

    let mut tx = s.db.begin().await?;
    // The row lock makes concurrent batches on one list take turns.
    let found: Option<Uuid> = sqlx::query_scalar("select id from lists where id = $1 and household_id = $2 for update")
        .bind(list)
        .bind(household)
        .fetch_optional(&mut *tx)
        .await?;
    found.ok_or_else(ApiError::not_found)?;
    let new = sqlx::query("insert into list_batches (id, list_id) values ($1, $2) on conflict (id) do nothing")
        .bind(batch)
        .bind(list)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        > 0;
    if new {
        for item in &additions {
            add(&mut tx, list, uid, item).await?;
        }
        remember(&mut tx, household, &store, &choices).await?;
        tx.commit().await?;
        tracing::info!(list_id = %list, items = additions.len(), choices = choices.len(), "ingredients added to list");
    } else {
        tracing::warn!(list_id = %list, "ingredient batch already applied");
    }
    Ok((StatusCode::OK, Json(json!({ "added": additions.len() }))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wanted(name: &str, quantity: Option<f64>, unit: &str, source: &str) -> Wanted {
        Wanted { name: name.into(), quantity, unit: unit.into(), product_id: None, source: Some(source.into()) }
    }

    fn shown(lines: &[Line]) -> Vec<(&str, Option<f64>, &str, Vec<usize>)> {
        lines.iter().map(|l| (l.wanted.name.as_str(), l.wanted.quantity, l.wanted.unit.as_str(), l.inputs.clone())).collect()
    }

    #[test]
    fn adds_up_the_same_ingredient_in_compatible_units() {
        let merged = merge(vec![
            wanted("arroz", Some(300.0), "g", "Paella"),
            wanted("Cebollas", Some(1.0), "ud", "Paella"),
            wanted("Arroz", Some(0.9), "kg", "Risotto"),
            wanted("cebolla", Some(200.0), "g", "Sopa"),
            wanted("leche", Some(200.0), "ml", "Flan"),
            wanted("leche", Some(300.0), "ml", "Flan"),
        ]);
        assert_eq!(
            shown(&merged),
            [
                ("arroz", Some(1.2), "kg", vec![0, 2]),
                ("Cebollas", Some(1.0), "ud", vec![1]),
                ("cebolla", Some(200.0), "g", vec![3]),
                ("leche", Some(500.0), "ml", vec![4, 5]),
            ]
        );
        assert_eq!(merged[0].sources, ["Paella", "Risotto"]);
        assert_eq!(merged[3].sources, ["Flan"]);
    }

    #[test]
    fn entries_without_a_quantity_join_the_measured_ones() {
        let merged = merge(vec![
            wanted("sal", None, "al gusto", "A"),
            wanted("perejil", None, "ud", "A"),
            wanted("Sal", Some(5.0), "g", "B"),
            wanted("perejil", Some(3.0), "al gusto", "B"),
        ]);
        assert_eq!(shown(&merged), [("Sal", Some(5.0), "g", vec![0, 2]), ("perejil", None, "ud", vec![1, 3])]);
    }
}
