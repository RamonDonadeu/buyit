//! The matching API and what a household remembers. Needs Postgres (DATABASE_URL); it brings its
//! own tiny catalog in a store of its own, so the real one is not needed.

mod common;

use std::time::Instant;

use axum::http::StatusCode;
use common::TestApp;
use serde_json::{json, Value};
use uuid::Uuid;

/// A store with exactly the products a test needs, and a household shopping there.
struct Shop {
    app: TestApp,
    token: String,
    home: String,
    store: String,
}

impl Shop {
    async fn new() -> Self {
        let app = TestApp::new().await;
        let token = app.signup("Ana").await;
        let home = app.get("/households", &token).await.body[0]["id"].as_str().unwrap().to_string();
        let store = format!("test-{}", Uuid::new_v4().simple());
        sqlx::query("insert into stores (id, name) values ($1, 'Test')").bind(&store).execute(&app.db).await.unwrap();
        let res = app.call("PATCH", &format!("/households/{home}"), Some(&token), Some(json!({ "preferredStoreId": store }))).await;
        assert_eq!(res.body["preferredStoreId"], store.as_str(), "{:?}", res.body);
        Shop { app, token, home, store }
    }

    async fn product(&self, name: &str, kilos: f64, category: &str) -> String {
        let id: Uuid = sqlx::query_scalar(
            "insert into products (store_id, external_id, name, price, reference_price, reference_format,
                                   unit_size, size_format, cat1, cat2)
             values ($1, $2, $3, 1.00, round((1 / $4::float8)::numeric, 3), 'kg', $4::float8::numeric, 'kg', 'Comida', $5)
             returning id",
        )
        .bind(&self.store)
        .bind(Uuid::new_v4().to_string())
        .bind(name)
        .bind(kilos)
        .bind(category)
        .fetch_one(&self.app.db)
        .await
        .unwrap();
        id.to_string()
    }

    async fn matches(&self, ingredients: Value) -> Vec<Value> {
        let uri = format!("/households/{}/ingredients/match", self.home);
        let res = self.app.call("POST", &uri, Some(&self.token), Some(json!({ "ingredients": ingredients }))).await;
        assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
        res.body["items"].as_array().unwrap().clone()
    }

    async fn one(&self, name: &str, quantity: f64, unit: &str) -> Value {
        self.matches(json!([{ "name": name, "quantity": quantity, "unit": unit }])).await.remove(0)
    }

    async fn choose(&self, choice: Value) {
        let uri = format!("/households/{}/ingredients/choices", self.home);
        let res = self.app.call("PUT", &uri, Some(&self.token), Some(json!({ "choices": [choice] }))).await;
        assert_eq!(res.status, StatusCode::NO_CONTENT, "{:?}", res.body);
    }

    /// Leaves nothing behind in the shared test database.
    async fn close(self) {
        for sql in ["delete from products where store_id = $1", "delete from stores where id = $1"] {
            sqlx::query(sql).bind(&self.store).execute(&self.app.db).await.unwrap();
        }
    }
}

#[tokio::test]
async fn suggests_counts_packs_and_reports_what_is_missing() {
    let shop = Shop::new().await;
    let rice = shop.product("Arroz redondo", 0.5, "Arroz").await;
    shop.product("Tortitas de arroz", 0.1, "Tortitas").await;

    let found = shop.one("arroz", 1200.0, "g").await;
    assert_eq!(found["source"], "search");
    assert_eq!(found["product"]["id"], rice.as_str());
    assert_eq!((found["product"]["packages"].as_i64(), found["product"]["calculated"].as_bool()), (Some(3), Some(true)));
    assert_eq!(found["alternatives"].as_array().unwrap().len(), 1);

    let spoons = shop.one("arroz", 2.0, "cucharada").await;
    assert_eq!((spoons["product"]["packages"].as_i64(), spoons["product"]["calculated"].as_bool()), (Some(1), Some(false)));

    let missing = shop.one("kriptonita", 1.0, "ud").await;
    assert_eq!((missing["source"].as_str(), &missing["product"]), (Some("notFound"), &Value::Null));
    shop.close().await;
}

#[tokio::test]
async fn remembers_the_households_decisions() {
    let shop = Shop::new().await;
    shop.product("Arroz redondo", 1.0, "Arroz").await;
    let brown = shop.product("Arroz integral", 0.5, "Arroz").await;
    assert_ne!(shop.one("arroz", 1.0, "kg").await["product"]["id"], brown.as_str());

    shop.choose(json!({ "name": "arroz", "productId": brown })).await;
    let again = shop.one(" Arroces ", 1.0, "kg").await;
    assert_eq!((again["source"].as_str(), again["product"]["id"].as_str()), (Some("remembered"), Some(brown.as_str())));
    assert_eq!(again["product"]["packages"], 2);

    shop.choose(json!({ "name": "Arroz", "pantry": true, "textOnly": true })).await;
    let text = shop.one("arroz", 1.0, "kg").await;
    assert_eq!((text["source"].as_str(), text["pantry"].as_bool(), &text["product"]), (Some("textOnly"), Some(true), &Value::Null));

    // Choosing a product again lifts "as text" and leaves the pantry mark.
    shop.choose(json!({ "name": "arroz", "productId": brown })).await;
    let back = shop.one("arroz", 1.0, "kg").await;
    assert_eq!((back["source"].as_str(), back["pantry"].as_bool()), (Some("remembered"), Some(true)));

    // A remembered product that is no longer sold falls back to the ranking.
    sqlx::query("update products set available = false where id = $1::uuid").bind(&brown).execute(&shop.app.db).await.unwrap();
    assert_eq!(shop.one("arroz", 1.0, "kg").await["source"], "search");
    shop.close().await;
}

#[tokio::test]
async fn prefers_a_members_favorite_and_prices_a_picked_product() {
    let shop = Shop::new().await;
    shop.product("Leche entera", 1.0, "Leche").await;
    let semi = shop.product("Leche semidesnatada de la granja", 1.5, "Leche").await;
    let chocolate = shop.product("Chocolate con leche", 0.2, "Chocolate").await;
    for id in [&semi, &chocolate] {
        shop.app.call("PUT", &format!("/favorites/{id}"), Some(&shop.token), None).await;
    }
    let milk = shop.one("leche", 3.0, "kg").await;
    assert_eq!((milk["source"].as_str(), milk["product"]["id"].as_str()), (Some("favorite"), Some(semi.as_str())));

    let picked = shop.matches(json!([{ "name": "leche", "quantity": 1, "unit": "kg", "productId": chocolate }])).await;
    assert_eq!((picked[0]["source"].as_str(), picked[0]["product"]["packages"].as_i64()), (Some("picked"), Some(5)));
    shop.close().await;
}

#[tokio::test]
async fn memory_is_private_to_the_household() {
    let shop = Shop::new().await;
    let rice = shop.product("Arroz redondo", 1.0, "Arroz").await;
    shop.choose(json!({ "name": "arroz", "pantry": true, "productId": rice })).await;

    let eve = shop.app.signup("Eve").await;
    let body = json!({ "ingredients": [{ "name": "arroz", "unit": "g" }] });
    let uri = format!("/households/{}/ingredients", shop.home);
    for (method, path, payload) in
        [("POST", "match", body.clone()), ("PUT", "choices", json!({ "choices": [{ "name": "arroz", "pantry": false }] }))]
    {
        let res = shop.app.call(method, &format!("{uri}/{path}"), Some(&eve), Some(payload)).await;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{method} {path}");
    }

    let hers = shop.app.get("/households", &eve).await.body[0]["id"].as_str().unwrap().to_string();
    let shop_there = json!({ "preferredStoreId": shop.store });
    shop.app.call("PATCH", &format!("/households/{hers}"), Some(&eve), Some(shop_there)).await;
    let res = shop.app.call("POST", &format!("/households/{hers}/ingredients/match"), Some(&eve), Some(body)).await;
    assert_eq!((res.body["items"][0]["source"].as_str(), res.body["items"][0]["pantry"].as_bool()), (Some("search"), Some(false)));
    shop.close().await;
}

#[tokio::test]
async fn validates_requests() {
    let shop = Shop::new().await;
    let base = format!("/households/{}", shop.home);
    for (method, uri, body) in [
        ("POST", format!("{base}/ingredients/match"), json!({})),
        ("POST", format!("{base}/ingredients/match"), json!({ "ingredients": [{ "name": "x", "unit": "sacos" }] })),
        ("PUT", format!("{base}/ingredients/choices"), json!({ "choices": [{ "pantry": true }] })),
        ("PATCH", base.clone(), json!({ "preferredStoreId": "nope" })),
    ] {
        let res = shop.app.call(method, &uri, Some(&shop.token), Some(body.clone())).await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{method} {uri} {body}");
    }
    let unknown = json!({ "choices": [{ "name": "x", "productId": Uuid::new_v4() }] });
    let res = shop.app.call("PUT", &format!("{base}/ingredients/choices"), Some(&shop.token), Some(unknown)).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    shop.close().await;
}

/// A whole week of ingredients against the real catalog (needs it ingested).
#[tokio::test]
async fn matches_a_weeks_ingredients_quickly() {
    let app = TestApp::new().await;
    let token = app.signup("Weekly").await;
    let home = app.get("/households", &token).await.body[0]["id"].as_str().unwrap().to_string();
    let names = ["arroz", "huevos", "leche", "ajo", "cebolla", "tomate", "pechuga de pollo", "aceite de oliva", "sal", "queso rallado"];
    let ingredients: Vec<Value> = (0..60).map(|i| json!({ "name": names[i % names.len()], "quantity": 2, "unit": "ud" })).collect();
    for store in ["mercadona", "consum"] {
        app.call("PATCH", &format!("/households/{home}"), Some(&token), Some(json!({ "preferredStoreId": store }))).await;
        let started = Instant::now();
        let res = app
            .call("POST", &format!("/households/{home}/ingredients/match"), Some(&token), Some(json!({ "ingredients": ingredients })))
            .await;
        let took = started.elapsed();
        assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
        assert_eq!(res.body["items"].as_array().unwrap().len(), 60);
        println!("{store}: 60 ingredients in {took:?}");
        // Unoptimized test builds are several times slower than the release image.
        let limit = if cfg!(debug_assertions) { 10 } else { 2 };
        assert!(took.as_secs() < limit, "{store} took {took:?}");
    }
}

/// A list of the shop's household.
async fn list(shop: &Shop) -> String {
    let body = json!({ "householdId": shop.home, "name": "Compra" });
    shop.app.call("POST", "/lists", Some(&shop.token), Some(body)).await.body["id"].as_str().unwrap().to_string()
}

/// (name, quantity, checked) of every item, by name.
async fn items(shop: &Shop, list: &str) -> Vec<(String, i64, bool)> {
    let body = shop.app.get(&format!("/lists/{list}"), &shop.token).await.body;
    let mut items: Vec<(String, i64, bool)> = body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (i["name"].as_str().unwrap().to_string(), i["quantity"].as_i64().unwrap(), i["checked"].as_bool().unwrap()))
        .collect();
    items.sort();
    items
}

#[tokio::test]
async fn merges_repeated_ingredients_when_asked() {
    let shop = Shop::new().await;
    shop.product("Arroz redondo", 0.5, "Arroz").await;
    let uri = format!("/households/{}/ingredients/match", shop.home);
    let body = json!({ "merge": true, "ingredients": [
        { "name": "arroz", "quantity": 300, "unit": "g", "source": "Paella" },
        { "name": "Arroz", "quantity": 400, "unit": "g", "source": "Risotto" },
    ]});
    let res = shop.app.call("POST", &uri, Some(&shop.token), Some(body)).await;
    let lines = res.body["items"].as_array().unwrap();
    assert_eq!(lines.len(), 1, "{:?}", res.body);
    assert_eq!((lines[0]["quantity"].as_f64(), lines[0]["unit"].as_str()), (Some(700.0), Some("g")));
    assert_eq!(lines[0]["product"]["packages"], 2);
    assert_eq!(lines[0]["inputs"], json!([0, 1]));
    assert_eq!(lines[0]["sources"], json!(["Paella", "Risotto"]));
    shop.close().await;
}

#[tokio::test]
async fn adds_a_reviewed_batch_to_the_list_once() {
    let shop = Shop::new().await;
    let rice = shop.product("Arroz redondo", 1.0, "Arroz").await;
    let milk = shop.product("Leche entera", 1.0, "Leche").await;
    let list = list(&shop).await;
    let lists = format!("/lists/{list}/items");
    shop.app.call("POST", &lists, Some(&shop.token), Some(json!({ "productId": rice, "quantity": 2 }))).await;
    let bought = shop.app.call("POST", &lists, Some(&shop.token), Some(json!({ "productId": milk, "quantity": 5 }))).await;
    let bought = format!("/items/{}", bought.body["id"].as_str().unwrap());
    shop.app.call("PATCH", &bought, Some(&shop.token), Some(json!({ "checked": true }))).await;

    let uri = format!("/households/{}/ingredients/send", shop.home);
    let body = json!({
        "listId": list,
        "batchId": Uuid::new_v4(),
        "items": [
            { "productId": rice, "quantity": 1 },
            { "productId": milk, "quantity": 2 },
            { "name": "azafrán (1 pizca)" },
        ],
        "choices": [{ "name": "arroz", "productId": rice }, { "name": "sal", "pantry": true }],
    });
    for _ in 0..2 {
        let res = shop.app.call("POST", &uri, Some(&shop.token), Some(body.clone())).await;
        assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
    }
    // Pending rice goes up, bought milk comes back with only the new quantity, nothing twice.
    assert_eq!(
        items(&shop, &list).await,
        [("Arroz redondo".into(), 3, false), ("Leche entera".into(), 2, false), ("azafrán (1 pizca)".into(), 1, false)]
    );
    assert_eq!(shop.one("arroz", 1.0, "kg").await["source"], "remembered");
    assert_eq!(shop.one("sal", 1.0, "g").await["pantry"], true);
    shop.close().await;
}

#[tokio::test]
async fn a_batch_is_all_or_nothing_and_stays_in_the_household() {
    let shop = Shop::new().await;
    let rice = shop.product("Arroz redondo", 1.0, "Arroz").await;
    let list = list(&shop).await;
    let uri = format!("/households/{}/ingredients/send", shop.home);
    let batch = Uuid::new_v4();
    let broken = json!({
        "listId": list, "batchId": batch,
        "items": [{ "productId": rice }, { "productId": Uuid::new_v4() }],
        "choices": [{ "name": "arroz", "pantry": true }],
    });
    let res = shop.app.call("POST", &uri, Some(&shop.token), Some(broken)).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert!(items(&shop, &list).await.is_empty());
    assert_eq!(shop.one("arroz", 1.0, "kg").await["pantry"], false);

    // The failed batch can be retried under the same id.
    let fixed = json!({ "listId": list, "batchId": batch, "items": [{ "productId": rice }] });
    shop.app.call("POST", &uri, Some(&shop.token), Some(fixed.clone())).await;
    assert_eq!(items(&shop, &list).await.len(), 1);

    let eve = shop.app.signup("Eve").await;
    assert_eq!(shop.app.call("POST", &uri, Some(&eve), Some(fixed)).await.status, StatusCode::NOT_FOUND);
    let hers = shop.app.get("/households", &eve).await.body[0]["id"].as_str().unwrap().to_string();
    let elsewhere = json!({ "listId": list, "batchId": Uuid::new_v4(), "items": [{ "name": "x" }] });
    let res = shop.app.call("POST", &format!("/households/{hers}/ingredients/send"), Some(&eve), Some(elsewhere)).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    shop.close().await;
}

#[tokio::test]
async fn estimates_the_cost_of_recipes() {
    let shop = Shop::new().await;
    // One euro each: a kilo of rice and half a litre's worth of milk by weight.
    shop.product("Arroz redondo", 1.0, "Arroz").await;
    let big = shop.product("Arroz integral", 2.0, "Arroz").await;
    shop.product("Sal fina", 1.0, "Sal").await;
    shop.choose(json!({ "name": "sal", "pantry": true })).await;
    shop.app.call("PATCH", &format!("/households/{}", shop.home), Some(&shop.token), Some(json!({ "size": 6 }))).await;

    let recipes = format!("/households/{}/recipes", shop.home);
    let body = json!({ "name": "Arroz", "servings": 2, "ingredients": [
        { "name": "arroz", "quantity": 300, "unit": "g" },
        { "name": "arroz", "quantity": 200, "unit": "g" },
        { "name": "sal", "quantity": 5, "unit": "g" },
        { "name": "arroz", "quantity": 1, "unit": "cucharada" },
        { "name": "arroz", "unit": "al gusto" },
        { "name": "kriptonita", "quantity": 1, "unit": "g" },
    ]});
    let id = shop.app.call("POST", &recipes, Some(&shop.token), Some(body)).await.body["id"].as_str().unwrap().to_string();
    let nothing = shop.app.call("POST", &recipes, Some(&shop.token), Some(json!({ "name": "Agua" }))).await.body["id"].clone();

    let uri = format!("/recipes/{id}/cost");
    let cost = shop.app.get(&uri, &shop.token).await.body;
    assert_eq!(
        cost["figures"],
        json!({ "total": "0.50", "perServing": "0.25", "household": "1.50", "counted": 2, "excluded": 4 }),
        "{cost}"
    );
    let shown: Vec<(Value, Value)> =
        cost["lines"].as_array().unwrap().iter().map(|l| (l["cost"].clone(), l["excluded"].clone())).collect();
    assert_eq!(
        shown,
        [
            (json!("0.30"), Value::Null),
            (json!("0.20"), Value::Null),
            (Value::Null, json!("pantry")),
            (Value::Null, json!("units")),
            (Value::Null, json!("noQuantity")),
            (Value::Null, json!("noProduct")),
        ]
    );

    // Choosing another product changes the estimate: half the price per kilo.
    shop.choose(json!({ "name": "arroz", "productId": big })).await;
    assert_eq!(shop.app.get(&uri, &shop.token).await.body["figures"]["total"], "0.25");

    let all = shop.app.get(&format!("/households/{}/recipe-costs", shop.home), &shop.token).await.body;
    let of = |recipe: &Value| all.as_array().unwrap().iter().find(|c| &c["recipeId"] == recipe).unwrap().clone();
    assert_eq!(of(&json!(id))["perServing"], "0.13");
    assert_eq!((of(&nothing)["total"].clone(), of(&nothing)["counted"].clone()), (Value::Null, json!(0)));

    let eve = shop.app.signup("Eve").await;
    for uri in [uri, format!("/households/{}/recipe-costs", shop.home)] {
        assert_eq!(shop.app.get(&uri, &eve).await.status, StatusCode::NOT_FOUND, "{uri}");
    }
    shop.close().await;
}

/// Fifty recipes against the real catalog (needs it ingested).
#[tokio::test]
async fn prices_fifty_recipes_quickly() {
    let app = TestApp::new().await;
    let token = app.signup("Cook").await;
    let home = app.get("/households", &token).await.body[0]["id"].as_str().unwrap().to_string();
    let names = ["arroz", "huevos", "leche", "ajo", "cebolla", "tomate", "pechuga de pollo", "aceite de oliva", "sal", "queso rallado"];
    for i in 0..50 {
        let ingredients: Vec<Value> =
            (0..8).map(|j| json!({ "name": names[(i + j) % names.len()], "quantity": 100, "unit": "g" })).collect();
        let body = json!({ "name": format!("Receta {i}"), "ingredients": ingredients });
        app.call("POST", &format!("/households/{home}/recipes"), Some(&token), Some(body)).await;
    }
    let started = Instant::now();
    let res = app.get(&format!("/households/{home}/recipe-costs"), &token).await;
    let took = started.elapsed();
    assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
    assert_eq!(res.body.as_array().unwrap().len(), 50);
    println!("50 recipes priced in {took:?}");
    assert!(took.as_secs() < if cfg!(debug_assertions) { 5 } else { 1 }, "{took:?}");
}
