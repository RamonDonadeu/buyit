//! What a recipe costs: the share of each ingredient's product that it uses, with the products of
//! the household's preferred supermarket and its remembered choices. Whatever cannot be priced is
//! left out and reported, never counted as free.

use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use super::households::is_member;
use super::ingredients::{suggest, Line, Source, Suggestion, Wanted};
use super::recipes::accessible_recipe;
use crate::auth::MaybeUser;
use crate::error::{ApiError, ApiResult};
use crate::http::AppState;
use crate::numfmt::to_fixed;
use crate::validate::path_uuid;

/// Why an ingredient is not part of the estimate.
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum Excluded {
    Pantry,
    NoQuantity,
    /// The household adds it as text.
    TextOnly,
    NoProduct,
    /// The amount cannot be compared with the pack ("2 ud" of a 1 kg bag).
    Units,
}

fn price_of(line: &Suggestion) -> Result<f64, Excluded> {
    if line.pantry {
        return Err(Excluded::Pantry);
    }
    if line.quantity.is_none() || line.unit == super::recipes::TO_TASTE {
        return Err(Excluded::NoQuantity);
    }
    if line.source == Source::TextOnly {
        return Err(Excluded::TextOnly);
    }
    let product = line.product.as_ref().ok_or(Excluded::NoProduct)?;
    let price: f64 = product.price.as_deref().and_then(|p| p.parse().ok()).ok_or(Excluded::NoProduct)?;
    let used = product.packs_used.ok_or(Excluded::Units)?;
    // Rounded line by line, so the total is exactly the sum of what the breakdown shows.
    Ok((price * used * 100.0).round() / 100.0)
}

#[derive(Serialize)]
struct CostLine {
    #[serde(flatten)]
    suggestion: Suggestion,
    cost: Option<String>,
    excluded: Option<Excluded>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Figures {
    /// For the recipe's own servings; absent when nothing could be priced.
    total: Option<String>,
    per_serving: Option<String>,
    household: Option<String>,
    counted: usize,
    excluded: usize,
}

fn figures(prices: &[Result<f64, Excluded>], servings: i32, household_size: i32) -> Figures {
    let counted: Vec<f64> = prices.iter().filter_map(|p| p.as_ref().ok().copied()).collect();
    let total = (!counted.is_empty()).then(|| counted.iter().sum::<f64>());
    let per_serving = total.map(|t| t / f64::from(servings.max(1)));
    let money = |v: f64| to_fixed(v, 2);
    Figures {
        total: total.map(money),
        per_serving: per_serving.map(money),
        household: per_serving.map(|p| money(p * f64::from(household_size))),
        counted: counted.len(),
        excluded: prices.len() - counted.len(),
    }
}

#[derive(sqlx::FromRow)]
struct IngredientRow {
    recipe_id: Uuid,
    name: String,
    quantity: Option<f64>,
    unit: String,
}

async fn ingredients(db: &PgPool, recipes: &[Uuid]) -> Result<Vec<IngredientRow>, sqlx::Error> {
    sqlx::query_as(
        "select recipe_id, name, quantity::float8 as quantity, unit from recipe_ingredients
         where recipe_id = any($1) order by recipe_id, position",
    )
    .bind(recipes)
    .fetch_all(db)
    .await
}

fn lines(rows: &[IngredientRow]) -> Vec<Line> {
    rows.iter()
        .enumerate()
        .map(|(i, r)| {
            let wanted = Wanted { name: r.name.clone(), quantity: r.quantity, unit: r.unit.clone(), product_id: None, source: None };
            Line::new(i, wanted)
        })
        .collect()
}

/// One recipe's estimate, ingredient by ingredient.
pub async fn recipe(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>) -> ApiResult<Response> {
    let uid = user.require()?;
    let id = path_uuid("id", &id)?;
    let household = accessible_recipe(&s.db, uid, id).await?;
    let (servings, household_size): (i32, i32) = sqlx::query_as(
        "select r.servings, h.size from recipes r join households h on h.id = r.household_id where r.id = $1",
    )
    .bind(id)
    .fetch_optional(&s.db)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let rows = ingredients(&s.db, &[id]).await?;
    let (store, suggestions) = suggest(&s.db, household, lines(&rows)).await?;
    let prices: Vec<_> = suggestions.iter().map(price_of).collect();
    let figures = figures(&prices, servings, household_size);
    let lines: Vec<CostLine> = suggestions
        .into_iter()
        .zip(prices)
        .map(|(suggestion, price)| CostLine {
            suggestion,
            cost: price.ok().map(|p| to_fixed(p, 2)),
            excluded: price.err(),
        })
        .collect();
    Ok(Json(json!({ "storeId": store, "householdSize": household_size, "figures": figures, "lines": lines })).into_response())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    recipe_id: Uuid,
    #[serde(flatten)]
    figures: Figures,
}

/// The estimate of every recipe of the household, for the recipe list.
pub async fn household(State(s): State<AppState>, user: MaybeUser, Path(id): Path<String>) -> ApiResult<Response> {
    let uid = user.require()?;
    let household = path_uuid("id", &id)?;
    if !is_member(&s.db, uid, household).await? {
        return Err(ApiError::not_found());
    }
    let recipes: Vec<(Uuid, i32, i32)> = sqlx::query_as(
        "select r.id, r.servings, h.size from recipes r join households h on h.id = r.household_id
         where r.household_id = $1",
    )
    .bind(household)
    .fetch_all(&s.db)
    .await?;
    let rows = ingredients(&s.db, &recipes.iter().map(|r| r.0).collect::<Vec<_>>()).await?;
    let (_, suggestions) = suggest(&s.db, household, lines(&rows)).await?;
    let priced: Vec<(Uuid, Result<f64, Excluded>)> =
        rows.iter().map(|r| r.recipe_id).zip(suggestions.iter().map(price_of)).collect();
    let summaries: Vec<Summary> = recipes
        .into_iter()
        .map(|(recipe_id, servings, size)| {
            let prices: Vec<_> = priced.iter().filter(|(id, _)| *id == recipe_id).map(|(_, p)| *p).collect();
            Summary { recipe_id, figures: figures(&prices, servings, size) }
        })
        .collect();
    Ok(Json(summaries).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_what_could_be_priced() {
        let prices = [Ok(1.0), Err(Excluded::Pantry), Ok(2.0)];
        assert_eq!(
            figures(&prices, 4, 6),
            Figures { total: Some("3.00".into()), per_serving: Some("0.75".into()), household: Some("4.50".into()), counted: 2, excluded: 1 }
        );
    }

    #[test]
    fn nothing_priced_is_not_zero() {
        let empty = figures(&[Err(Excluded::NoProduct)], 2, 2);
        assert_eq!((empty.total, empty.per_serving, empty.counted, empty.excluded), (None, None, 0, 1));
        assert_eq!(figures(&[], 2, 2).total, None);
    }
}
