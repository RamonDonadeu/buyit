//! Needs Postgres (DATABASE_URL). Fake sources reuse existing store ids and touch no products,
//! except the saving test, which uses its own store.

mod common;

use anyhow::anyhow;
use listacompra_api::ingest::run::{close_interrupted_runs, recent_runs, run_ingest, IngestRun, Trigger};
use listacompra_api::ingest::store::{ensure_store, save_products};
use listacompra_api::ingest::types::{BoxFut, NormalizedProduct, StoreSource};
use serde_json::json;
use sqlx::PgPool;
use tokio::sync::Mutex;

// Runs are compared by "the latest one", so these tests must not interleave.
static SERIAL: Mutex<()> = Mutex::const_new(());

struct Fake {
    id: &'static str,
    fail: bool,
}

impl StoreSource for Fake {
    fn id(&self) -> &str {
        self.id
    }
    fn name(&self) -> &str {
        self.id
    }
    fn next_batch(&mut self) -> BoxFut<'_, anyhow::Result<Option<Vec<NormalizedProduct>>>> {
        let fail = self.fail;
        let id = self.id;
        Box::pin(async move { if fail { Err(anyhow!("{id} changed its website")) } else { Ok(None) } })
    }
}

fn ok(id: &'static str) -> Box<dyn StoreSource> {
    Box::new(Fake { id, fail: false })
}
fn broken(id: &'static str) -> Box<dyn StoreSource> {
    Box::new(Fake { id, fail: true })
}

async fn last_run(db: &PgPool) -> IngestRun {
    recent_runs(db, 1).await.unwrap().remove(0)
}

async fn forget(db: &PgPool, id: i64) {
    sqlx::query("delete from ingest_runs where id = $1").bind(id).execute(db).await.unwrap();
}

#[tokio::test]
async fn succeeded_when_every_store_refreshed() {
    let _g = SERIAL.lock().await;
    let db = common::pool().await;
    run_ingest(&db, vec![ok("mercadona"), ok("consum")], Trigger::Manual, false).await.unwrap();
    let run = last_run(&db).await;
    forget(&db, run.id).await;
    assert_eq!((run.status.as_str(), run.trigger.as_str()), ("succeeded", "manual"));
    assert!(run.finished_at.is_some());
}

#[tokio::test]
async fn partial_when_one_store_failed_with_the_reason() {
    let _g = SERIAL.lock().await;
    let db = common::pool().await;
    run_ingest(&db, vec![ok("mercadona"), broken("consum")], Trigger::Schedule, false).await.unwrap();
    let run = last_run(&db).await;
    forget(&db, run.id).await;
    assert_eq!((run.status.as_str(), run.trigger.as_str()), ("partial", "schedule"));
    let results = run.results.unwrap();
    let consum = results.as_array().unwrap().iter().find(|r| r["store"] == "consum").unwrap();
    assert_eq!(consum["ok"], false);
    assert_eq!(consum["error"], "consum changed its website");
}

#[tokio::test]
async fn failed_when_no_store_refreshed() {
    let _g = SERIAL.lock().await;
    let db = common::pool().await;
    run_ingest(&db, vec![broken("mercadona")], Trigger::Manual, false).await.unwrap();
    let run = last_run(&db).await;
    forget(&db, run.id).await;
    assert_eq!(run.status, "failed");
}

#[tokio::test]
async fn closes_scheduled_runs_left_running_by_a_restart_but_not_a_fresh_manual_run() {
    let _g = SERIAL.lock().await;
    let db = common::pool().await;
    let scheduled: i64 = sqlx::query_scalar("insert into ingest_runs (trigger) values ('schedule') returning id")
        .fetch_one(&db)
        .await
        .unwrap();
    let manual: i64 =
        sqlx::query_scalar("insert into ingest_runs (trigger) values ('manual') returning id").fetch_one(&db).await.unwrap();

    assert!(close_interrupted_runs(&db).await.unwrap() >= 1);
    let status = |id: i64| {
        let db = db.clone();
        async move {
            sqlx::query_scalar::<_, String>("select status from ingest_runs where id = $1").bind(id).fetch_one(&db).await.unwrap()
        }
    };
    let (s, m) = (status(scheduled).await, status(manual).await);
    forget(&db, scheduled).await;
    forget(&db, manual).await;
    assert_eq!(s, "interrupted");
    assert_eq!(m, "running"); // may still be going in another process
}

fn product(external_id: &str, price: Option<&str>) -> NormalizedProduct {
    NormalizedProduct {
        external_id: external_id.into(),
        name: format!("Producto de prueba {external_id}"),
        packaging: None,
        thumbnail: None,
        url: None,
        ean: Some(Some("8400000000000".into())),
        category_path: vec!["Prueba".into()],
        price: price.map(str::to_string),
        regular_price: None,
        reference_price: Some("1.500".into()),
        reference_format: Some("kg".into()),
        unit_size: None,
        size_format: None,
        available: true,
        raw: json!({ "id": external_id }),
    }
}

#[tokio::test]
async fn saves_batches_and_records_price_history_only_on_changes() {
    let db = common::pool().await;
    let store = format!("test-{}", uuid::Uuid::new_v4());
    ensure_store(&db, &store, "Test").await.unwrap();

    let changed = save_products(&db, &store, vec![product("1", Some("1.20")), product("2", Some("2.00")), product("3", None)]).await.unwrap();
    assert_eq!(changed, 2);
    // Same prices again: nothing new. A duplicate in the batch keeps the last version.
    let changed = save_products(&db, &store, vec![product("1", Some("1.20")), product("2", Some("2.50")), product("2", Some("2.40"))]).await.unwrap();
    assert_eq!(changed, 1);

    let rows: Vec<(String, Option<String>, Option<String>, i64)> = sqlx::query_as(
        "select p.external_id, p.price::text, p.ean, (select count(*) from price_history h where h.product_id = p.id)
         from products p where p.store_id = $1 order by p.external_id",
    )
    .bind(&store)
    .fetch_all(&db)
    .await
    .unwrap();
    sqlx::query("delete from products where store_id = $1").bind(&store).execute(&db).await.unwrap();
    sqlx::query("delete from stores where id = $1").bind(&store).execute(&db).await.unwrap();
    assert_eq!(
        rows,
        vec![
            ("1".into(), Some("1.20".into()), Some("8400000000000".into()), 1),
            ("2".into(), Some("2.40".into()), Some("8400000000000".into()), 2),
            ("3".into(), None, Some("8400000000000".into()), 0),
        ]
    );
}
