use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use super::google::GoogleProfile;
use super::passwords::{hash_password, verify_password};
use super::tokens::{hash_token, new_refresh_token, sign_access_token, REFRESH_TTL_DAYS};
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
            return Err(ApiError::new(401, "invalid_credentials"));
        };
        let Some(password_hash) = password_hash else {
            return Err(ApiError::new(400, "use_google"));
        };
        if !verify_password(&password_hash, password).await {
            return Err(ApiError::new(401, "invalid_credentials"));
        }
        let user = self.get_user(id).await?.ok_or_else(|| ApiError::new(401, "invalid_credentials"))?;
        self.issue_session(user).await
    }

    pub async fn login_with_google(&self, p: &GoogleProfile) -> ApiResult<Session> {
        let email = p.email.to_lowercase();
        let by_sub = sqlx::query_as::<_, PublicUser>(&format!("select {USER_COLS} from users where google_sub = $1"))
            .bind(&p.sub)
            .fetch_optional(&self.db)
            .await?;
        let user = match by_sub {
            Some(u) => u,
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
                    Some(u) => u,
                    None => {
                        sqlx::query_as::<_, PublicUser>(&format!(
                            "insert into users (email, name, google_sub, avatar_url) values ($1, $2, $3, $4) returning {USER_COLS}"
                        ))
                        .bind(&email)
                        .bind(&p.name)
                        .bind(&p.sub)
                        .bind(&p.picture)
                        .fetch_one(&self.db)
                        .await?
                    }
                }
            }
        };
        self.issue_session(user).await
    }

    /// Rotates the refresh token: the old one is revoked and a new pair is returned.
    pub async fn refresh(&self, raw: &str) -> ApiResult<Session> {
        let row: Option<(Uuid, bool)> = sqlx::query_as(
            "update refresh_tokens set revoked_at = now()
             where token_hash = $1 and revoked_at is null
             returning user_id, expires_at < now()",
        )
        .bind(hash_token(raw))
        .fetch_optional(&self.db)
        .await?;
        let invalid = || ApiError::new(401, "invalid_token");
        let (user_id, expired) = row.ok_or_else(invalid)?;
        if expired {
            return Err(invalid());
        }
        let user = self.get_user(user_id).await?.ok_or_else(invalid)?;
        self.issue_session(user).await
    }

    pub async fn logout(&self, raw: &str) -> ApiResult<()> {
        sqlx::query("update refresh_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null")
            .bind(hash_token(raw))
            .execute(&self.db)
            .await?;
        Ok(())
    }

    pub async fn get_user(&self, id: Uuid) -> ApiResult<Option<PublicUser>> {
        Ok(sqlx::query_as::<_, PublicUser>(&format!("select {USER_COLS} from users where id = $1"))
            .bind(id)
            .fetch_optional(&self.db)
            .await?)
    }
}
