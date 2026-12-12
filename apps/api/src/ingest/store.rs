use std::collections::HashMap;

use serde_json::{json, Value};
use sqlx::PgPool;

use super::types::NormalizedProduct;

pub async fn ensure_store(db: &PgPool, id: &str, name: &str) -> sqlx::Result<()> {
    sqlx::query("insert into stores (id, name) values ($1, $2) on conflict do nothing")
        .bind(id)
        .bind(name)
        .execute(db)
        .await?;
    Ok(())
}

/// Upserts a batch in one statement; records a price_history row only when the price changed
/// (or the product is new). Returns how many prices changed.
pub async fn save_products(db: &PgPool, store_id: &str, batch: Vec<NormalizedProduct>) -> sqlx::Result<u64> {
    // A product listed twice in one batch: the last one wins, as when they were saved one by one.
    let mut index: HashMap<String, usize> = HashMap::with_capacity(batch.len());
    let mut rows: Vec<Value> = Vec::with_capacity(batch.len());
    // Stores without EANs leave the stored value alone.
    let set_ean = batch.iter().any(|p| p.ean.is_some());
    for p in batch {
        let row = json!({
            "external_id": p.external_id,
            "name": p.name,
            "packaging": p.packaging,
            "thumbnail": p.thumbnail,
            "url": p.url,
            "ean": p.ean.flatten(),
            "category_path": p.category_path,
            "price": p.price,
            "regular_price": p.regular_price,
            "reference_price": p.reference_price,
            "reference_format": p.reference_format,
            "unit_size": p.unit_size,
            "size_format": p.size_format,
            "available": p.available,
            "raw": p.raw,
        });
        match index.get(&p.external_id) {
            Some(&i) => rows[i] = row,
            None => {
                index.insert(p.external_id, rows.len());
                rows.push(row);
            }
        }
    }
    if rows.is_empty() {
        return Ok(0);
    }
    let input = serde_json::to_string(&rows).expect("serializable batch");
    drop(rows);

    let changed: i64 = sqlx::query_scalar(
        r#"
        with input as (
          select * from jsonb_to_recordset($2::jsonb) as x(
            external_id text, name text, packaging text, thumbnail text, url text, ean text,
            category_path text[], price numeric, regular_price numeric, reference_price numeric,
            reference_format text, unit_size numeric, size_format text, available boolean, raw jsonb)
        ),
        old as (
          select p.external_id, p.price::text as price
          from products p join input i on i.external_id = p.external_id
          where p.store_id = $1
        ),
        up as (
          insert into products as p (store_id, external_id, name, packaging, thumbnail, url, ean, category_path,
                                     price, regular_price, reference_price, reference_format, unit_size, size_format,
                                     available, raw, updated_at)
          select $1, external_id, name, packaging, thumbnail, url, ean, coalesce(category_path, '{}'),
                 price, regular_price, reference_price, reference_format, unit_size, size_format,
                 coalesce(available, true), raw, now()
          from input
          on conflict (store_id, external_id) do update set
            name = excluded.name, packaging = excluded.packaging, thumbnail = excluded.thumbnail, url = excluded.url,
            ean = case when $3 then excluded.ean else p.ean end,
            category_path = excluded.category_path, price = excluded.price, regular_price = excluded.regular_price,
            reference_price = excluded.reference_price, reference_format = excluded.reference_format,
            unit_size = excluded.unit_size, size_format = excluded.size_format, available = excluded.available,
            raw = excluded.raw, updated_at = excluded.updated_at
          returning p.id, p.external_id, p.price
        ),
        hist as (
          insert into price_history (product_id, price)
          select up.id, up.price from up left join old on old.external_id = up.external_id
          where up.price is not null and (old.external_id is null or old.price is distinct from up.price::text)
          returning 1
        )
        select count(*) from hist
        "#,
    )
    .bind(store_id)
    .bind(input)
    .bind(set_ean)
    .fetch_one(db)
    .await?;
    Ok(changed as u64)
}

/// External ids of this store's products that someone uses: on a list, a favorite, or the product
/// chosen for a recipe ingredient. These are the ones a tracked refresh keeps up to date.
pub async fn tracked_external_ids(db: &PgPool, store_id: &str) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "select p.external_id from products p
         where p.store_id = $1 and p.id in (
           select product_id from list_items where product_id is not null
           union select product_id from favorites
           union select product_id from ingredient_choices)
         order by p.external_id",
    )
    .bind(store_id)
    .fetch_all(db)
    .await
}

/// Updates the price fields and availability of products already in the catalog, leaving names,
/// photos and categories alone (single-product documents may describe them differently from the
/// catalog listings). Records price history like `save_products`. Returns how many prices changed.
pub async fn save_prices(db: &PgPool, store_id: &str, batch: Vec<NormalizedProduct>) -> sqlx::Result<u64> {
    let rows: Vec<Value> = batch
        .into_iter()
        .map(|p| {
            json!({
                "external_id": p.external_id,
                "price": p.price,
                "regular_price": p.regular_price,
                "reference_price": p.reference_price,
                "reference_format": p.reference_format,
                "available": p.available,
            })
        })
        .collect();
    if rows.is_empty() {
        return Ok(0);
    }
    let changed: i64 = sqlx::query_scalar(
        r#"
        with input as (
          select distinct on (external_id) * from jsonb_to_recordset($2::jsonb) as x(
            external_id text, price numeric, regular_price numeric, reference_price numeric,
            reference_format text, available boolean)
        ),
        old as (
          select p.id, p.price::text as price
          from products p join input i on i.external_id = p.external_id
          where p.store_id = $1
        ),
        up as (
          update products p set
            price = i.price, regular_price = i.regular_price, reference_price = i.reference_price,
            reference_format = i.reference_format, available = coalesce(i.available, true), updated_at = now()
          from input i
          where p.store_id = $1 and p.external_id = i.external_id
          returning p.id, p.price
        ),
        hist as (
          insert into price_history (product_id, price)
          select up.id, up.price from up join old on old.id = up.id
          where up.price is not null and old.price is distinct from up.price::text
          returning 1
        )
        select count(*) from hist
        "#,
    )
    .bind(store_id)
    .bind(serde_json::to_string(&rows).expect("serializable batch"))
    .fetch_one(db)
    .await?;
    Ok(changed as u64)
}
