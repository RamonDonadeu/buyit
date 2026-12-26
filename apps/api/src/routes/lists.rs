use axum::extract::{Path, State};
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use super::households::is_member;
use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{etag, iso, no_content, AppState, JsonBody};
use crate::numfmt::to_fixed;
use crate::validate::{path_uuid, Fields, Str};

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ListSummary {
    id: Uuid,
    name: String,
    household_id: Uuid,
    #[serde(with = "iso")]
    created_at: DateTime<Utc>,
    item_count: i32,
    checked_count: i32,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ListRow {
    id: Uuid,
    household_id: Uuid,
    name: String,
    created_by: Option<Uuid>,
    #[serde(with = "iso")]
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ItemRow {
    id: Uuid,
    list_id: Uuid,
    product_id: Option<Uuid>,
    name: String,
    quantity: i32,
    checked: bool,
    added_by: Option<Uuid>,
    #[serde(with = "iso")]
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ItemProduct {
    id: Uuid,
    thumbnail: Option<String>,
    packaging: Option<String>,
    price: Option<String>,
    store_id: Option<String>,
}

#[derive(Serialize)]
struct Item {
    id: Uuid,
    name: String,
    quantity: i32,
    checked: bool,
    product: Option<ItemProduct>,
}

struct AccessibleList {
    id: Uuid,
    name: String,
    household_id: Uuid,
}

const ITEM_COLS: &str = "id, list_id, product_id, name, quantity, checked, added_by, created_at";

/// The list, only if the user belongs to its household.
async fn accessible_list(db: &PgPool, user_id: Uuid, list_id: Uuid) -> ApiResult<AccessibleList> {
    let row: Option<(Uuid, String, Uuid)> = sqlx::query_as(
        "select l.id, l.name, l.household_id from lists l
         join household_members hm on hm.household_id = l.household_id and hm.user_id = $1
         where l.id = $2",
    )
    .bind(user_id)
    .bind(list_id)
    .fetch_optional(db)
    .await?;
    let (id, name, household_id) = row.ok_or_else(ApiError::not_found)?;
    Ok(AccessibleList { id, name, household_id })
}

async fn accessible_item(db: &PgPool, user_id: Uuid, item_id: Uuid) -> ApiResult<Uuid> {
    let row: Option<Uuid> = sqlx::query_scalar(
        "select i.id from list_items i
         join lists l on l.id = i.list_id
         join household_members hm on hm.household_id = l.household_id and hm.user_id = $1
         where i.id = $2",
    )
    .bind(user_id)
    .bind(item_id)
    .fetch_optional(db)
    .await?;
    row.ok_or_else(ApiError::not_found)
}

/// Everything the items of a list are built from. The digest covers each of these columns, so a column
/// added here changes the validator too. `offset 0` keeps the planner from reading the whole catalog
/// to join a long list.
const ITEM_SOURCE: &str = "select i.id, i.name, i.quantity, i.checked, i.created_at, i.product_id, p.*
     from list_items i
     left join lateral (select p.thumbnail, p.packaging, p.price::text, p.store_id
                        from products p where p.id = i.product_id offset 0) p on true
     where i.list_id = $1";

/// Hashing the records as they are takes half the time of building their text for md5. The outer hash is
/// needed: record hashes are linear, so without it a value swapped between two rows would cancel out.
const ITEMS_DIGEST: &str = "select coalesce(sum(hashint8extended(hash_record_extended(r, 0), 0))::text, '') from";

async fn items_digest(db: &PgPool, list_id: Uuid) -> ApiResult<String> {
    Ok(sqlx::query_scalar(&format!("{ITEMS_DIGEST} ({ITEM_SOURCE}) r")).bind(list_id).fetch_one(db).await?)
}

/// The items and their digest, read by one statement so both describe the same moment.
async fn items_of(db: &PgPool, list_id: Uuid) -> ApiResult<(Vec<Item>, String)> {
    type Row =
        (Uuid, String, i32, bool, Option<Uuid>, Option<String>, Option<String>, Option<String>, Option<String>, String);
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "with r as materialized ({ITEM_SOURCE})
         select id, name, quantity, checked, product_id, thumbnail, packaging, price, store_id, ({ITEMS_DIGEST} r)
         from r order by checked asc, created_at desc"
    ))
    .bind(list_id)
    .fetch_all(db)
    .await?;
    let digest = rows.first().map(|r| r.9.clone()).unwrap_or_default();
    let items = rows
        .into_iter()
        .map(|(id, name, quantity, checked, product_id, thumbnail, packaging, price, store_id, _)| Item {
            id,
            name,
            quantity,
            checked,
            product: product_id.map(|pid| ItemProduct { id: pid, thumbnail, packaging, price, store_id }),
        })
        .collect();
    Ok((items, digest))
}

fn list_etag(list: &AccessibleList, items_digest: &str) -> String {
    let mut hash = Sha256::new();
    for part in [list.id.to_string().as_str(), &list.household_id.to_string(), items_digest, &list.name] {
        hash.update(part);
        hash.update([0]);
    }
    etag::weak(hash)
}

fn estimated_total(items: &[Item]) -> String {
    let total = items.iter().fold(0.0f64, |sum, i| {
        let price = i.product.as_ref().and_then(|p| p.price.as_deref()).filter(|p| !p.is_empty());
        sum + price.map_or(0.0, |p| p.parse::<f64>().unwrap_or(f64::NAN) * i.quantity as f64)
    });
    to_fixed(total, 2)
}

pub async fn list(State(s): State<AppState>, user: MaybeUser, headers: HeaderMap) -> ApiResult<Response> {
    let uid = user.require()?;
    let rows = sqlx::query_as::<_, ListSummary>(
        "select l.id, l.name, l.household_id, l.created_at,
                (select count(*)::int from list_items i where i.list_id = l.id) as item_count,
                (select count(*)::int from list_items i where i.list_id = l.id and i.checked) as checked_count
         from lists l
         join household_members hm on hm.household_id = l.household_id and hm.user_id = $1
         order by l.created_at desc",
    )
    .bind(uid)
    .fetch_all(&s.db)
    .await?;
    // Counting the items is the whole cost, and the validator would need the counts as well: hash the body.
    let body = serde_json::to_vec(&rows).map_err(anyhow::Error::from)?;
    let tag = etag::weak(Sha256::new().chain_update(&body));
    if etag::matches(&headers, &tag) {
        return Ok(etag::not_modified(&tag));
    }
    Ok(etag::tagged(([(CONTENT_TYPE, "application/json")], body), &tag))
}

pub async fn create(State(s): State<AppState>, user: MaybeUser, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let uid = user.require()?;
    let mut f = Fields::new(&body);
    let household_id = f.req_uuid("householdId");
    let name = f.req_str("name", Str::trimmed(1, 80));
    f.finish()?;
    let household_id = household_id.unwrap();
    if !is_member(&s.db, uid, household_id).await? {
        return Err(ApiError::not_found());
    }
    let list = sqlx::query_as::<_, ListRow>(
        "insert into lists (household_id, name, created_by) values ($1, $2, $3)
         returning id, household_id, name, created_by, created_at",
    )
    .bind(household_id)
    .bind(name.unwrap())
    .bind(uid)
    .fetch_one(&s.db)
    .await?;
    tracing::info!(list_id = %list.id, household_id = %household_id, "list created");
    Ok((StatusCode::CREATED, Json(list)).into_response())
}

pub async fn detail(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let list = accessible_list(&s.db, uid, path_uuid("id", &id)?).await?;
    if etag::is_conditional(&headers) {
        let tag = list_etag(&list, &items_digest(&s.db, list.id).await?);
        if etag::matches(&headers, &tag) {
            return Ok(etag::not_modified(&tag));
        }
    }
    let (items, digest) = items_of(&s.db, list.id).await?;
    let total = estimated_total(&items);
    let body = Json(json!({
        "id": list.id,
        "name": list.name,
        "householdId": list.household_id,
        "items": items,
        "estimatedTotal": total,
    }));
    Ok(etag::tagged(body, &list_etag(&list, &digest)))
}

pub async fn rename(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let list = accessible_list(&s.db, uid, path_uuid("id", &id)?).await?;
    let mut f = Fields::new(&body);
    let name = f.req_str("name", Str::trimmed(1, 80));
    f.finish()?;
    let name = name.unwrap();
    sqlx::query("update lists set name = $2 where id = $1").bind(list.id).bind(&name).execute(&s.db).await?;
    tracing::info!(list_id = %list.id, "list renamed");
    Ok(Json(json!({ "id": list.id, "name": name, "householdId": list.household_id })).into_response())
}

pub async fn remove(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let list = accessible_list(&s.db, uid, path_uuid("id", &id)?).await?;
    sqlx::query("delete from lists where id = $1").bind(list.id).execute(&s.db).await?;
    tracing::info!(list_id = %list.id, household_id = %list.household_id, "list deleted");
    Ok(no_content())
}

pub async fn add_item(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let list = accessible_list(&s.db, uid, path_uuid("id", &id)?).await?;
    let mut f = Fields::new(&body);
    let product_id = f.opt_uuid("productId");
    let name = f.opt_str("name", Str::trimmed(1, 200));
    let quantity = f.opt_int("quantity", 1, 999).unwrap_or(1) as i32;
    if !f.has_issues() && product_id.is_none() && name.is_none() {
        f.custom("productId or name required");
    }
    f.finish()?;

    if let Some(product_id) = product_id {
        let product_name: Option<String> = sqlx::query_scalar("select name from products where id = $1")
            .bind(product_id)
            .fetch_optional(&s.db)
            .await?;
        let product_name = product_name.ok_or_else(|| ApiError::new(404, "product_not_found"))?;
        // Same product already on the list: bump its quantity instead of duplicating it.
        let existing: Option<Uuid> = sqlx::query_scalar(
            "update list_items set quantity = least(999, quantity + $3), checked = false
             where id = (select id from list_items where list_id = $1 and product_id = $2 limit 1)
             returning id",
        )
        .bind(list.id)
        .bind(product_id)
        .bind(quantity)
        .fetch_optional(&s.db)
        .await?;
        if let Some(existing) = existing {
            tracing::debug!(list_id = %list.id, item_id = %existing, "existing list item quantity increased");
            return Ok(Json(json!({ "id": existing })).into_response());
        }
        let item = sqlx::query_as::<_, ItemRow>(&format!(
            "insert into list_items (list_id, product_id, name, quantity, added_by) values ($1, $2, $3, $4, $5) returning {ITEM_COLS}"
        ))
        .bind(list.id)
        .bind(product_id)
        .bind(product_name)
        .bind(quantity)
        .bind(uid)
        .fetch_one(&s.db)
        .await?;
        return Ok((StatusCode::CREATED, Json(item)).into_response());
    }

    let item = sqlx::query_as::<_, ItemRow>(&format!(
        "insert into list_items (list_id, name, quantity, added_by) values ($1, $2, $3, $4) returning {ITEM_COLS}"
    ))
    .bind(list.id)
    .bind(name.unwrap())
    .bind(quantity)
    .bind(uid)
    .fetch_one(&s.db)
    .await?;
    Ok((StatusCode::CREATED, Json(item)).into_response())
}

pub async fn update_item(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let item = accessible_item(&s.db, uid, path_uuid("id", &id)?).await?;
    let mut f = Fields::new(&body);
    let checked = f.opt_bool("checked");
    let quantity = f.opt_int("quantity", 1, 999);
    let name = f.opt_str("name", Str::trimmed(1, 200));
    f.finish()?;
    if checked.is_some() || quantity.is_some() || name.is_some() {
        sqlx::query(
            "update list_items set checked = coalesce($2, checked), quantity = coalesce($3, quantity), name = coalesce($4, name)
             where id = $1",
        )
        .bind(item)
        .bind(checked)
        .bind(quantity.map(|q| q as i32))
        .bind(name)
        .execute(&s.db)
        .await?;
    }
    Ok(Json(json!({ "ok": true })).into_response())
}

pub async fn delete_item(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let item = accessible_item(&s.db, uid, path_uuid("id", &id)?).await?;
    sqlx::query("delete from list_items where id = $1").bind(item).execute(&s.db).await?;
    Ok(no_content())
}

/// Remove all checked items ("limpiar comprados").
pub async fn clear_checked(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let list = accessible_list(&s.db, uid, path_uuid("id", &id)?).await?;
    let removed = sqlx::query("delete from list_items where list_id = $1 and checked")
        .bind(list.id)
        .execute(&s.db)
        .await?
        .rows_affected();
    tracing::info!(list_id = %list.id, removed, "checked items cleared");
    Ok(no_content())
}

/// Put everything already bought back on the list (people tend to buy the same things every week).
pub async fn uncheck_all(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let list = accessible_list(&s.db, uid, path_uuid("id", &id)?).await?;
    let restored = sqlx::query("update list_items set checked = false where list_id = $1 and checked")
        .bind(list.id)
        .execute(&s.db)
        .await?
        .rows_affected();
    tracing::info!(list_id = %list.id, restored, "checked items restored");
    Ok(Json(json!({ "restored": restored })).into_response())
}
