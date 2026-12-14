//! The household's weekly menu: for each calendar day, breakfast, lunch and dinner, each holding
//! any number of recipes or free texts. Members change it entry by entry, so two of them editing at
//! once do not overwrite each other.

use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Datelike, Days, NaiveDate, Weekday};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use super::households::is_member;
use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{no_content, query_map, AppState, JsonBody};
use crate::validate::{invalid, issue, path_uuid, Fields, Str};

pub const MEALS: [&str; 3] = ["breakfast", "lunch", "dinner"];
const MAX_ENTRIES_PER_MEAL: i64 = 12;
/// Longest range that can be read at once.
const MAX_DAYS: i64 = 62;
const MAX_DINERS: i64 = 99;

/// A calendar date written `YYYY-MM-DD`: a day of the menu, not an instant in some time zone.
pub fn parse_day(text: &str) -> Option<NaiveDate> {
    let shaped = text.len() == 10 && text.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
    let day = shaped.then(|| NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()).flatten()?;
    (2000..=2100).contains(&day.year()).then_some(day)
}

fn day_field(f: &mut Fields, key: &str) -> Option<NaiveDate> {
    let text = f.req_str(key, Str::new(0, 10))?;
    let day = parse_day(&text);
    if day.is_none() {
        f.custom(&format!("{key} must be a date written YYYY-MM-DD"));
    }
    day
}

fn meal_field(f: &mut Fields) -> Option<&'static str> {
    let meal = f.req_str("meal", Str::new(1, 20))?;
    f.choice("meal", &meal, &MEALS)
}

async fn member_of(db: &PgPool, uid: Uuid, id: &str) -> ApiResult<Uuid> {
    let household = path_uuid("id", id)?;
    if !is_member(db, uid, household).await? {
        return Err(ApiError::not_found());
    }
    Ok(household)
}

#[derive(Serialize)]
struct EntryRecipe {
    id: Uuid,
    name: String,
    photo: Option<String>,
}

#[derive(Serialize)]
struct Entry {
    id: Uuid,
    date: NaiveDate,
    meal: String,
    recipe: Option<EntryRecipe>,
    text: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Diners {
    date: NaiveDate,
    meal: String,
    diners: i32,
}

type EntryRow = (Uuid, NaiveDate, String, Option<Uuid>, Option<String>, Option<String>, Option<String>);

const ENTRY_SELECT: &str = "select e.id, e.day, e.meal, r.id, r.name, r.photo, e.text
   from menu_entries e left join recipes r on r.id = e.recipe_id";

fn entry((id, date, meal, recipe, name, photo, text): EntryRow) -> Entry {
    let recipe = recipe.map(|id| EntryRecipe { id, name: name.unwrap_or_default(), photo });
    Entry { id, date, meal, recipe, text }
}

/// The entries of `?from=` to `?to=` (both included), in order, and the meals whose number of
/// diners differs from the household's size.
pub async fn read(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>, RawQuery(raw): RawQuery) -> ApiResult<Response> {
    let household = member_of(&s.db, user.require()?, &id).await?;
    let params = query_map(raw.as_deref());
    let day = |key: &str| {
        params.get(key).and_then(|v| parse_day(v)).ok_or_else(|| invalid(issue::custom(&format!("{key} must be a date written YYYY-MM-DD"))))
    };
    let (from, to) = (day("from")?, day("to")?);
    if to < from || (to - from).num_days() >= MAX_DAYS {
        return Err(invalid(issue::custom("invalid range")));
    }
    let size: i32 = sqlx::query_scalar("select size from households where id = $1").bind(household).fetch_one(&s.db).await?;
    let entries: Vec<EntryRow> = sqlx::query_as(&format!(
        "{ENTRY_SELECT} where e.household_id = $1 and e.day between $2 and $3 order by e.day, e.meal, e.position, e.created_at, e.id"
    ))
    .bind(household)
    .bind(from)
    .bind(to)
    .fetch_all(&s.db)
    .await?;
    let diners: Vec<Diners> = sqlx::query_as(
        "select day as date, meal, diners from menu_diners where household_id = $1 and day between $2 and $3 order by day, meal",
    )
    .bind(household)
    .bind(from)
    .bind(to)
    .fetch_all(&s.db)
    .await?;
    let entries: Vec<Entry> = entries.into_iter().map(entry).collect();
    Ok(Json(json!({ "householdSize": size, "entries": entries, "diners": diners })).into_response())
}

/// Serialises the changes to one meal, so positions stay consistent.
pub async fn lock_meal(tx: &mut Transaction<'_, Postgres>, household: Uuid, day: NaiveDate, meal: &str) -> ApiResult<()> {
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("menu:{household}:{day}:{meal}"))
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn add(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = member_of(&s.db, uid, &id).await?;
    let mut f = Fields::new(&body);
    let day = day_field(&mut f, "date");
    let meal = meal_field(&mut f);
    let recipe = f.opt_uuid("recipeId");
    let text = f.opt_str("text", Str::trimmed(1, 120));
    if !f.has_issues() && recipe.is_some() == text.is_some() {
        f.custom("either recipeId or text required");
    }
    f.finish()?;
    let (day, meal) = (day.unwrap(), meal.unwrap());

    let mut tx = s.db.begin().await?;
    lock_meal(&mut tx, household, day, meal).await?;
    if let Some(recipe) = recipe {
        let ours: bool = sqlx::query_scalar("select exists(select 1 from recipes where id = $1 and household_id = $2)")
            .bind(recipe)
            .bind(household)
            .fetch_one(&mut *tx)
            .await?;
        if !ours {
            return Err(ApiError::new(404, "recipe_not_found"));
        }
    }
    let (count, next): (i64, i32) = sqlx::query_as(
        "select count(*), coalesce(max(position) + 1, 0) from menu_entries where household_id = $1 and day = $2 and meal = $3",
    )
    .bind(household)
    .bind(day)
    .bind(meal)
    .fetch_one(&mut *tx)
    .await?;
    if count >= MAX_ENTRIES_PER_MEAL {
        return Err(ApiError::new(409, "meal_full"));
    }
    let new: Uuid = sqlx::query_scalar(
        "insert into menu_entries (household_id, day, meal, position, recipe_id, text, created_by)
         values ($1, $2, $3, $4, $5, $6, $7) returning id",
    )
    .bind(household)
    .bind(day)
    .bind(meal)
    .bind(next)
    .bind(recipe)
    .bind(text)
    .bind(uid)
    .fetch_one(&mut *tx)
    .await?;
    let row: EntryRow = sqlx::query_as(&format!("{ENTRY_SELECT} where e.id = $1")).bind(new).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    tracing::info!(entry_id = %new, "menu entry added");
    Ok((StatusCode::CREATED, Json(entry(row))).into_response())
}

/// The household, day and meal of an entry the user may change.
async fn accessible_entry(db: &PgPool, uid: Uuid, id: &str) -> ApiResult<(Uuid, Uuid, NaiveDate, String)> {
    let id = path_uuid("id", id)?;
    let found: Option<(Uuid, NaiveDate, String)> = sqlx::query_as(
        "select e.household_id, e.day, e.meal from menu_entries e
         join household_members hm on hm.household_id = e.household_id and hm.user_id = $1
         where e.id = $2",
    )
    .bind(uid)
    .bind(id)
    .fetch_optional(db)
    .await?;
    let (household, day, meal) = found.ok_or_else(ApiError::not_found)?;
    Ok((id, household, day, meal))
}

/// Moves an entry one place up (`move: -1`) or down (`move: 1`) within its meal.
pub async fn reorder(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let (id, household, day, meal) = accessible_entry(&s.db, user.require()?, &id).await?;
    let mut f = Fields::new(&body);
    let by = f.opt_int("move", -1, 1);
    if !f.has_issues() && !matches!(by, Some(-1 | 1)) {
        f.custom("move must be -1 or 1");
    }
    f.finish()?;
    let mut tx = s.db.begin().await?;
    lock_meal(&mut tx, household, day, &meal).await?;
    let mut order: Vec<Uuid> = sqlx::query_scalar(
        "select id from menu_entries where household_id = $1 and day = $2 and meal = $3 order by position, created_at, id",
    )
    .bind(household)
    .bind(day)
    .bind(&meal)
    .fetch_all(&mut *tx)
    .await?;
    let from = order.iter().position(|e| *e == id).ok_or_else(ApiError::not_found)?;
    let to = from.saturating_add_signed(by.unwrap() as isize).min(order.len() - 1);
    order.swap(from, to);
    sqlx::query("update menu_entries e set position = t.position - 1 from unnest($1::uuid[]) with ordinality as t(id, position) where e.id = t.id")
        .bind(&order)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(no_content())
}

pub async fn remove(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>, JsonBody(_): JsonBody) -> ApiResult<Response> {
    let (id, ..) = accessible_entry(&s.db, user.require()?, &id).await?;
    sqlx::query("delete from menu_entries where id = $1").bind(id).execute(&s.db).await?;
    tracing::info!(entry_id = %id, "menu entry removed");
    Ok(no_content())
}

/// Sets how many eat one meal; without `diners` it goes back to the household's size.
pub async fn set_diners(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let household = member_of(&s.db, user.require()?, &id).await?;
    let mut f = Fields::new(&body);
    let day = day_field(&mut f, "date");
    let meal = meal_field(&mut f);
    let diners = match body.as_ref().and_then(|b| b.get("diners")) {
        Some(Value::Null) | None => None,
        Some(_) => f.opt_int("diners", 1, MAX_DINERS),
    };
    f.finish()?;
    let (day, meal) = (day.unwrap(), meal.unwrap());
    let query = match diners {
        Some(_) => {
            "insert into menu_diners (household_id, day, meal, diners) values ($1, $2, $3, $4)
             on conflict (household_id, day, meal) do update set diners = excluded.diners"
        }
        None => "delete from menu_diners where household_id = $1 and day = $2 and meal = $3 and $4::int is null",
    };
    sqlx::query(query).bind(household).bind(day).bind(&meal).bind(diners.map(|d| d as i32)).execute(&s.db).await?;
    tracing::info!(household_id = %household, day = %day, meal = %meal, diners, "menu diners set");
    Ok(no_content())
}

#[derive(Serialize, sqlx::FromRow)]
struct Needed {
    name: String,
    quantity: Option<f64>,
    unit: String,
    /// The recipe that asks for it.
    source: String,
}

/// What the recipes planned on `?days=` (comma separated) need: each ingredient scaled by the
/// diners of every meal its recipe appears in, over the recipe's servings. Free texts need nothing.
pub async fn ingredients(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>, RawQuery(raw): RawQuery) -> ApiResult<Response> {
    let household = member_of(&s.db, user.require()?, &id).await?;
    let params = query_map(raw.as_deref());
    let days: Option<Vec<NaiveDate>> =
        params.get("days").map(|v| v.split(',').map(parse_day).collect()).unwrap_or(None);
    let days = days
        .filter(|d| !d.is_empty() && d.len() <= MAX_DAYS as usize)
        .ok_or_else(|| invalid(issue::custom("days must be dates written YYYY-MM-DD, separated by commas")))?;
    let needed: Vec<Needed> = sqlx::query_as(
        "select i.name, i.unit, r.name as source,
                greatest(round(sum(i.quantity * coalesce(d.diners, h.size) / r.servings), 3), 0.001)::float8
                  * (case when count(i.quantity) = 0 then null else 1 end) as quantity
         from menu_entries e
         join households h on h.id = e.household_id
         join recipes r on r.id = e.recipe_id
         join recipe_ingredients i on i.recipe_id = r.id
         left join menu_diners d on d.household_id = e.household_id and d.day = e.day and d.meal = e.meal
         where e.household_id = $1 and e.day = any($2)
         group by r.id, r.name, i.position, i.name, i.unit
         order by min(e.day), r.name, r.id, i.position",
    )
    .bind(household)
    .bind(days)
    .fetch_all(&s.db)
    .await?;
    Ok(Json(json!({ "ingredients": needed })).into_response())
}

/// Copies the entries and diners of the week before `week` (a Monday) onto it, weekday by weekday.
/// Without `replace` only the meals that have nothing planned are filled; with it the week ends up
/// as a copy. An empty previous week changes nothing. Repeating the call changes nothing more.
pub async fn copy_previous_week(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = member_of(&s.db, uid, &id).await?;
    let mut f = Fields::new(&body);
    let monday = day_field(&mut f, "week");
    if monday.is_some_and(|d| d.weekday() != Weekday::Mon) {
        f.custom("week must be a Monday");
    }
    let replace = f.opt_bool("replace").unwrap_or(false);
    f.finish()?;
    let monday = monday.unwrap();
    let (from, previous, until) = (monday - Days::new(7), monday - Days::new(1), monday + Days::new(6));

    let mut tx = s.db.begin().await?;
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("menu-copy:{household}:{monday}"))
        .execute(&mut *tx)
        .await?;
    let anything: bool = sqlx::query_scalar(
        "select exists(select 1 from menu_entries where household_id = $1 and day between $2 and $3)",
    )
    .bind(household)
    .bind(from)
    .bind(previous)
    .fetch_one(&mut *tx)
    .await?;
    if !anything {
        return Ok(Json(json!({ "copied": 0, "previousEmpty": true })).into_response());
    }
    if replace {
        for table in ["menu_entries", "menu_diners"] {
            sqlx::query(&format!("delete from {table} where household_id = $1 and day between $2 and $3"))
                .bind(household)
                .bind(monday)
                .bind(until)
                .execute(&mut *tx)
                .await?;
        }
    }
    // Diners first: both statements fill only the meals that have no entry yet.
    sqlx::query(
        "insert into menu_diners (household_id, day, meal, diners)
         select d.household_id, d.day + 7, d.meal, d.diners from menu_diners d
         where d.household_id = $1 and d.day between $2 and $3
           and not exists (select 1 from menu_entries t
                           where t.household_id = d.household_id and t.day = d.day + 7 and t.meal = d.meal)
         on conflict (household_id, day, meal) do nothing",
    )
    .bind(household)
    .bind(from)
    .bind(previous)
    .execute(&mut *tx)
    .await?;
    let copied = sqlx::query(
        "insert into menu_entries (household_id, day, meal, position, recipe_id, text, created_by)
         select e.household_id, e.day + 7, e.meal, e.position, e.recipe_id, e.text, $4 from menu_entries e
         where e.household_id = $1 and e.day between $2 and $3
           and not exists (select 1 from menu_entries t
                           where t.household_id = e.household_id and t.day = e.day + 7 and t.meal = e.meal)",
    )
    .bind(household)
    .bind(from)
    .bind(previous)
    .bind(uid)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    tracing::info!(copied, replace, "menu week copied");
    Ok(Json(json!({ "copied": copied, "previousEmpty": false })).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn days_are_calendar_dates() {
        assert!(parse_day("2028-02-29").is_some());
        assert!(parse_day("2026-12-31").is_some());
        for bad in ["2027-02-29", "2026-13-01", "2026-1-5", "05/12/2026", "2026-12-05T10:00:00Z", "1999-01-01", "+2026-12-05", ""] {
            assert!(parse_day(bad).is_none(), "{bad}");
        }
    }
}
