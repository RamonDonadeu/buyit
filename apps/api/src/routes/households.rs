use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{DateTime, Utc};
use rand::Rng;
use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::{iso, AppState, JsonBody};
use crate::validate::{invalid, issue, path_uuid, Fields, Str};

const INVITE_TTL_DAYS: i32 = 7;
/// Where suggestions and costs come from until the household picks another supermarket.
const DEFAULT_STORE: &str = "mercadona";
// No 0/O/1/I to make codes easy to read aloud.
const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

fn new_code() -> String {
    let mut rng = rand::thread_rng();
    (0..8).map(|_| ALPHABET[rng.gen_range(0..ALPHABET.len())] as char).collect()
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    #[serde(skip)]
    household_id: Uuid,
    id: Uuid,
    name: String,
    avatar_url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Household {
    id: Uuid,
    name: String,
    size: i32,
    preferred_store_id: String,
    role: String,
    members: Vec<Member>,
}

pub async fn is_member(db: &PgPool, user_id: Uuid, household_id: Uuid) -> ApiResult<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        "select exists(select 1 from household_members where household_id = $1 and user_id = $2)",
    )
    .bind(household_id)
    .bind(user_id)
    .fetch_one(db)
    .await?)
}

pub async fn preferred_store(db: &PgPool, household_id: Uuid) -> ApiResult<String> {
    let store: Option<String> = sqlx::query_scalar("select preferred_store_id from households where id = $1")
        .bind(household_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(store.unwrap_or_else(|| DEFAULT_STORE.into()))
}

async fn list_households(db: &PgPool, user_id: Uuid) -> ApiResult<Vec<Household>> {
    let rows: Vec<(Uuid, String, i32, String, Option<String>)> = sqlx::query_as(
        "select h.id, h.name, h.size, hm.role, h.preferred_store_id
         from household_members hm join households h on h.id = hm.household_id
         where hm.user_id = $1
         order by hm.joined_at, h.id",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let ids: Vec<Uuid> = rows.iter().map(|r| r.0).collect();
    let mut members: Vec<Member> = sqlx::query_as(
        "select hm.household_id, u.id, u.name, u.avatar_url
         from household_members hm join users u on u.id = hm.user_id
         where hm.household_id = any($1)
         order by hm.joined_at, u.id",
    )
    .bind(&ids)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, size, role, store)| {
            let (mine, rest): (Vec<Member>, Vec<Member>) = std::mem::take(&mut members).into_iter().partition(|m| m.household_id == id);
            members = rest;
            let preferred_store_id = store.unwrap_or_else(|| DEFAULT_STORE.into());
            Household { id, name, size, preferred_store_id, role, members: mine }
        })
        .collect())
}

/// Every user gets a personal household on first use, so lists always have an owner group.
async fn ensure_household(db: &PgPool, user_id: Uuid) -> ApiResult<Vec<Household>> {
    let mine = list_households(db, user_id).await?;
    if !mine.is_empty() {
        return Ok(mine);
    }
    let mut tx = db.begin().await?;
    // Serialises concurrent first requests of the same user so only one household is created.
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1::text, 0))").bind(user_id).execute(&mut *tx).await?;
    let exists: bool = sqlx::query_scalar("select exists(select 1 from household_members where user_id = $1)")
        .bind(user_id)
        .fetch_one(&mut *tx)
        .await?;
    if !exists {
        let user_name: Option<String> = sqlx::query_scalar("select name from users where id = $1")
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
        let name = format!("Casa de {}", user_name.as_deref().unwrap_or("mi familia"));
        let hid: Uuid = sqlx::query_scalar("insert into households (name) values ($1) returning id")
            .bind(name)
            .fetch_one(&mut *tx)
            .await?;
        sqlx::query("insert into household_members (household_id, user_id, role) values ($1, $2, 'owner')")
            .bind(hid)
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
        tracing::info!(household_id = %hid, user_id = %user_id, "personal household created");
    }
    tx.commit().await?;
    list_households(db, user_id).await
}

async fn find_household(db: &PgPool, user_id: Uuid, id: Uuid) -> ApiResult<Response> {
    let h = list_households(db, user_id).await?.into_iter().find(|h| h.id == id);
    Ok(match h {
        Some(h) => Json(h).into_response(),
        None => StatusCode::OK.into_response(),
    })
}

pub async fn list(State(s): State<AppState>, user: MaybeUser) -> ApiResult<Json<Vec<Household>>> {
    let uid = user.require()?;
    Ok(Json(ensure_household(&s.db, uid).await?))
}

pub async fn update(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    let mut f = Fields::new(&body);
    let name = f.opt_str("name", Str::trimmed(1, 80));
    let size = f.opt_int("size", 1, 30);
    let store = f.opt_str("preferredStoreId", Str::new(1, 60));
    f.finish()?;
    if !is_member(&s.db, uid, id).await? {
        return Err(ApiError::not_found());
    }
    if let Some(store) = &store {
        let known: bool = sqlx::query_scalar("select exists(select 1 from stores where id = $1)")
            .bind(store)
            .fetch_one(&s.db)
            .await?;
        if !known {
            return Err(invalid(issue::custom("unknown preferredStoreId")));
        }
    }
    if name.is_some() || size.is_some() || store.is_some() {
        tracing::info!(
            household_id = %id,
            name_changed = name.is_some(),
            size,
            preferred_store_id = store.as_deref(),
            "household updated"
        );
        sqlx::query(
            "update households set name = coalesce($2, name), size = coalesce($3, size),
                    preferred_store_id = coalesce($4, preferred_store_id)
             where id = $1",
        )
        .bind(id)
        .bind(name)
        .bind(size.map(|v| v as i32))
        .bind(store)
        .execute(&s.db)
        .await?;
    }
    find_household(&s.db, uid, id).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Invite {
    code: String,
    #[serde(with = "iso")]
    expires_at: DateTime<Utc>,
}

pub async fn create_invite(
    State(s): State<AppState>,
    user: MaybeUser,
    Path(id): Path<String>,
    JsonBody(_): JsonBody,
) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    if !is_member(&s.db, uid, id).await? {
        return Err(ApiError::not_found());
    }
    let code = new_code();
    let expires_at: DateTime<Utc> = sqlx::query_scalar(
        "insert into household_invites (code, household_id, created_by, expires_at)
         values ($1, $2, $3, date_trunc('milliseconds', now()) + make_interval(days => $4))
         returning expires_at",
    )
    .bind(&code)
    .bind(id)
    .bind(uid)
    .bind(INVITE_TTL_DAYS)
    .fetch_one(&s.db)
    .await?;
    tracing::info!(household_id = %id, "household invite created");
    Ok((StatusCode::CREATED, Json(Invite { code, expires_at })).into_response())
}

pub async fn join(State(s): State<AppState>, user: MaybeUser, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let uid = user.require()?;
    let mut f = Fields::new(&body);
    let code = f.req_str("code", Str::trimmed(4, 20));
    f.finish()?;
    let household: Option<Uuid> =
        sqlx::query_scalar("select household_id from household_invites where code = $1 and expires_at > now()")
            .bind(code.unwrap().to_uppercase())
            .fetch_optional(&s.db)
            .await?;
    let Some(household) = household else {
        // Many of these in a row from one user means someone is guessing codes.
        tracing::warn!(user_id = %uid, "household invite code rejected");
        return Err(ApiError::new(404, "invalid_code"));
    };
    let joined = sqlx::query("insert into household_members (household_id, user_id) values ($1, $2) on conflict do nothing")
        .bind(household)
        .bind(uid)
        .execute(&s.db)
        .await?
        .rows_affected();
    if joined > 0 {
        tracing::info!(household_id = %household, user_id = %uid, "user joined household");
    }
    find_household(&s.db, uid, household).await
}
