use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{Path, RawQuery, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use serde_json::Value;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::households::is_member;
use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{no_content, query_map, AppState, JsonBody};
use crate::photos::{clean_jpeg, MAX_BYTES};
use crate::validate::{invalid, issue, js_len, js_trim, path_uuid, Fields, Str};

pub const UNITS: [&str; 9] = ["g", "kg", "ml", "l", "ud", "cucharada", "cucharadita", "pizca", "al gusto"];
/// The unit of an ingredient that never carries a quantity.
pub const TO_TASTE: &str = "al gusto";
pub const TAGS: [&str; 7] = ["Desayuno", "Comida", "Cena", "Postre", "Vegetariana", "Vegana", "Rápida"];

const MAX_INGREDIENTS: usize = 100;
const MAX_SERVINGS: i64 = 50;

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: Uuid,
    name: String,
    servings: i32,
    prep_minutes: Option<i32>,
    tags: Vec<String>,
    photo: Option<String>,
    ingredient_count: i32,
}

#[derive(Serialize, sqlx::FromRow)]
struct Ingredient {
    name: String,
    quantity: Option<f64>,
    unit: String,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct RecipeRow {
    id: Uuid,
    household_id: Uuid,
    name: String,
    servings: i32,
    steps: String,
    prep_minutes: Option<i32>,
    tags: Vec<String>,
    /// File name, served by GET /photos/{name}.
    photo: Option<String>,
    /// How many menu entries show it.
    menu_uses: i32,
}

#[derive(Serialize)]
struct Recipe {
    #[serde(flatten)]
    row: RecipeRow,
    ingredients: Vec<Ingredient>,
}

struct Input {
    name: String,
    servings: Option<i32>,
    steps: String,
    prep_minutes: Option<i32>,
    tags: Vec<String>,
    ingredients: Vec<Ingredient>,
}

fn ingredient(f: &mut Fields, index: usize, value: &Value) -> Option<Ingredient> {
    let value = Some(value.clone());
    let mut item = Fields::new(&value);
    let name = item.req_str("name", Str::trimmed(1, 80));
    let unit = item.req_str("unit", Str::new(1, 20)).and_then(|u| item.choice("unit", &u, &UNITS));
    let quantity = item.opt_number("quantity", 0.001, 100_000.0);
    f.absorb("ingredients", index, item);
    let unit = unit?;
    Some(Ingredient { name: name?, quantity: quantity.filter(|_| unit != TO_TASTE), unit: unit.to_string() })
}

fn input(body: &Option<Value>, servings_required: bool) -> ApiResult<Input> {
    let mut f = Fields::new(body);
    let name = f.req_str("name", Str::trimmed(1, 120));
    let servings = f.opt_int("servings", 1, MAX_SERVINGS);
    if servings_required && servings.is_none() && !f.has_issues() {
        f.custom("servings required");
    }
    let steps = f.opt_str("steps", Str::trimmed(0, 10_000)).unwrap_or_default();
    let prep_minutes = f.opt_int("prepMinutes", 1, 1440);

    let mut tags: Vec<String> = Vec::new();
    for value in f.opt_array("tags", TAGS.len()).unwrap_or_default() {
        if let Some(tag) = f.choice("tags", value.as_str().unwrap_or_default(), &TAGS)
            && !tags.iter().any(|t| t == tag)
        {
            tags.push(tag.to_string());
        }
    }
    let ingredients: Vec<Ingredient> = f
        .opt_array("ingredients", MAX_INGREDIENTS)
        .unwrap_or_default()
        .iter()
        .enumerate()
        .filter_map(|(i, v)| ingredient(&mut f, i, v))
        .collect();
    f.finish()?;
    Ok(Input {
        name: name.unwrap(),
        servings: servings.map(|v| v as i32),
        steps,
        prep_minutes: prep_minutes.map(|v| v as i32),
        tags,
        ingredients,
    })
}

/// The household of the recipe, only if the user belongs to it.
pub async fn accessible_recipe(db: &PgPool, user_id: Uuid, recipe_id: Uuid) -> ApiResult<Uuid> {
    let household: Option<Uuid> = sqlx::query_scalar(
        "select r.household_id from recipes r
         join household_members hm on hm.household_id = r.household_id and hm.user_id = $1
         where r.id = $2",
    )
    .bind(user_id)
    .bind(recipe_id)
    .fetch_optional(db)
    .await?;
    household.ok_or_else(ApiError::not_found)
}

async fn load(db: &PgPool, id: Uuid) -> ApiResult<Recipe> {
    let row = sqlx::query_as::<_, RecipeRow>(
        "select id, household_id, name, servings, steps, prep_minutes, tags, photo,
                (select count(*)::int from menu_entries e where e.recipe_id = recipes.id) as menu_uses
         from recipes where id = $1",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let ingredients = sqlx::query_as::<_, Ingredient>(
        "select name, quantity::float8 as quantity, unit from recipe_ingredients where recipe_id = $1 order by position",
    )
    .bind(id)
    .fetch_all(db)
    .await?;
    Ok(Recipe { row, ingredients })
}

async fn insert_ingredients(tx: &mut PgConnection, recipe_id: Uuid, ingredients: &[Ingredient]) -> ApiResult<()> {
    sqlx::query(
        "insert into recipe_ingredients (recipe_id, position, name, quantity, unit)
         select $1, t.position, t.name, t.quantity::numeric(10, 3), t.unit
         from unnest($2::int[], $3::text[], $4::float8[], $5::text[]) as t(position, name, quantity, unit)",
    )
    .bind(recipe_id)
    .bind((0..ingredients.len() as i32).collect::<Vec<_>>())
    .bind(ingredients.iter().map(|i| i.name.clone()).collect::<Vec<_>>())
    .bind(ingredients.iter().map(|i| i.quantity).collect::<Vec<_>>())
    .bind(ingredients.iter().map(|i| i.unit.clone()).collect::<Vec<_>>())
    .execute(tx)
    .await?;
    Ok(())
}

/// The household's recipes by name, optionally filtered by a text in the name and by tags (all of
/// the given ones).
pub async fn list(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = path_uuid("id", &id)?;
    let params = query_map(raw.as_deref());
    let q = js_trim(params.get("q").map_or("", String::as_str)).to_string();
    if js_len(&q) > 100 {
        return Err(invalid(issue::too_big("string", 100, &["q"])));
    }
    let tags: Vec<String> = params
        .get("tags")
        .map(|v| v.split(',').filter(|t| !t.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    if !is_member(&s.db, uid, household).await? {
        return Err(ApiError::not_found());
    }
    let recipes = sqlx::query_as::<_, Summary>(
        "select r.id, r.name, r.servings, r.prep_minutes, r.tags, r.photo,
                (select count(*)::int from recipe_ingredients i where i.recipe_id = r.id) as ingredient_count
         from recipes r
         where r.household_id = $1 and r.tags @> $3
           and strpos(f_unaccent(lower(r.name)), f_unaccent(lower($2))) > 0
         order by f_unaccent(lower(r.name)), r.id",
    )
    .bind(household)
    .bind(q)
    .bind(tags)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(recipes).into_response())
}

pub async fn create(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = path_uuid("id", &id)?;
    let recipe = input(&body, false)?;
    if !is_member(&s.db, uid, household).await? {
        return Err(ApiError::not_found());
    }
    let mut tx = s.db.begin().await?;
    let recipe_id: Uuid = sqlx::query_scalar(
        "insert into recipes (household_id, name, servings, steps, prep_minutes, tags, created_by)
         select h.id, $2, coalesce($3, h.size), $4, $5, $6, $7 from households h where h.id = $1
         returning id",
    )
    .bind(household)
    .bind(&recipe.name)
    .bind(recipe.servings)
    .bind(&recipe.steps)
    .bind(recipe.prep_minutes)
    .bind(&recipe.tags)
    .bind(uid)
    .fetch_one(&mut *tx)
    .await?;
    insert_ingredients(&mut tx, recipe_id, &recipe.ingredients).await?;
    tx.commit().await?;
    tracing::info!(recipe_id = %recipe_id, ingredients = recipe.ingredients.len(), "recipe created");
    Ok((StatusCode::CREATED, Json(load(&s.db, recipe_id).await?)).into_response())
}

pub async fn detail(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    accessible_recipe(&s.db, uid, id).await?;
    Ok(Json(load(&s.db, id).await?).into_response())
}

/// Replaces the whole recipe, ingredients included.
pub async fn update(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    let recipe = input(&body, true)?;
    accessible_recipe(&s.db, uid, id).await?;
    let mut tx = s.db.begin().await?;
    // Updating the row first locks it, so concurrent saves replace the ingredients one at a time.
    sqlx::query(
        "update recipes set name = $2, servings = $3, steps = $4, prep_minutes = $5, tags = $6, updated_at = now()
         where id = $1",
    )
    .bind(id)
    .bind(&recipe.name)
    .bind(recipe.servings)
    .bind(&recipe.steps)
    .bind(recipe.prep_minutes)
    .bind(&recipe.tags)
    .execute(&mut *tx)
    .await?;
    sqlx::query("delete from recipe_ingredients where recipe_id = $1").bind(id).execute(&mut *tx).await?;
    insert_ingredients(&mut tx, id, &recipe.ingredients).await?;
    tx.commit().await?;
    tracing::info!(recipe_id = %id, ingredients = recipe.ingredients.len(), "recipe updated");
    Ok(Json(load(&s.db, id).await?).into_response())
}

pub async fn remove(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    accessible_recipe(&s.db, uid, id).await?;
    let mut tx = s.db.begin().await?;
    // The row lock keeps the recipe from being planned again while it goes away.
    sqlx::query("select 1 from recipes where id = $1 for update").bind(id).execute(&mut *tx).await?;
    // Menus keep saying what was planned.
    sqlx::query(
        "update menu_entries e set recipe_id = null, text = r.name from recipes r where r.id = $1 and e.recipe_id = r.id",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let photo: Option<Option<String>> = sqlx::query_scalar("delete from recipes where id = $1 returning photo")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    if let Some(photo) = photo.flatten() {
        s.photos.delete(&photo).await;
    }
    tracing::info!(recipe_id = %id, "recipe deleted");
    Ok(no_content())
}

/// Points the recipe to another photo (or none) and returns the one it had. 404 if it is gone.
async fn swap_photo(db: &PgPool, id: Uuid, photo: Option<&str>) -> ApiResult<Option<String>> {
    let previous: Option<Option<String>> = sqlx::query_scalar(
        "update recipes r set photo = $2, updated_at = now()
         from (select id, photo from recipes where id = $1 for update) old
         where r.id = old.id
         returning old.photo",
    )
    .bind(id)
    .bind(photo)
    .fetch_optional(db)
    .await?;
    previous.ok_or_else(ApiError::not_found)
}

fn too_large() -> ApiError {
    ApiError::new(413, "payload_too_large")
}

/// Sets the recipe's photo: the request body is the JPEG itself.
pub async fn set_photo(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    body: Result<Bytes, BytesRejection>,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    accessible_recipe(&s.db, uid, id).await?;
    let body = body.map_err(|e| match e.status() {
        StatusCode::PAYLOAD_TOO_LARGE => too_large(),
        _ => ApiError::new(400, "invalid_photo"),
    })?;
    if body.len() > MAX_BYTES {
        return Err(too_large());
    }
    let jpeg = clean_jpeg(&body).map_err(|_| ApiError::new(400, "invalid_photo"))?;
    let name = s.photos.save(&jpeg).await.map_err(|err| {
        tracing::error!(err = %err, recipe_id = %id, "photo not saved");
        ApiError::new(500, "photo_not_saved")
    })?;
    match swap_photo(&s.db, id, Some(&name)).await {
        Ok(previous) => {
            if let Some(previous) = previous {
                s.photos.delete(&previous).await;
            }
            tracing::info!(recipe_id = %id, size_bytes = jpeg.len(), "recipe photo saved");
            Ok(Json(load(&s.db, id).await?).into_response())
        }
        Err(e) => {
            s.photos.delete(&name).await;
            Err(e)
        }
    }
}

pub async fn remove_photo(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    accessible_recipe(&s.db, uid, id).await?;
    if let Some(previous) = swap_photo(&s.db, id, None).await? {
        s.photos.delete(&previous).await;
        tracing::info!(recipe_id = %id, "recipe photo removed");
    }
    Ok(Json(load(&s.db, id).await?).into_response())
}

/// Serves a photo to whoever knows its random name, so a plain image element can show it.
pub async fn photo(State(s): State<AppState>, Path(name): Path<String>) -> ApiResult<Response> {
    let data = s.photos.open(&name).await.map_err(|err| {
        tracing::error!(err = %err, "photo not read");
        ApiError::internal()
    })?;
    let headers = [
        (header::CONTENT_TYPE, "image/jpeg"),
        (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    Ok((headers, data.ok_or_else(ApiError::not_found)?).into_response())
}
