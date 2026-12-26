//! Needs Postgres (DATABASE_URL). Brings its own store and products.

mod common;

use common::TestApp;
use serde_json::json;
use uuid::Uuid;

/// In the order they must be listed: letters first by their unaccented lower case, then the rest.
const NAMES: &[&str] = &["Árbol", "arbol seco", "Leche", "léche ", "Ñora", "ÑORA fresca", "nora molida", "Zumo", "¡Oferta!", "% cacao", "0,0 cerveza", "7 Up"];

struct Catalog {
    app: TestApp,
    store: String,
    user: String,
    /// Same order as `NAMES`.
    ids: Vec<Uuid>,
}

impl Catalog {
    async fn new() -> Self {
        let app = TestApp::new().await;
        let user = app.signup("Browser").await;
        let store = format!("browse-{}", Uuid::new_v4().simple());
        sqlx::query("insert into stores (id, name) values ($1, 'Browse')").bind(&store).execute(&app.db).await.unwrap();
        let mut ids = Vec::new();
        for (i, name) in NAMES.iter().enumerate() {
            let id = sqlx::query_scalar(
                "insert into products (store_id, external_id, name, price, cat1, cat2, not_vegan)
                 values ($1, $2, $3, 1, 'Browse', $4, $5) returning id",
            )
            .bind(&store)
            .bind(i.to_string())
            .bind(name)
            .bind(if i % 2 == 0 { "Even" } else { "Odd" })
            .bind(i % 3 == 0)
            .fetch_one(&app.db)
            .await
            .unwrap();
            ids.push(id);
        }
        sqlx::query("insert into products (store_id, external_id, name, available) values ($1, 'gone', 'Agotado', false)")
            .bind(&store)
            .execute(&app.db)
            .await
            .unwrap();
        Catalog { app, store, user, ids }
    }

    /// Walks every page and returns the position in `NAMES` of each product, with its favorite flag.
    async fn walk(&self, filters: &str, limit: usize) -> Vec<(usize, bool)> {
        let mut out = Vec::new();
        let mut offset = Some(0);
        while let Some(o) = offset {
            let uri = format!("/products/search?stores={}&limit={limit}&offset={o}{filters}", self.store);
            let page = self.app.get(&uri, &self.user).await.body;
            for p in page["items"].as_array().unwrap() {
                let id: Uuid = p["id"].as_str().unwrap().parse().unwrap();
                out.push((self.ids.iter().position(|i| *i == id).unwrap(), p["isFavorite"].as_bool().unwrap()));
            }
            offset = page["nextOffset"].as_i64();
        }
        out
    }

    async fn favorite(&self, i: usize) {
        let res = self.app.call("PUT", &format!("/favorites/{}", self.ids[i]), Some(&self.user), Some(json!({}))).await;
        assert!(res.status.is_success(), "{:?}", res.status);
    }

    async fn cleanup(self) {
        sqlx::query("delete from products where store_id = $1").bind(&self.store).execute(&self.app.db).await.unwrap();
        sqlx::query("delete from stores where id = $1").bind(&self.store).execute(&self.app.db).await.unwrap();
    }
}

fn plain(order: impl IntoIterator<Item = usize>) -> Vec<(usize, bool)> {
    order.into_iter().map(|i| (i, false)).collect()
}

#[tokio::test]
async fn browses_alphabetically_ignoring_accents_with_symbols_and_digits_last() {
    let c = Catalog::new().await;
    for limit in [1, 5, 60] {
        assert_eq!(c.walk("", limit).await, plain(0..NAMES.len()), "limit {limit}");
    }
    assert_eq!(c.walk("&cat1=Browse&cat2=Odd", 2).await, plain((0..NAMES.len()).filter(|i| i % 2 == 1)));
    assert_eq!(c.walk("&diet=vegan", 2).await, plain((0..NAMES.len()).filter(|i| i % 3 != 0)));
    // Only separators: no word to search for.
    assert_eq!(c.walk("&q=-", 60).await, plain(0..NAMES.len()));
    c.cleanup().await;
}

#[tokio::test]
async fn browses_favorites_first_across_page_boundaries() {
    let c = Catalog::new().await;
    for i in [9, 2, 7] {
        c.favorite(i).await;
    }
    let favorites = vec![(2, true), (7, true), (9, true)];
    let mut all = favorites.clone();
    all.extend(plain((0..NAMES.len()).filter(|i| ![2, 7, 9].contains(i))));
    for limit in [1, 2, 3, 4, 60] {
        assert_eq!(c.walk("", limit).await, all, "limit {limit}");
        assert_eq!(c.walk("&favorites=1", limit).await, favorites, "limit {limit}");
    }
    assert_eq!(c.walk("&favorites=1&cat2=Even", 60).await, vec![(2, true)]);
    c.cleanup().await;
}

#[tokio::test]
async fn orders_equal_names_by_id() {
    let c = Catalog::new().await;
    sqlx::query("update products set name = case when external_id::int % 2 = 0 then 'Igual' else 'IGÚAL' end where store_id = $1 and available")
        .bind(&c.store)
        .execute(&c.app.db)
        .await
        .unwrap();
    let mut expected: Vec<usize> = (0..NAMES.len()).collect();
    expected.sort_by_key(|i| c.ids[*i]);
    assert_eq!(c.walk("", 5).await, plain(expected));
    c.cleanup().await;
}
