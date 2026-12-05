//! Generic ingredients turned into catalog products for one household: what to suggest, and what
//! the household chose before ("remember this product", "add it as text", "we always have it").

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::households::{is_member, preferred_store};
use super::recipes::UNITS;
use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{no_content, AppState, JsonBody};
use crate::matching::packages::packages;
use crate::matching::{ingredient_key, products_by_id, Catalog, Match, Product, Query};
use crate::validate::{Fields, Str};

/// A week of full menus stays well below this.
const MAX_INGREDIENTS: usize = 300;
const ALTERNATIVES: usize = 8;

#[derive(Debug)]
pub struct Wanted {
    pub name: String,
    pub quantity: Option<f64>,
    pub unit: String,
    /// A product the user is looking at, to be priced for this amount.
    pub product_id: Option<Uuid>,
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
    price: Option<String>,
    packages: u32,
    /// False when the amount cannot be compared with the pack and `packages` is just one.
    calculated: bool,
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
    /// How the ingredient is remembered: equal for any case, accents or number.
    key: String,
    pantry: bool,
    source: Source,
    /// False when the suggestion deserves a second look.
    confident: bool,
    product: Option<Candidate>,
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
pub async fn suggest(db: &PgPool, household: Uuid, wanted: &[Wanted]) -> ApiResult<(String, Vec<Suggestion>)> {
    let store = preferred_store(db, household).await?;
    let keys: Vec<String> = wanted.iter().map(|w| ingredient_key(&w.name)).collect();
    let memory = memory(db, household, &store, &keys).await?;
    let ids: Vec<Uuid> = wanted.iter().filter_map(|w| w.product_id).chain(memory.choices.values().copied()).collect();
    // Only the available ones come back: a remembered product that is gone is simply not there.
    let known: HashMap<Uuid, Product> = products_by_id(db, &ids).await?.into_iter().map(|p| (p.id, p)).collect();
    let catalog = Catalog::load(db, &store).await?;

    let suggestions = wanted
        .iter()
        .zip(keys)
        .map(|(wanted, key)| {
            let ranked = catalog.rank(Query::new(&wanted.name, &wanted.unit));
            let picked = wanted.product_id.and_then(|id| known.get(&id));
            let remembered = memory.choices.get(&key).and_then(|id| known.get(id));
            let favorite = Catalog::favorite(&ranked, &memory.favorites);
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
            Suggestion {
                name: wanted.name.clone(),
                pantry: memory.pantry.contains(&key),
                key,
                source,
                confident,
                product: product.map(|p| Candidate::new(p, wanted)),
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
            f.absorb("ingredients", i, item);
            Some(Wanted { name: name?, unit: unit?.to_string(), quantity, product_id })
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
    let started = Instant::now();
    let (store, items) = suggest(&s.db, household, &wanted).await?;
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
