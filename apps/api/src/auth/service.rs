use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use super::google::GoogleProfile;
use super::passwords::{hash_password, verify_password};
use super::tokens::{hash_token, new_refresh_token, sign_access_token, REFRESH_REUSE_GRACE_SECS, REFRESH_TTL_DAYS};
use crate::error::{is_unique_violation, ApiError, ApiResult};

#[derive(Serialize, sqlx::FromRow, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PublicUser {
    pub id: Uuid,
    pub email: String,
    pub name: String,
    pub avatar_url: Option<String>,
    pub plan: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub user: PublicUser,
    pub access_token: String,
    pub refresh_token: String,
}

const USER_COLS: &str = "id, email, name, avatar_url, plan";

#[derive(Clone)]
pub struct AuthService {
    db: PgPool,
    jwt_secret: String,
}

impl AuthService {
    pub fn new(db: PgPool, jwt_secret: String) -> Self {
        AuthService { db, jwt_secret }
    }

    async fn issue_session(&self, user: PublicUser) -> ApiResult<Session> {
        let (token, hash) = new_refresh_token();
        sqlx::query(
            "insert into refresh_tokens (user_id, token_hash, expires_at) values ($1, $2, now() + make_interval(days => $3))",
        )
        .bind(user.id)
        .bind(hash)
        .bind(REFRESH_TTL_DAYS as i32)
        .execute(&self.db)
        .await?;
        let access_token = sign_access_token(&user.id.to_string(), &self.jwt_secret);
        Ok(Session { user, access_token, refresh_token: token })
    }

    pub async fn register(&self, email: &str, password: &str, name: &str) -> ApiResult<Session> {
        let email = email.to_lowercase();
        let taken: Option<Uuid> = sqlx::query_scalar("select id from users where email = $1")
            .bind(&email)
            .fetch_optional(&self.db)
            .await?;
        if taken.is_some() {
            return Err(ApiError::new(409, "email_taken"));
        }
        let hash = hash_password(password).await;
        let user = sqlx::query_as::<_, PublicUser>(&format!(
            "insert into users (email, name, password_hash) values ($1, $2, $3) returning {USER_COLS}"
        ))
        .bind(&email)
        .bind(name)
        .bind(hash)
        .fetch_one(&self.db)
        .await
        .map_err(|e| if is_unique_violation(&e) { ApiError::new(409, "email_taken") } else { e.into() })?;
        tracing::info!(user_id = %user.id, method = "password", "user registered");
        self.issue_session(user).await
    }

    pub async fn login(&self, email: &str, password: &str) -> ApiResult<Session> {
        let row: Option<(Uuid, Option<String>)> = sqlx::query_as("select id, password_hash from users where email = $1")
            .bind(email.to_lowercase())
            .fetch_optional(&self.db)
            .await?;
        let Some((id, password_hash)) = row else {
            // Hash anyway so response time doesn't reveal whether the email exists.
            hash_password(password).await;
            tracing::warn!(reason = "unknown_email", "login rejected");
            return Err(ApiError::new(401, "invalid_credentials"));
        };
        let Some(password_hash) = password_hash else {
            return Err(ApiError::new(400, "use_google"));
        };
        if !verify_password(&password_hash, password).await {
            tracing::warn!(user_id = %id, reason = "wrong_password", "login rejected");
            return Err(ApiError::new(401, "invalid_credentials"));
        }
        let user = self.get_user(id).await?.ok_or_else(|| ApiError::new(401, "invalid_credentials"))?;
        tracing::info!(user_id = %user.id, method = "password", "user logged in");
        self.issue_session(user).await
    }

    pub async fn login_with_google(&self, p: &GoogleProfile) -> ApiResult<Session> {
        let email = p.email.to_lowercase();
        let by_sub = sqlx::query_as::<_, PublicUser>(&format!("select {USER_COLS} from users where google_sub = $1"))
            .bind(&p.sub)
            .fetch_optional(&self.db)
            .await?;
        let user = match by_sub {
            Some(u) => {
                tracing::info!(user_id = %u.id, method = "google", "user logged in");
                u
            }
            None => {
                // Google verified this email, so it is safe to link to an existing local account.
                let linked = sqlx::query_as::<_, PublicUser>(&format!(
                    "update users set google_sub = $1, avatar_url = coalesce(avatar_url, $2) where email = $3 returning {USER_COLS}"
                ))
                .bind(&p.sub)
                .bind(&p.picture)
                .bind(&email)
                .fetch_optional(&self.db)
                .await?;
                match linked {
                    Some(u) => {
                        tracing::info!(user_id = %u.id, "google account linked to existing user");
                        u
                    }
                    None => {
                        let u = sqlx::query_as::<_, PublicUser>(&format!(
                            "insert into users (email, name, google_sub, avatar_url) values ($1, $2, $3, $4) returning {USER_COLS}"
                        ))
                        .bind(&email)
                        .bind(&p.name)
                        .bind(&p.sub)
                        .bind(&p.picture)
                        .fetch_one(&self.db)
                        .await?;
                        tracing::info!(user_id = %u.id, method = "google", "user registered");
                        u
                    }
                }
            }
        };
        self.issue_session(user).await
    }

    /// Rotates the refresh token: the old one is revoked and a new pair is returned.
    ///
    /// A token rotated less than `REFRESH_REUSE_GRACE_SECS` ago is accepted again: when the client
    /// never receives the rotation's answer (connection cut, page reloaded, two tabs refreshing at
    /// once) its only token is the old one, and rejecting it would log the user out.
    pub async fn refresh(&self, raw: &str) -> ApiResult<Session> {
        let row: Option<(Uuid, bool, bool)> = sqlx::query_as(
            "update refresh_tokens t
             set revoked_at = coalesce(t.revoked_at, now()), replaced_at = coalesce(t.replaced_at, now())
             from (select id, replaced_at from refresh_tokens where token_hash = $1 for update) old
             where t.id = old.id
               and (t.revoked_at is null or t.replaced_at > now() - make_interval(secs => $2))
             returning t.user_id, t.expires_at < now(), old.replaced_at is not null",
        )
        .bind(hash_token(raw))
        .bind(REFRESH_REUSE_GRACE_SECS as f64)
        .fetch_optional(&self.db)
        .await?;
        let invalid = || ApiError::new(401, "invalid_token");
        let Some((user_id, expired, reused)) = row else {
            // A revoked token presented again can be a stolen token being replayed.
            tracing::warn!(reason = "unknown_or_revoked", "refresh token rejected");
            return Err(invalid());
        };
        if expired {
            tracing::warn!(user_id = %user_id, reason = "expired", "refresh token rejected");
            return Err(invalid());
        }
        if reused {
            tracing::info!(user_id = %user_id, "refresh token reused within the rotation grace period");
        }
        let user = self.get_user(user_id).await?.ok_or_else(invalid)?;
        self.issue_session(user).await
    }

    pub async fn logout(&self, raw: &str) -> ApiResult<()> {
        let revoked = sqlx::query("update refresh_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null")
            .bind(hash_token(raw))
            .execute(&self.db)
            .await?
            .rows_affected();
        tracing::info!(revoked_sessions = revoked, "user logged out");
        Ok(())
    }

    pub async fn get_user(&self, id: Uuid) -> ApiResult<Option<PublicUser>> {
        Ok(sqlx::query_as::<_, PublicUser>(&format!("select {USER_COLS} from users where id = $1"))
            .bind(id)
            .fetch_optional(&self.db)
            .await?)
    }
}
