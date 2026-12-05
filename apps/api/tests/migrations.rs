//! Needs Postgres (DATABASE_URL) with permission to create databases.

mod common;

use listacompra_api::db::{self, MIGRATIONS};
use sqlx::postgres::PgConnectOptions;
use sqlx::{ConnectOptions, Executor};

#[tokio::test]
async fn migrates_an_empty_database_once() {
    let url = common::database_url();
    let admin_opts: PgConnectOptions = url.parse().unwrap();
    let mut admin = admin_opts.connect().await.unwrap();
    let name = format!("migrate_test_{}", uuid::Uuid::new_v4().simple());
    admin.execute(format!("create database {name}").as_str()).await.unwrap();

    let result = async {
        let pool = db::connect(&format!("{}/{name}", url.rsplit_once('/').unwrap().0), 2).await.unwrap();
        let first = db::migrate(&pool).await.unwrap();
        let second = db::migrate(&pool).await.unwrap();
        let recorded: Vec<i64> = sqlx::query_scalar(r#"select created_at from drizzle.__drizzle_migrations order by id"#)
            .fetch_all(&pool)
            .await
            .unwrap();
        let tables: i64 = sqlx::query_scalar(
            "select count(*) from information_schema.tables where table_schema = 'public' and table_name in
             ('users','refresh_tokens','stores','products','price_history','households','household_members',
              'household_invites','lists','list_items','favorites','category_map','ingest_runs','recipes','recipe_ingredients','ingredient_prefs','ingredient_choices','list_batches','menu_entries','menu_diners')",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let unaccented: String = sqlx::query_scalar("select f_unaccent(lower('Bálsamo'))").fetch_one(&pool).await.unwrap();
        pool.close().await;
        (first, second, recorded, tables, unaccented)
    }
    .await;
    admin.execute(format!("drop database {name} with (force)").as_str()).await.unwrap();

    let (first, second, recorded, tables, unaccented) = result;
    assert_eq!(first, MIGRATIONS.len());
    assert_eq!(second, 0);
    assert_eq!(recorded, MIGRATIONS.iter().map(|m| m.when).collect::<Vec<_>>());
    assert_eq!(tables, 20);
    assert_eq!(unaccented, "balsamo");
}
