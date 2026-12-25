//! Needs Postgres (DATABASE_URL) with the catalog ingested (`listacompra-api ingest all`).

mod common;

use std::collections::BTreeSet;

use axum::http::StatusCode;
use common::TestApp;
use regex::Regex;
use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;

fn names(v: &Value) -> Vec<String> {
    v["items"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap().to_string()).collect()
}

fn ids(v: &Value) -> Vec<String> {
    v["items"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap().to_string()).collect()
}

fn num(v: &Value) -> f64 {
    v.as_str().unwrap().parse().unwrap()
}

#[tokio::test]
async fn allows_patch_and_delete_in_cors_preflight() {
    let app = TestApp::new().await;
    for method in ["PATCH", "DELETE"] {
        let res = app
            .request(
                "OPTIONS",
                "/items/x",
                &[("origin", "http://localhost:8081"), ("access-control-request-method", method)],
                None,
            )
            .await;
        assert_eq!(res.status, StatusCode::NO_CONTENT);
        let allowed = res.headers.get("access-control-allow-methods").unwrap().to_str().unwrap().to_string();
        assert!(allowed.contains(method), "{allowed}");
        assert_eq!(res.headers.get("access-control-allow-origin").unwrap(), "http://localhost:8081");
    }
}

#[tokio::test]
async fn requires_auth() {
    let app = TestApp::new().await;
    let res = app.call("GET", "/lists", None, None).await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.body, json!({ "error": "unauthorized" }));
}

#[tokio::test]
async fn searches_the_catalog_ignoring_accents_and_case() {
    let app = TestApp::new().await;
    let h = app.signup("Searcher").await;
    let res = app.get("/products/search?q=ACEITE%20oliva", &h).await;
    assert_eq!(res.status, StatusCode::OK);
    assert!(!res.body["items"].as_array().unwrap().is_empty());
    let accent = app.get("/products/search?q=b%C3%A1lsamo", &h).await;
    let plain = app.get("/products/search?q=balsamo", &h).await;
    assert_eq!(accent.body["items"].as_array().unwrap().len(), plain.body["items"].as_array().unwrap().len());
}

#[tokio::test]
async fn pages_results_30_at_a_time_without_repeats_and_filters_by_store() {
    let app = TestApp::new().await;
    let h = app.signup("Pager").await;
    let p1 = app.get("/products/search?q=leche", &h).await.body;
    assert_eq!(p1["items"].as_array().unwrap().len(), 30);
    assert_eq!(p1["nextOffset"], 30);
    let p2 = app.get("/products/search?q=leche&offset=30", &h).await.body;
    let first = ids(&p1);
    assert!(!ids(&p2).iter().any(|id| first.contains(id)));

    // Browsing with no query works too.
    let browse = app.get("/products/search", &h).await.body;
    assert_eq!(browse["items"].as_array().unwrap().len(), 30);

    let none = app.get("/products/search?q=leche&stores=nope", &h).await.body;
    assert_eq!(none["items"], json!([]));
    assert_eq!(none["nextOffset"], Value::Null);
    let merca = app.get("/products/search?q=leche&stores=mercadona", &h).await.body;
    assert!(merca["items"].as_array().unwrap().iter().all(|p| p["storeId"] == "mercadona"));

    let stores = app.get("/stores", &h).await.body;
    let m = stores.as_array().unwrap().iter().find(|s| s["id"] == "mercadona").unwrap();
    assert!(m["productCount"].as_i64().unwrap() > 1000);
}

#[tokio::test]
async fn returns_product_hits_with_the_shape_the_app_expects() {
    let app = TestApp::new().await;
    let h = app.signup("Shape").await;
    let page = app.get("/products/search?q=leche&limit=1", &h).await.body;
    let hit = page["items"][0].as_object().unwrap();
    let keys: Vec<&str> = hit.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        [
            "id", "storeId", "storeName", "name", "packaging", "thumbnail", "price", "regularPrice",
            "referencePrice", "referenceFormat", "category", "isFavorite"
        ]
    );
    assert!(hit["price"].is_string());
    assert!(hit["isFavorite"].is_boolean());
    let bad = app.get("/products/search?limit=100", &h).await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
    assert_eq!(bad.body["error"], "invalid_input");
}

#[tokio::test]
async fn keeps_lists_private_until_the_household_is_shared_via_invite() {
    let app = TestApp::new().await;
    let a = app.signup("Ana").await;
    let b = app.signup("Beto").await;

    let homes = app.get("/households", &a).await.body;
    let home = &homes[0];
    assert_eq!(home["name"], "Casa de Ana");
    assert_eq!(home["role"], "owner");
    let created = app.call("POST", "/lists", Some(&a), Some(json!({ "householdId": home["id"], "name": "Semana" }))).await;
    assert_eq!(created.status, StatusCode::CREATED);
    assert_eq!(created.body["name"], "Semana");
    let list_id = created.body["id"].as_str().unwrap().to_string();

    let product = app.get("/products/search?q=leche", &a).await.body["items"][0].clone();
    let add = app
        .call("POST", &format!("/lists/{list_id}/items"), Some(&a), Some(json!({ "productId": product["id"], "quantity": 2 })))
        .await;
    assert_eq!(add.status, StatusCode::CREATED);
    assert_eq!(add.body["quantity"], 2);
    // Adding the same product again merges quantities.
    let again = app.call("POST", &format!("/lists/{list_id}/items"), Some(&a), Some(json!({ "productId": product["id"] }))).await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(again.body, json!({ "id": add.body["id"] }));
    app.call("POST", &format!("/lists/{list_id}/items"), Some(&a), Some(json!({ "name": "Pan" }))).await;

    let mut detail = app.get(&format!("/lists/{list_id}"), &a).await.body;
    let items = detail["items"].as_array().unwrap().clone();
    assert_eq!(items.len(), 2);
    let with_product = items.iter().find(|i| !i["product"].is_null()).unwrap();
    assert_eq!(with_product["quantity"], 3);
    let total = num(&detail["estimatedTotal"]);
    assert!((total - num(&product["price"]) * 3.0).abs() < 0.005);

    // Beto cannot see or touch it yet.
    assert_eq!(app.get(&format!("/lists/{list_id}"), &b).await.status, StatusCode::NOT_FOUND);
    assert_eq!(app.get("/lists", &b).await.body, json!([]));

    let inv = app.call("POST", &format!("/households/{}/invites", home["id"].as_str().unwrap()), Some(&a), None).await;
    assert_eq!(inv.status, StatusCode::CREATED);
    let code = inv.body["code"].as_str().unwrap().to_lowercase();
    let join = app.call("POST", "/households/join", Some(&b), Some(json!({ "code": code }))).await;
    assert_eq!(join.status, StatusCode::OK);
    assert_eq!(join.body["members"].as_array().unwrap().len(), 2);

    // Now Beto sees the list and can check items off; Ana sees it.
    assert_eq!(app.get("/lists", &b).await.body.as_array().unwrap().len(), 1);
    let item_id = items[0]["id"].as_str().unwrap().to_string();
    let patch = app.call("PATCH", &format!("/items/{item_id}"), Some(&b), Some(json!({ "checked": true }))).await;
    assert_eq!(patch.status, StatusCode::OK);
    assert_eq!(patch.body, json!({ "ok": true }));
    detail = app.get(&format!("/lists/{list_id}"), &a).await.body;
    assert_eq!(detail["items"].as_array().unwrap().iter().filter(|i| i["checked"] == true).count(), 1);

    // "Devolver todo a la lista": the bought item comes back unchecked, for Ana and Beto alike.
    let restored = app.call("POST", &format!("/lists/{list_id}/uncheck-all"), Some(&b), None).await;
    assert_eq!(restored.body, json!({ "restored": 1 }));
    detail = app.get(&format!("/lists/{list_id}"), &a).await.body;
    assert!(detail["items"].as_array().unwrap().iter().all(|i| i["checked"] == false));
    let other = app.signup("Ajeno").await;
    assert_eq!(app.call("POST", &format!("/lists/{list_id}/uncheck-all"), Some(&other), None).await.status, StatusCode::NOT_FOUND);

    // Check it again and then clear the cart.
    app.call("PATCH", &format!("/items/{item_id}"), Some(&b), Some(json!({ "checked": true }))).await;
    let cleared = app.call("DELETE", &format!("/lists/{list_id}/checked"), Some(&a), None).await;
    assert_eq!(cleared.status, StatusCode::NO_CONTENT);
    detail = app.get(&format!("/lists/{list_id}"), &a).await.body;
    assert_eq!(detail["items"].as_array().unwrap().len(), 1);

    // Rename, then delete the list.
    let renamed = app.call("PATCH", &format!("/lists/{list_id}"), Some(&b), Some(json!({ "name": " Finde " }))).await;
    assert_eq!(renamed.body, json!({ "id": list_id, "name": "Finde", "householdId": home["id"] }));
    assert_eq!(app.call("DELETE", &format!("/lists/{list_id}"), Some(&a), None).await.status, StatusCode::NO_CONTENT);
    assert_eq!(app.get(&format!("/lists/{list_id}"), &a).await.status, StatusCode::NOT_FOUND);
}

fn norm(s: &str) -> String {
    s.nfd().filter(|c| !unicode_normalization::char::is_combining_mark(*c)).collect::<String>().to_lowercase()
}

fn is_sorted(names: &[String]) -> bool {
    // Letters A→Z first, then names starting with a number or symbol ("6 panes de leche").
    let key = |n: &str| {
        let n = norm(n);
        let letter = n.chars().next().is_some_and(char::is_alphabetic);
        format!("{}{}", if letter { '0' } else { '1' }, n)
    };
    names.windows(2).all(|w| key(&w[0]) <= key(&w[1]))
}

fn name_words(name: &str) -> Vec<String> {
    norm(name).split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// The relevance of a name for a one-word search, mirroring the order the API promises.
fn tier(name: &str, whole: &[&str]) -> u8 {
    let words = name_words(name);
    let is_whole = |w: &String| whole.contains(&w.as_str());
    let first = words.first().unwrap();
    match () {
        _ if is_whole(first) => 0,
        _ if words.iter().any(is_whole) => 1,
        _ if first.starts_with(whole[0]) => 2,
        _ => 3,
    }
}

/// Every result of a search, following the pages.
async fn all_results(app: &TestApp, token: &str, query: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut offset = Some(0);
    while let Some(o) = offset {
        let page = app.get(&format!("/products/search?{query}&limit=60&offset={o}"), token).await.body;
        out.extend(ids(&page).into_iter().zip(names(&page)));
        offset = page["nextOffset"].as_i64();
    }
    out
}

fn id_set(results: &[(String, String)]) -> BTreeSet<String> {
    results.iter().map(|(id, _)| id.clone()).collect()
}

#[tokio::test]
async fn ranks_names_starting_with_the_term_then_whole_words_then_longer_words() {
    let app = TestApp::new().await;
    let h = app.signup("Relevante").await;
    for (q, whole) in [("leche", ["leche", "leches"]), ("pan", ["pan", "panes"])] {
        let results = all_results(&app, &h, &format!("q={q}")).await;
        let tiers: Vec<u8> = results.iter().map(|(_, n)| tier(n, &whole)).collect();
        assert!(tiers.windows(2).all(|w| w[0] <= w[1]), "{q}: {:?}", &results[..10]);
        assert_eq!(tiers[0], 0, "{q}: {:?}", results[0]);
        assert!(results.iter().all(|(_, n)| name_words(n).iter().any(|w| w.starts_with(q))), "{q} matched inside a word");
        assert_eq!(id_set(&results).len(), results.len(), "{q}: a product was repeated across pages");
    }
}

#[tokio::test]
async fn finds_the_same_products_in_singular_and_plural() {
    let app = TestApp::new().await;
    let h = app.signup("Plural").await;
    for (singular, plural) in [("tomate", "tomates"), ("lim%C3%B3n", "limones")] {
        let one = id_set(&all_results(&app, &h, &format!("q={singular}")).await);
        let many = id_set(&all_results(&app, &h, &format!("q={plural}")).await);
        assert!(!one.is_empty());
        assert_eq!(one, many, "{singular} / {plural}");
    }
}

#[tokio::test]
async fn includes_the_products_of_a_synonym() {
    let app = TestApp::new().await;
    let h = app.signup("Sinonimo").await;
    for (typed, other) in [("beicon", "bacon"), ("bacon", "beicon"), ("yogurt", "yogur"), ("yogur", "yogurt"), ("papa", "patata")] {
        let found = id_set(&all_results(&app, &h, &format!("q={typed}")).await);
        let plural = format!("{other}s");
        let of_other = all_results(&app, &h, &format!("q={other}")).await;
        for (id, name) in of_other.iter().filter(|(_, n)| name_words(n).iter().any(|w| w == other || *w == plural)) {
            assert!(found.contains(id), "{typed} misses {name}");
        }
    }
    assert!(!all_results(&app, &h, "q=beicon").await.is_empty());
}

#[tokio::test]
async fn forgives_a_typo_only_for_words_that_match_nothing() {
    let app = TestApp::new().await;
    let h = app.signup("Dedos").await;
    let typo = names(&app.get("/products/search?q=lehce&limit=60", &h).await.body);
    assert!(!typo.is_empty());
    assert!(typo.iter().all(|n| name_words(n).iter().any(|w| w == "leche" || w == "leches")), "{typo:?}");
    assert!(name_words(&typo[0])[0].starts_with("leche"), "{typo:?}");
    // A word the catalog has is never "corrected": no "bollo" when looking for "pollo".
    let known = all_results(&app, &h, "q=pollo").await;
    assert!(known.iter().all(|(_, n)| name_words(n).iter().any(|w| w.starts_with("pollo"))));
    let short = app.get("/products/search?q=xqz", &h).await.body;
    assert_eq!(short["items"], json!([]));
    // The longest query allowed, as one word that looks like a plural.
    let long = app.get(&format!("/products/search?q={}ces", "abcdefghij".repeat(9)), &h).await;
    assert_eq!((long.status, &long.body["items"]), (StatusCode::OK, &json!([])));
}

#[tokio::test]
async fn ranks_matching_favorites_first_and_browses_alphabetically() {
    let app = TestApp::new().await;
    let h = app.signup("Fan").await;
    let page = app.get("/products/search?q=leche", &h).await.body;
    let browse = app.get("/products/search", &h).await.body;
    assert!(is_sorted(&names(&browse)), "{:?}", names(&browse));

    let last = page["items"].as_array().unwrap().last().unwrap()["id"].as_str().unwrap().to_string();
    assert_eq!(app.call("PUT", &format!("/favorites/{last}"), Some(&h), None).await.status, StatusCode::NO_CONTENT);
    let again = app.get("/products/search?q=leche", &h).await.body;
    assert_eq!(again["items"][0]["id"], last.as_str());
    assert_eq!(names(&again)[1], names(&page)[0], "the rest keeps its relevance order");
    assert_eq!(again["items"][0]["isFavorite"], true);
    // Opening Buscar with no text also starts with the favorites.
    let opened = app.get("/products/search", &h).await.body;
    assert_eq!(opened["items"][0]["id"], last.as_str());
    assert_eq!(opened["items"][0]["isFavorite"], true);

    let favs = app.get("/products/search?favorites=1", &h).await.body;
    assert_eq!(ids(&favs), vec![last.clone()]);
    assert_eq!(app.get("/favorites/ids", &h).await.body, json!([last]));

    // Favorites are per user.
    let other = app.signup("Otro").await;
    assert_eq!(app.get("/favorites/ids", &other).await.body, json!([]));

    app.call("DELETE", &format!("/favorites/{last}"), Some(&h), None).await;
    assert_eq!(app.get("/favorites/ids", &h).await.body, json!([]));

    let missing = app.call("PUT", "/favorites/5f0c6f3e-9a3b-4b8e-8f6e-1c2d3e4f5a6b", Some(&h), None).await;
    assert_eq!((missing.status, missing.body), (StatusCode::NOT_FOUND, json!({ "error": "product_not_found" })));
}

#[tokio::test]
async fn lists_offers_grouped_by_store_biggest_discount_first() {
    let app = TestApp::new().await;
    let h = app.signup("Cazaofertas").await;
    let page = app.get("/products/search?offers=1&limit=60", &h).await.body;
    let items = page["items"].as_array().unwrap();
    assert!(!items.is_empty());
    let pct = |p: &Value| 1.0 - num(&p["price"]) / num(&p["regularPrice"]);
    for (i, p) in items.iter().enumerate() {
        assert!(num(&p["regularPrice"]) > num(&p["price"]));
        if i > 0 && items[i - 1]["storeName"] == p["storeName"] {
            assert!(pct(&items[i - 1]) >= pct(p) - 1e-9);
        }
    }
    // Searching inside the offers keeps the stores together and ranks by relevance in each.
    let found = app.get("/products/search?offers=1&q=leche&limit=60", &h).await.body;
    let found = found["items"].as_array().unwrap();
    for w in found.windows(2) {
        assert!(w[0]["storeName"].as_str() <= w[1]["storeName"].as_str());
        if w[0]["storeName"] == w[1]["storeName"] {
            let t = |p: &Value| tier(p["name"].as_str().unwrap(), &["leche", "leches"]);
            assert!(t(&w[0]) <= t(&w[1]), "{} before {}", w[0]["name"], w[1]["name"]);
        }
    }
    // Non-offer search results carry regularPrice only when discounted.
    let normal = app.get("/products/search?q=leche", &h).await.body;
    for p in normal["items"].as_array().unwrap() {
        if !p["regularPrice"].is_null() {
            assert!(num(&p["regularPrice"]) > num(&p["price"]));
        }
    }
}

#[tokio::test]
async fn serves_a_shared_category_tree_that_mixes_stores_and_filters_by_it() {
    let app = TestApp::new().await;
    let h = app.signup("Explorador").await;
    let tree = app.get("/categories", &h).await.body;
    let tree = tree.as_array().unwrap();
    assert!(tree.len() >= 20);
    let aperitivos = tree.iter().find(|n| n["name"] == "Aperitivos").unwrap();
    let subs = aperitivos["subs"].as_array().unwrap();
    let sum: i64 = subs.iter().map(|s| s["count"].as_i64().unwrap()).sum();
    assert!(sum <= aperitivos["count"].as_i64().unwrap());

    // Consum products land in the shared tree too.
    let consum = app.get("/categories?stores=consum", &h).await.body;
    let consum_aperitivos = consum.as_array().unwrap().iter().find(|n| n["name"] == "Aperitivos").unwrap();
    assert!(consum_aperitivos["count"].as_i64().unwrap() > 0);

    let sub = &subs[0];
    let enc = |s: &str| form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
    let page = app
        .get(&format!("/products/search?cat1={}&cat2={}&limit=60", enc("Aperitivos"), enc(sub["name"].as_str().unwrap())), &h)
        .await
        .body;
    assert_eq!(page["items"].as_array().unwrap().len() as i64, sub["count"].as_i64().unwrap().min(60));
}

#[tokio::test]
async fn hides_meat_and_fish_for_vegetarians_and_every_animal_product_for_vegans() {
    let app = TestApp::new().await;
    let h = app.signup("Verde").await;
    let names = |url: String| {
        let app = &app;
        let h = h.clone();
        async move { names(&app.get(&url, &h).await.body).into_iter().map(|n| n.to_lowercase()).collect::<Vec<_>>() }
    };

    let pollo = names("/products/search?q=pechuga%20pollo&limit=60".into()).await;
    assert!(!pollo.is_empty());
    let pollo_veg = names("/products/search?q=pollo&diet=vegetarian&limit=60".into()).await;
    assert!(!pollo_veg.iter().any(|n| n.contains("pechuga")));
    // What remains: words that only contain "pollo" (repollo), plant-based products, or pet food (never filtered).
    let whole_pollo = Regex::new(r"\bpollo\b").unwrap();
    let allowed = Regex::new(r"vegetal|vegan|heura|gato|perro").unwrap();
    assert!(pollo_veg.iter().all(|n| !whole_pollo.is_match(n) || allowed.is_match(n)), "{pollo_veg:?}");

    let leche = names("/products/search?q=leche%20entera&diet=vegetarian&limit=60".into()).await;
    assert!(leche.iter().any(|n| n.starts_with("leche entera")));
    let leche_vegan = names("/products/search?q=leche%20entera&diet=vegan&limit=60".into()).await;
    assert!(!leche_vegan.iter().any(|n| n.starts_with("leche entera")));
    assert!(!names("/products/search?q=bebida%20avena&diet=vegan".into()).await.is_empty());
    assert!(!names("/products/search?q=bebida%20almendra&diet=vegan".into()).await.is_empty());
    // Milk chocolate with almonds is not "almond milk".
    assert!(names("/products/search?q=chocolate%20con%20leche&diet=vegan&limit=60".into()).await.is_empty());
    assert!(!names("/products/search?q=tofu&diet=vegan".into()).await.is_empty());

    // Meat/fish categories shrink to their plant-based products (Heura, tofu, seitán…) or vanish.
    let all = app.get("/categories", &h).await.body;
    let veg = app.get("/categories?diet=vegetarian", &h).await.body;
    let find = |tree: &Value, name: &str| tree.as_array().unwrap().iter().find(|n| n["name"] == name).cloned();
    assert!(find(&veg, "Marisco y pescado").is_none());
    let carne_veg = find(&veg, "Carne").map_or(0, |n| n["count"].as_i64().unwrap());
    let carne_all = find(&all, "Carne").unwrap()["count"].as_i64().unwrap();
    assert!((carne_veg as f64) < carne_all as f64 / 10.0);
    let carne_names = names("/products/search?diet=vegetarian&cat1=Carne&limit=60".into()).await;
    let plant = Regex::new(r"heura|tofu|seit[aá]n|vegetal|vegan").unwrap();
    assert!(carne_names.iter().all(|n| plant.is_match(n)), "{carne_names:?}");
    assert!(find(&veg, "Fruta y verdura").is_some());
    // Non-food is never filtered.
    assert!(find(&veg, "Mascotas").is_some());
}

#[tokio::test]
async fn accepts_delete_and_post_with_a_json_content_type_and_no_body() {
    let app = TestApp::new().await;
    let h = app.signup("Borrador").await;
    let home = app.get("/households", &h).await.body[0]["id"].as_str().unwrap().to_string();
    let bearer = format!("Bearer {h}");
    let json_headers = [("authorization", bearer.as_str()), ("content-type", "application/json")];
    let inv = app.request("POST", &format!("/households/{home}/invites"), &json_headers, None).await;
    assert_eq!(inv.status, StatusCode::CREATED);
    let list = app.call("POST", "/lists", Some(&h), Some(json!({ "householdId": home, "name": "x" }))).await.body;
    let list_id = list["id"].as_str().unwrap();
    let item = app.call("POST", &format!("/lists/{list_id}/items"), Some(&h), Some(json!({ "name": "Pan" }))).await.body;
    let del = app.request("DELETE", &format!("/items/{}", item["id"].as_str().unwrap()), &json_headers, None).await;
    assert_eq!(del.status, StatusCode::NO_CONTENT);
    let detail = app.get(&format!("/lists/{list_id}"), &h).await.body;
    assert_eq!(detail["items"], json!([]));

    let broken = app.request("POST", "/lists", &[("authorization", bearer.as_str()), ("content-type", "application/json")], Some("{nope")).await;
    assert_eq!((broken.status, broken.body), (StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" })));
}

#[tokio::test]
async fn rejects_an_invalid_or_unknown_invite_code() {
    let app = TestApp::new().await;
    let h = app.signup("Nope").await;
    let res = app.call("POST", "/households/join", Some(&h), Some(json!({ "code": "ZZZZZZZZ" }))).await;
    assert_eq!((res.status, res.body), (StatusCode::NOT_FOUND, json!({ "error": "invalid_code" })));
    let short = app.call("POST", "/households/join", Some(&h), Some(json!({ "code": "ab" }))).await;
    assert_eq!(short.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn lets_members_update_the_household_size() {
    let app = TestApp::new().await;
    let h = app.signup("Familia").await;
    let home = app.get("/households", &h).await.body[0]["id"].as_str().unwrap().to_string();
    let res = app.call("PATCH", &format!("/households/{home}"), Some(&h), Some(json!({ "size": 4 }))).await;
    assert_eq!(res.body["size"], 4);
    let other = app.signup("Intruso").await;
    let denied = app.call("PATCH", &format!("/households/{home}"), Some(&other), Some(json!({ "size": 9 }))).await;
    assert_eq!(denied.status, StatusCode::NOT_FOUND);
    let invalid = app.call("PATCH", &format!("/households/{home}"), Some(&h), Some(json!({ "size": 31 }))).await;
    assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
    let bad_id = app.call("PATCH", "/households/not-a-uuid", Some(&h), Some(json!({ "size": 3 }))).await;
    assert_eq!(bad_id.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn validates_list_items() {
    let app = TestApp::new().await;
    let h = app.signup("Validador").await;
    let home = app.get("/households", &h).await.body[0]["id"].as_str().unwrap().to_string();
    let list = app.call("POST", "/lists", Some(&h), Some(json!({ "householdId": home, "name": "v" }))).await.body;
    let url = format!("/lists/{}/items", list["id"].as_str().unwrap());
    let empty = app.call("POST", &url, Some(&h), Some(json!({}))).await;
    assert_eq!((empty.status, &empty.body["error"]), (StatusCode::BAD_REQUEST, &json!("invalid_input")));
    let qty = app.call("POST", &url, Some(&h), Some(json!({ "name": "x", "quantity": 1000 }))).await;
    assert_eq!(qty.status, StatusCode::BAD_REQUEST);
    let missing = app.call("POST", &url, Some(&h), Some(json!({ "productId": "5f0c6f3e-9a3b-4b8e-8f6e-1c2d3e4f5a6b" }))).await;
    assert_eq!((missing.status, missing.body), (StatusCode::NOT_FOUND, json!({ "error": "product_not_found" })));
    let created = app.call("POST", &url, Some(&h), Some(json!({ "name": "  Huevos  " }))).await;
    assert_eq!(created.status, StatusCode::CREATED);
    let keys: Vec<&str> = created.body.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys, ["id", "listId", "productId", "name", "quantity", "checked", "addedBy", "createdAt"]);
    assert_eq!(created.body["name"], "Huevos");
    let created_at = created.body["createdAt"].as_str().unwrap();
    assert!(Regex::new(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$").unwrap().is_match(created_at), "{created_at}");
}

/// Polls `uri` with the validator of an earlier response and checks the only promise that matters:
/// a 304 if and only if the full response is still the same.
async fn poll(app: &TestApp, token: &str, uri: &str, seen: &common::Res) -> StatusCode {
    let bearer = format!("Bearer {token}");
    let tag = seen.headers["etag"].to_str().unwrap();
    let res = app.request("GET", uri, &[("authorization", &bearer), ("if-none-match", tag)], None).await;
    let full = app.get(uri, token).await;
    assert_eq!(res.headers["etag"], full.headers["etag"]);
    assert_eq!(res.headers["cache-control"], "no-store");
    assert_eq!(full.headers["cache-control"], "no-store");
    if full.body == seen.body {
        assert_eq!((res.status, &res.body), (StatusCode::NOT_MODIFIED, &Value::Null), "{uri}");
    } else {
        assert_eq!((res.status, &res.body), (StatusCode::OK, &full.body), "{uri}");
    }
    res.status
}

#[tokio::test]
async fn answers_304_only_while_the_response_would_be_the_same() {
    let app = TestApp::new().await;
    let a = app.signup("Ana").await;
    let b = app.signup("Beto").await;
    let home = app.get("/households", &a).await.body[0]["id"].clone();
    let invite = app.call("POST", &format!("/households/{}/invites", home.as_str().unwrap()), Some(&a), None).await.body;
    app.call("POST", "/households/join", Some(&b), Some(json!({ "code": invite["code"] }))).await;
    let list = app.call("POST", "/lists", Some(&a), Some(json!({ "householdId": home, "name": "Semana" }))).await.body;
    let list = list["id"].as_str().unwrap().to_string();
    let uri = format!("/lists/{list}");
    let items = format!("{uri}/items");

    // A product of its own: other tests read the catalog at the same time.
    let product: String = sqlx::query_scalar(
        "insert into products (store_id, external_id, name, price) values ('mercadona', $1, 'Etag', 1.50) returning id::text",
    )
    .bind(format!("etag-{list}"))
    .fetch_one(&app.db)
    .await
    .unwrap();

    const SAME: StatusCode = StatusCode::NOT_MODIFIED;
    const CHANGED: StatusCode = StatusCode::OK;
    let mut detail = app.get(&uri, &b).await;
    let mut lists = app.get("/lists", &b).await;
    assert_eq!(poll(&app, &b, &uri, &detail).await, SAME, "an empty list");
    assert_eq!(poll(&app, &b, "/lists", &lists).await, SAME);

    // Each change by Ana, and what Beto's next poll of the list and of all lists must answer.
    let first = app.call("POST", &items, Some(&a), Some(json!({ "productId": product }))).await.body;
    let first = format!("/items/{}", first["id"].as_str().unwrap());
    assert_eq!(poll(&app, &b, &uri, &detail).await, CHANGED, "item added");
    assert_eq!(poll(&app, &b, "/lists", &lists).await, CHANGED, "item added");
    let second = app.call("POST", &items, Some(&a), Some(json!({ "name": "Pan" }))).await.body;
    let second = format!("/items/{}", second["id"].as_str().unwrap());

    let (first, second) = (first.as_str(), second.as_str());
    let steps = [
        ("quantity", "PATCH", first, Some(json!({ "quantity": 2 })), CHANGED, SAME),
        ("checked", "PATCH", first, Some(json!({ "checked": true })), CHANGED, CHANGED),
        ("unchecked", "PATCH", first, Some(json!({ "checked": false })), CHANGED, CHANGED),
        ("other checked", "PATCH", second, Some(json!({ "checked": true })), CHANGED, CHANGED),
        ("item renamed", "PATCH", second, Some(json!({ "name": "Pan de molde" })), CHANGED, SAME),
        ("list renamed", "PATCH", uri.as_str(), Some(json!({ "name": "Otra" })), CHANGED, CHANGED),
        ("item removed", "DELETE", second, None, CHANGED, CHANGED),
    ];
    for (what, method, target, body, on_detail, on_lists) in steps {
        detail = app.get(&uri, &b).await;
        lists = app.get("/lists", &b).await;
        assert!(app.call(method, target, Some(&a), body).await.status.is_success(), "{what}");
        assert_eq!(poll(&app, &b, &uri, &detail).await, on_detail, "{what}");
        assert_eq!(poll(&app, &b, "/lists", &lists).await, on_lists, "{what}");
    }

    // The catalog refresh and everything else around the list. The response carries none of the
    // fields marked SAME; if one is ever added, `poll` fails until the validator covers it.
    let user = "(select user_id from household_members where household_id = $1::uuid and role = 'member')";
    for (what, sql, on_detail) in [
        ("price", "update products set price = 1.75 where id = $2::uuid and $1 is not null".to_string(), CHANGED),
        ("price gone", "update products set price = null where id = $2::uuid and $1 is not null".to_string(), CHANGED),
        ("thumbnail", "update products set thumbnail = 'x' where id = $2::uuid and $1 is not null".to_string(), CHANGED),
        ("packaging", "update products set packaging = 'x' where id = $2::uuid and $1 is not null".to_string(), CHANGED),
        ("product name", "update products set name = 'x' where id = $2::uuid and $1 is not null".to_string(), SAME),
        ("availability", "update products set available = false where id = $2::uuid and $1 is not null".to_string(), SAME),
        ("favourite", format!("insert into favorites (user_id, product_id) select {user}, $2::uuid"), SAME),
        ("user name", format!("update users set name = 'x' where $2 <> '' and id = {user}"), SAME),
        ("product deleted", "delete from products where id = $2::uuid and $1 is not null".to_string(), CHANGED),
    ] {
        detail = app.get(&uri, &b).await;
        lists = app.get("/lists", &b).await;
        let done = sqlx::query(&sql).bind(home.as_str().unwrap()).bind(&product).execute(&app.db).await.unwrap();
        assert_eq!(done.rows_affected(), 1, "{what}");
        assert_eq!(poll(&app, &b, &uri, &detail).await, on_detail, "{what}");
        assert_eq!(poll(&app, &b, "/lists", &lists).await, SAME, "{what}");
    }

    // Two items trading values in one step.
    app.call("POST", &items, Some(&a), Some(json!({ "name": "Sal", "quantity": 7 }))).await;
    detail = app.get(&uri, &b).await;
    sqlx::query("update list_items set quantity = case quantity when 7 then 2 else 7 end where list_id = $1::uuid")
        .bind(&list)
        .execute(&app.db)
        .await
        .unwrap();
    assert_eq!(poll(&app, &b, &uri, &detail).await, CHANGED, "values swapped between items");

    // Access goes first: a valid validator is worth nothing to someone outside the household.
    detail = app.get(&uri, &b).await;
    lists = app.get("/lists", &b).await;
    sqlx::query("delete from household_members where household_id = $1::uuid and role = 'member'")
        .bind(home.as_str().unwrap())
        .execute(&app.db)
        .await
        .unwrap();
    assert_eq!(poll(&app, &b, "/lists", &lists).await, CHANGED, "membership");
    let bearer = format!("Bearer {b}");
    let tag = detail.headers["etag"].to_str().unwrap();
    let gone = app.request("GET", &uri, &[("authorization", &bearer), ("if-none-match", tag)], None).await;
    assert_eq!((gone.status, gone.body), (StatusCode::NOT_FOUND, json!({ "error": "not_found" })));
    let anonymous = app.request("GET", &uri, &[("if-none-match", tag)], None).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn lets_a_cross_origin_client_read_the_validator() {
    let app = TestApp::new().await;
    let h = app.signup("Origin").await;
    let bearer = format!("Bearer {h}");
    let res = app.request("GET", "/lists", &[("authorization", &bearer), ("origin", "http://localhost:8081")], None).await;
    assert_eq!(res.headers["access-control-expose-headers"], "etag");
}
