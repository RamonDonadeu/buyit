use std::time::Instant;

use sqlx::PgPool;

/// The store whose category tree is the shared one.
pub const REFERENCE_STORE: &str = "mercadona";

/// Puts every product on one shared category tree (cat1 › cat2) so the Categorías screen can mix stores.
///
/// - Reference store: its own tree (category_path[1], category_path[2]).
/// - Other stores (e.g. Consum, whose categories are a flat list): each of their categories goes where
///   most of its products' closest-named reference products are. Votes pick cat1 first, then cat2
///   inside it. Mappings marked manual are kept as they are.
pub async fn refresh_categories(db: &PgPool) -> sqlx::Result<()> {
    let started = Instant::now();
    sqlx::query(
        "update products set cat1 = category_path[1], cat2 = category_path[2]
         where store_id = $1 and (cat1 is distinct from category_path[1] or cat2 is distinct from category_path[2])",
    )
    .bind(REFERENCE_STORE)
    .execute(db)
    .await?;

    sqlx::query(
        "with nearest as (
           select c.store_id, c.category_path[1] as cat, x.cat1, x.cat2
           from products c
           cross join lateral (
             select m.category_path[1] as cat1, m.category_path[2] as cat2
             from products m
             where m.store_id = $1
             order by f_unaccent(lower(m.name)) <-> f_unaccent(lower(c.name))
             limit 1
           ) x
           where c.store_id <> $1 and c.category_path[1] is not null
         ),
         by_cat1 as (
           select store_id, cat, cat1, count(*) as n,
                  sum(count(*)) over (partition by store_id, cat) as total,
                  row_number() over (partition by store_id, cat order by count(*) desc, cat1) as rk
           from nearest group by store_id, cat, cat1
         ),
         by_cat2 as (
           select n.store_id, n.cat, n.cat2,
                  row_number() over (partition by n.store_id, n.cat order by count(*) desc, n.cat2) as rk
           from nearest n
           join by_cat1 b on b.store_id = n.store_id and b.cat = n.cat and b.cat1 = n.cat1 and b.rk = 1
           group by n.store_id, n.cat, n.cat2
         )
         insert into category_map (store_id, source_category, cat1, cat2, votes, total)
         select b.store_id, b.cat, b.cat1, c2.cat2, b.n, b.total
         from by_cat1 b join by_cat2 c2 on c2.store_id = b.store_id and c2.cat = b.cat and c2.rk = 1
         where b.rk = 1
         on conflict (store_id, source_category) do update
           set cat1 = excluded.cat1, cat2 = excluded.cat2, votes = excluded.votes, total = excluded.total
           where not category_map.manual",
    )
    .bind(REFERENCE_STORE)
    .execute(db)
    .await?;

    sqlx::query(
        "update products p set cat1 = m.cat1, cat2 = m.cat2
         from category_map m
         where p.store_id = m.store_id and p.category_path[1] = m.source_category
           and (p.cat1 is distinct from m.cat1 or p.cat2 is distinct from m.cat2)",
    )
    .execute(db)
    .await?;
    tracing::info!(duration_ms = started.elapsed().as_millis() as u64, "shared category tree refreshed");
    Ok(())
}
